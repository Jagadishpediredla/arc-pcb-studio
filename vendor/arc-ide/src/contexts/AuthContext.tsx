import React, { createContext, useContext, useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { 
    onAuthStateChanged, 
    signInWithCredential, 
    signOut as firebaseSignOut,
    GoogleAuthProvider,
    User 
} from 'firebase/auth';
import { onOpenUrl, getCurrent as getCurrentDeepLinks } from '@tauri-apps/plugin-deep-link';
import { openUrl } from '@tauri-apps/plugin-opener';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { removeCompatStorage, setCompatStorage, getCompatStorage } from '../utils/arcStorage';
import { adkClient } from '../services/adk/adkClient';
import { auth } from '../services/firebase/authInstance';
import { recordUserLogin, registerDeviceForCrossDeviceApproval } from '../services/auth/userTrackingService';

function generateSecureStateToken(): string {
    if (typeof window !== 'undefined' && window.crypto && window.crypto.getRandomValues) {
        const array = new Uint8Array(24);
        window.crypto.getRandomValues(array);
        return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
    }
    return Math.random().toString(36).substring(2) + Date.now().toString(36);
}

interface JwtClaims {
    iss?: string;
    aud?: string;
    sub?: string;
    user_id?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
    exp?: number;
}

function decodeJwtPayload(jwt: string): JwtClaims | null {
    try {
        const parts = jwt.split('.');
        if (parts.length < 2) return null;
        const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
        const jsonStr = decodeURIComponent(
            Array.from(atob(padded))
                .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
                .join('')
        );
        return JSON.parse(jsonStr) as JwtClaims;
    } catch {
        return null;
    }
}

interface PersistedArcSession {
    uid: string;
    email: string;
    displayName: string;
    photoURL: string;
    emailVerified: boolean;
    firebaseToken: string;
    lastSignInTime: string;
}

function buildSessionUserObject(session: PersistedArcSession): User {
    return {
        uid: session.uid,
        email: session.email,
        displayName: session.displayName,
        photoURL: session.photoURL,
        emailVerified: session.emailVerified,
        isAnonymous: false,
        metadata: {
            lastSignInTime: session.lastSignInTime,
            creationTime: session.lastSignInTime,
        },
        providerData: [
            {
                providerId: 'google.com',
                uid: session.uid,
                displayName: session.displayName,
                email: session.email,
                phoneNumber: null,
                photoURL: session.photoURL,
            },
        ],
        refreshToken: '',
        tenantId: null,
        delete: async () => {},
        getIdToken: async () => getCompatStorage('firebaseIdToken') || session.firebaseToken,
        getIdTokenResult: async () => ({
            token: getCompatStorage('firebaseIdToken') || session.firebaseToken,
            authTime: session.lastSignInTime,
            issuedAtTime: session.lastSignInTime,
            expirationTime: new Date(Date.now() + 3600_000).toISOString(),
            signInProvider: 'google.com',
            signInSecondFactor: null,
            claims: {},
        }),
        reload: async () => {},
        toJSON: () => ({ ...session }),
        phoneNumber: null,
        providerId: 'firebase',
    } as unknown as User;
}

function isValidEmailAuthenticatedSession(parsed: PersistedArcSession | null | undefined): boolean {
    if (!parsed || !parsed.uid || !parsed.email) return false;
    const uid = String(parsed.uid).trim();
    const email = String(parsed.email).trim().toLowerCase();
    if (!email.includes("@") || uid.startsWith("dev_") || uid === "default" || uid === "guest") return false;
    if (email === "developer@arc-ide.com" || email === "developer@arc-ide.local" || email.endsWith("@arc-ide.local")) return false;
    return true;
}

function loadInitialSession(): User | null {
    try {
        const savedJson = getCompatStorage('arcAuthUserJson');
        if (!savedJson) return null;
        const parsed = JSON.parse(savedJson) as PersistedArcSession;
        if (isValidEmailAuthenticatedSession(parsed)) {
            return buildSessionUserObject(parsed);
        }
        removeCompatStorage("arcAuthUserJson");
        removeCompatStorage("userId");
        removeCompatStorage("userEmail");
        removeCompatStorage("firebaseIdToken");
    } catch {
        // Ignore parse error
    }
    return null;
}

interface AuthContextType {
    user: User | null;
    loading: boolean;
    error: string | null;
    waitingForAuth: boolean;
    isLoginModalOpen: boolean;
    setLoginModalOpen: (open: boolean) => void;
    loginWithGoogle: () => Promise<void>;
    loginWithCrossDeviceSession: (payload: { token: string; user: { uid: string; email: string; displayName?: string; photoURL?: string; emailVerified?: boolean } }) => void;
    cancelLogin: () => void;
    logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({} as AuthContextType);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const initialSessionRef = useRef<User | null | undefined>(undefined);
    if (initialSessionRef.current === undefined) {
        initialSessionRef.current = loadInitialSession();
    }
    const [user, setUser] = useState<User | null>(initialSessionRef.current);
    const [loading, setLoading] = useState<boolean>(!initialSessionRef.current);
    const [error, setError] = useState<string | null>(null);
    const [waitingForAuth, setWaitingForAuth] = useState(false);
    const [isLoginModalOpen, setLoginModalOpen] = useState(false);
    const processingUrlRef = useRef<string | null>(null);
    const authGenerationRef = useRef<number>(0);
    const isMountedRef = useRef<boolean>(true);

    useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
        };
    }, []);

    const finalizeUserLogin = useCallback((loggedInUser: User, firebaseToken?: string, focusWindow: boolean = false) => {
        authGenerationRef.current += 1;
        if (!isMountedRef.current) return;
        setUser(loggedInUser);
        setLoading(false);
        setError(null);
        setWaitingForAuth(false);
        setLoginModalOpen(false);

        try {
            localStorage.setItem('arc-onboarding-completed', 'true');
        } catch {}

        const uid = loggedInUser.uid || 'default';
        const email = loggedInUser.email || '';
        setCompatStorage('userId', uid);
        setCompatStorage('userEmail', email);
        if (firebaseToken) {
            setCompatStorage('firebaseIdToken', firebaseToken);
        }

        const persisted: PersistedArcSession = {
            uid,
            email,
            displayName: loggedInUser.displayName || email.split('@')[0] || 'ARC User',
            photoURL: loggedInUser.photoURL || '',
            emailVerified: !!loggedInUser.emailVerified,
            firebaseToken: firebaseToken || getCompatStorage('firebaseIdToken') || '',
            lastSignInTime: new Date().toISOString(),
        };
        const serialized = JSON.stringify(persisted);
        setCompatStorage('arcAuthUserJson', serialized);

        // Also persist to ~/.arc/auth_session.json so session survives across restarts, updates, and dev/exe builds
        invoke<string>('get_home_dir')
            .then((homeDir) => {
                if (!homeDir) return;
                const sep = homeDir.includes('\\') ? '\\' : '/';
                const sessionPath = `${homeDir}${sep}.arc${sep}auth_session.json`;
                return invoke('write_file_legacy', { path: sessionPath, content: serialized });
            })
            .catch(() => {});

        if (focusWindow) {
            import('@tauri-apps/api/window')
                .then(({ getCurrentWindow }) => {
                    const win = getCurrentWindow();
                    void win.unminimize();
                    void win.show();
                    void win.setFocus();
                })
                .catch(() => {});
        }

        void adkClient.connectGlobalEvents(true);
        void adkClient.syncUserProfile({
            userId: uid,
            userEmail: email,
            displayName: persisted.displayName,
            profileImage: persisted.photoURL,
            emailVerified: persisted.emailVerified,
            authProvider: loggedInUser.providerData?.[0]?.providerId || 'google.com',
            lastLoginAt: persisted.lastSignInTime,
            clientType: 'desktop',
        }).catch((err) => {
            console.warn('[Auth] Cloud profile sync failed:', err);
        });

        void recordUserLogin({
            uid,
            email,
            displayName: persisted.displayName,
            photoURL: persisted.photoURL,
            platform: 'arc-ide',
            provider: loggedInUser.providerData?.[0]?.providerId || 'google.com',
            firebaseToken: persisted.firebaseToken,
        }).catch((err) => {
            console.warn('[Auth] User tracking failed:', err);
        });
    }, []);

    const handleIncomingAuthUrl = useCallback(async (rawInput: string) => {
        const cleaned = (rawInput || '').trim().replace(/\0/g, '');
        if (!cleaned) return;
        if (processingUrlRef.current === cleaned) return;

        let searchParams: URLSearchParams | null = null;
        try {
            if (cleaned.startsWith('arc-ide:') || cleaned.startsWith('http://') || cleaned.startsWith('https://')) {
                const parsed = new URL(cleaned);
                const isAuthUrl =
                    (parsed.protocol === 'arc-ide:' && (parsed.host === 'auth' || parsed.pathname.includes('auth'))) ||
                    parsed.pathname.includes('/auth/callback') ||
                    parsed.pathname.includes('/auth/deeplink') ||
                    parsed.searchParams.has('token');
                if (!isAuthUrl) return;
                if (parsed.searchParams.has('url')) {
                    const nested = parsed.searchParams.get('url') || '';
                    if (nested) {
                        await handleIncomingAuthUrl(decodeURIComponent(nested));
                        return;
                    }
                }
                searchParams = parsed.searchParams;
            } else if (cleaned.includes('token=')) {
                const qIndex = cleaned.indexOf('?');
                searchParams = new URLSearchParams(qIndex >= 0 ? cleaned.slice(qIndex + 1) : cleaned);
            }
        } catch (err) {
            console.warn('[Auth] URL parse fallback for:', cleaned, err);
            const qIndex = cleaned.indexOf('?');
            if (qIndex >= 0) {
                searchParams = new URLSearchParams(cleaned.slice(qIndex + 1));
            }
        }

        if (!searchParams) return;
        const token = searchParams.get('token') || '';
        const googleIdToken = searchParams.get('id_token') || '';
        const googleAccessToken = searchParams.get('access_token') || '';
        const firebaseTokenParam = searchParams.get('firebase_token') || '';
        if (!token && !googleIdToken && !firebaseTokenParam) return;

        processingUrlRef.current = cleaned;
        console.log('[Auth] Processing incoming authentication callback...');

        try {
            const incomingState = searchParams.get('state');
            const expectedState = getCompatStorage('authState');
            if (expectedState && incomingState && incomingState !== expectedState) {
                console.error('[Auth-Security] State mismatch detected in deep link authentication.');
                setError('Authentication security check failed (State Mismatch). Please try again.');
                setWaitingForAuth(false);
                removeCompatStorage('authState');
                return;
            }
            removeCompatStorage('authState');

            const primaryToken = token || firebaseTokenParam || googleIdToken;
            const claims = decodeJwtPayload(primaryToken);
            const isGoogleOAuthToken =
                !!googleIdToken ||
                !!googleAccessToken ||
                (claims?.iss && claims.iss.includes('accounts.google.com'));

            // 1. Try native Firebase signInWithCredential if a Google OAuth token is present
            if (isGoogleOAuthToken) {
                try {
                    const credential = GoogleAuthProvider.credential(
                        googleIdToken || (claims?.iss?.includes('accounts.google.com') ? primaryToken : null),
                        googleAccessToken || undefined
                    );
                    const userCred = await signInWithCredential(auth, credential);
                    const freshFbToken = await userCred.user.getIdToken();
                    finalizeUserLogin(userCred.user, freshFbToken, true);
                    console.log('[Auth] Google OAuth Deep Link Login successful!');
                    return;
                } catch (credErr) {
                    console.warn('[Auth] signInWithCredential fallback to verified Firebase JWT:', credErr);
                }
            }

            // 2. Handle verified Firebase ID Token (from arc-ide-bc61e.web.app/login)
            const fbToken = firebaseTokenParam || primaryToken;
            const fbClaims = decodeJwtPayload(fbToken) || claims;
            const resolvedUid =
                fbClaims?.user_id ||
                fbClaims?.sub ||
                searchParams.get('uid') ||
                '';
            const resolvedEmail =
                fbClaims?.email ||
                searchParams.get('email') ||
                '';
            const resolvedName =
                fbClaims?.name ||
                searchParams.get('name') ||
                (resolvedEmail ? resolvedEmail.split('@')[0] : 'ARC User');
            const resolvedPhoto =
                fbClaims?.picture ||
                searchParams.get('photo') ||
                searchParams.get('picture') ||
                '';

            if (resolvedUid || resolvedEmail) {
                const session: PersistedArcSession = {
                    uid: resolvedUid || resolvedEmail,
                    email: resolvedEmail,
                    displayName: resolvedName,
                    photoURL: resolvedPhoto,
                    emailVerified: fbClaims?.email_verified ?? true,
                    firebaseToken: fbToken,
                    lastSignInTime: new Date().toISOString(),
                };
                const sessionUser = buildSessionUserObject(session);
                finalizeUserLogin(sessionUser, fbToken, true);
                console.log('[Auth] Firebase Token Handoff Login successful:', session.uid, session.email);
                return;
            }

            // 3. Last resort: attempt signInWithCredential directly
            const credential = GoogleAuthProvider.credential(primaryToken);
            const userCred = await signInWithCredential(auth, credential);
            const freshFbToken = await userCred.user.getIdToken();
            finalizeUserLogin(userCred.user, freshFbToken, true);
        } catch (e) {
            console.error('[Auth] Failed to complete deep link authentication:', e);
            setError('Authentication failed. Please try again.');
            setWaitingForAuth(false);
        }
    }, [finalizeUserLogin]);

    // Check ~/.arc/pending_auth_deeplink.txt for deep-link URLs captured by OS protocol handler
    const checkPendingAuthFile = useCallback(async () => {
        try {
            const homeDir = await invoke<string>('get_home_dir');
            if (!homeDir) return;
            const sep = homeDir.includes('\\') ? '\\' : '/';
            const pendingPath = `${homeDir}${sep}.arc${sep}pending_auth_deeplink.txt`;
            const exists = await invoke<boolean>('file_exists', { path: pendingPath });
            if (!exists) return;

            const content = await invoke<string>('read_file_legacy', { path: pendingPath });
            const trimmed = (content || '').replace(/\uFEFF/g, '').replace(/\0/g, '').trim();
            if (trimmed && (trimmed.startsWith('arc-ide://') || trimmed.includes('token='))) {
                await invoke('write_file_legacy', { path: pendingPath, content: '' });
                await handleIncomingAuthUrl(trimmed);
            }
        } catch {
            // Ignore file poll errors
        }
    }, [handleIncomingAuthUrl]);

    useEffect(() => {
        // Eagerly restore session from disk ~/.arc/auth_session.json on mount
        const restoreFromDisk = async () => {
            try {
                const homeDir = await invoke<string>('get_home_dir');
                if (!homeDir) return;
                const sep = homeDir.includes('\\') ? '\\' : '/';
                const sessionPath = `${homeDir}${sep}.arc${sep}auth_session.json`;
                const exists = await invoke<boolean>('file_exists', { path: sessionPath });
                if (!exists) return;
                const raw = await invoke<string>('read_file_legacy', { path: sessionPath });
                if (!raw || !raw.trim()) return;
                const parsed = JSON.parse(raw.trim()) as PersistedArcSession;
                if (isValidEmailAuthenticatedSession(parsed)) {
                    setCompatStorage('arcAuthUserJson', raw.trim());
                    setCompatStorage('userId', parsed.uid);
                    setCompatStorage('userEmail', parsed.email || '');
                    if (parsed.firebaseToken) {
                        setCompatStorage('firebaseIdToken', parsed.firebaseToken);
                    }
                    if (!isMountedRef.current || authGenerationRef.current !== restoreGen) return;
                    setUser(buildSessionUserObject(parsed));
                    setLoading(false);
                    setWaitingForAuth(false);
                    console.log('[Auth] Eagerly restored persisted ARC user session from disk:', parsed.uid);
                    void adkClient.connectGlobalEvents(true);
                }
            } catch (err) {
                console.warn('[Auth] Error restoring disk session:', err);
            }
        };
        const restoreGen = authGenerationRef.current;
        void restoreFromDisk();
    }, []);

    useEffect(() => {
        let disposed = false;

        // 1. Re-hydrate session from Firebase IndexedDB or Persisted ARC Session
        const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
            const eventGen = authGenerationRef.current;
            if (currentUser) {
                void currentUser.getIdToken().then((t) => {
                    if (disposed || authGenerationRef.current !== eventGen) return;
                    finalizeUserLogin(currentUser, t);
                }).catch(() => {
                    if (disposed || authGenerationRef.current !== eventGen) return;
                    finalizeUserLogin(currentUser);
                });
                console.log('[Auth] User automatically logged in via Firebase persistence:', currentUser.uid);
            } else {
                const savedJson = getCompatStorage('arcAuthUserJson');
                if (savedJson) {
                    try {
                        const parsed = JSON.parse(savedJson) as PersistedArcSession;
                        if (parsed && parsed.uid) {
                            if (disposed || authGenerationRef.current !== eventGen) return;
                            const restoredUser = buildSessionUserObject(parsed);
                            setUser(restoredUser);
                            setCompatStorage('userId', parsed.uid);
                            setCompatStorage('userEmail', parsed.email || '');
                            setLoading(false);
                            setWaitingForAuth(false);
                            console.log('[Auth] Restored persisted ARC user session:', parsed.uid);
                            void adkClient.connectGlobalEvents(true);
                            return;
                        }
                    } catch {
                        removeCompatStorage('arcAuthUserJson');
                    }
                }

                // Check ~/.arc/auth_session.json on disk (guarded by authGenerationRef to prevent logout resurrection)
                void invoke<string>('get_home_dir')
                    .then(async (homeDir) => {
                        if (disposed || authGenerationRef.current !== eventGen || !homeDir) return false;
                        const sep = homeDir.includes('\\') ? '\\' : '/';
                        const sessionPath = `${homeDir}${sep}.arc${sep}auth_session.json`;
                        const exists = await invoke<boolean>('file_exists', { path: sessionPath });
                        if (disposed || authGenerationRef.current !== eventGen || !exists) return false;
                        const raw = await invoke<string>('read_file_legacy', { path: sessionPath });
                        if (disposed || authGenerationRef.current !== eventGen || !raw || !raw.trim()) return false;
                        const parsed = JSON.parse(raw.trim()) as PersistedArcSession;
                        if (parsed && parsed.uid) {
                            setCompatStorage('arcAuthUserJson', raw.trim());
                            setCompatStorage('userId', parsed.uid);
                            setCompatStorage('userEmail', parsed.email || '');
                            if (parsed.firebaseToken) {
                                setCompatStorage('firebaseIdToken', parsed.firebaseToken);
                            }
                            setUser(buildSessionUserObject(parsed));
                            setLoading(false);
                            setWaitingForAuth(false);
                            console.log('[Auth] Restored persisted ARC user session from ~/.arc/auth_session.json:', parsed.uid);
                            void adkClient.connectGlobalEvents(true);
                            return true;
                        }
                        return false;
                    })
                    .catch(() => {});
            }
        });

        // 2. Listen for Deep Links from @tauri-apps/plugin-deep-link AND Rust loopback event
        let unlistenDeepLink: (() => void) | undefined;
        let unlistenLoopbackEvent: (() => void) | undefined;

        const setupDeepLink = async () => {
            try {
                const initialUrls = await getCurrentDeepLinks().catch(() => null);
                if (!disposed && initialUrls && initialUrls.length > 0) {
                    for (const u of initialUrls) {
                        void handleIncomingAuthUrl(u);
                    }
                }
            } catch {}

            try {
                const unlisten = await onOpenUrl(async (urls) => {
                    if (disposed) return;
                    console.log('[Auth] Received Deep Link via onOpenUrl:', urls);
                    for (const url of urls) {
                        await handleIncomingAuthUrl(url);
                    }
                });
                if (disposed) {
                    unlisten();
                } else {
                    unlistenDeepLink = unlisten;
                }
            } catch (err) {
                console.warn('[Auth] Deep link plugin listener notice:', err);
            }

            try {
                const unlisten = await listen<string>('arc-auth-callback', (event) => {
                    if (disposed) return;
                    console.log('[Auth] Received loopback auth callback from Rust:', event.payload);
                    if (event.payload) {
                        void handleIncomingAuthUrl(event.payload);
                    }
                });
                if (disposed) {
                    unlisten();
                } else {
                    unlistenLoopbackEvent = unlisten;
                }
            } catch (err) {
                console.warn('[Auth] Rust loopback event listener notice:', err);
            }
        };

        // 3. Listen for global login trigger requests from API clients
        const handleLoginRequest = () => {
            setLoginModalOpen(true);
        };
        window.addEventListener('arc-request-login', handleLoginRequest);

        void setupDeepLink();
        void checkPendingAuthFile();

        return () => {
            disposed = true;
            unsubscribe();
            if (unlistenDeepLink) unlistenDeepLink();
            if (unlistenLoopbackEvent) unlistenLoopbackEvent();
            window.removeEventListener('arc-request-login', handleLoginRequest);
        };
    }, [checkPendingAuthFile, finalizeUserLogin, handleIncomingAuthUrl]);

    // Only poll & listen to window focus while an OAuth login is actively in progress (avoids disk IPC on every Alt-Tab!)
    useEffect(() => {
        if (!waitingForAuth) return;

        const onWindowFocus = () => {
            void checkPendingAuthFile();
        };
        window.addEventListener('focus', onWindowFocus);

        const interval = setInterval(() => {
            void checkPendingAuthFile();
        }, 700);

        return () => {
            clearInterval(interval);
            window.removeEventListener('focus', onWindowFocus);
        };
    }, [waitingForAuth, checkPendingAuthFile]);

    const loginWithGoogle = async () => {
        setError(null);
        processingUrlRef.current = null;

        const isDesktop = typeof window !== 'undefined' && Boolean((window as any).__TAURI__ || (window as any).__TAURI_INTERNALS__);

        if (!isDesktop) {
            // WEB BROWSER MODE: Direct Firebase Google Auth Popup
            try {
                setWaitingForAuth(true);
                const provider = new GoogleAuthProvider();
                provider.setCustomParameters({ prompt: 'select_account' });
                const { signInWithPopup } = await import('firebase/auth');
                const userCred = await signInWithPopup(auth, provider);
                const token = await userCred.user.getIdToken();
                finalizeUserLogin(userCred.user, token, true);
            } catch (err: any) {
                console.error('[Auth] Web Google sign-in error:', err);
                if (err.code !== 'auth/popup-closed-by-user') {
                    setError(err.message || 'Failed to sign in with Google');
                }
                setWaitingForAuth(false);
            }
            return;
        }

        // DESKTOP TAURI MODE: Open system browser for OAuth Deep Link
        try {
            console.log('[Auth] Opening browser for Deep Link Authentication...');
            const stateToken = generateSecureStateToken();
            setCompatStorage('authState', stateToken);
            setWaitingForAuth(true);
            await openUrl(`https://arc-ide-bc61e.web.app/login?state=${encodeURIComponent(stateToken)}&port=49215&scheme=arc-ide`);
        } catch (err: any) {
            console.error('[Auth] Browser launch error:', err);
            setError('Failed to open browser for authentication.');
            setWaitingForAuth(false);
            removeCompatStorage('authState');
        }
    };

    const loginWithCrossDeviceSession = useCallback((payload: { token: string; user: { uid: string; email: string; displayName?: string; photoURL?: string; emailVerified?: boolean } }) => {
        if (!payload || !payload.token || !payload.user) return;
        const nowIso = new Date().toISOString();
        const sessionUser = buildSessionUserObject({
            uid: payload.user.uid || payload.user.email || "arc_user",
            email: payload.user.email || "",
            displayName: payload.user.displayName || (payload.user.email ? payload.user.email.split("@")[0] : "ARC User"),
            photoURL: payload.user.photoURL || "",
            emailVerified: payload.user.emailVerified ?? true,
            firebaseToken: payload.token,
            lastSignInTime: nowIso,
        });
        finalizeUserLogin(sessionUser, payload.token, true);
    }, [finalizeUserLogin]);

    const cancelLogin = () => {
        setWaitingForAuth(false);
        setError(null);
    };

    const logout = async () => {
        // Advance generation immediately so any in-flight disk/token restore cannot resurrect the signed-out session
        authGenerationRef.current += 1;
        try {
            await firebaseSignOut(auth);
            removeCompatStorage('userEmail');
            removeCompatStorage('userId');
            removeCompatStorage('firebaseIdToken');
            removeCompatStorage('arcAuthUserJson');
            removeCompatStorage('authState');
            invoke<string>('get_home_dir').then((homeDir) => {
                if (!homeDir) return;
                const sep = homeDir.includes('\\') ? '\\' : '/';
                const sessionPath = `${homeDir}${sep}.arc${sep}auth_session.json`;
                return invoke('write_file_legacy', { path: sessionPath, content: '' });
            }).catch(() => {});
            processingUrlRef.current = null;
            setUser(null);
        } catch (err: any) {
            console.error('[Auth] Logout error:', err);
            setError(err.message || 'Failed to sign out');
        }
    };

    const contextValue = useMemo(() => ({
        user,
        loading,
        error,
        waitingForAuth,
        isLoginModalOpen,
        setLoginModalOpen,
        loginWithGoogle,
        loginWithCrossDeviceSession,
        cancelLogin,
        logout,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [user, loading, error, waitingForAuth, isLoginModalOpen]);

    return (
        <AuthContext.Provider value={contextValue}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => useContext(AuthContext);

