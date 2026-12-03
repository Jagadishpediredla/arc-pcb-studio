/**
 * FirebaseAuthService - Secure Google Account Authentication
 * 
 * Pairs Arc IDE with Arc Mobile using authenticated Google accounts.
 * Eliminates insecure global session IDs by scoping all companion communication
 * to the authenticated user's private UID (`users/${uid}/companion/...`).
 */

import { auth } from './config';
import {
    GoogleAuthProvider,
    signInWithPopup,
    signOut as firebaseSignOut,
    onAuthStateChanged,
    User
} from 'firebase/auth';
import { recordUserLogin } from '../auth/userTrackingService';

export interface AuthUserProfile {
    uid: string;
    email: string | null;
    displayName: string | null;
    photoURL: string | null;
}

class FirebaseAuthService {
    private currentUser: User | null = null;
    private listeners: Set<(user: AuthUserProfile | null) => void> = new Set();

    constructor() {
        if (typeof window !== 'undefined') {
            onAuthStateChanged(auth, (user) => {
                this.currentUser = user;
                const profile = this.getProfile();
                this.listeners.forEach(cb => cb(profile));
                window.dispatchEvent(new CustomEvent('arc-auth-state-changed', { detail: profile }));
            });
        }
    }

    public getProfile(): AuthUserProfile | null {
        if (!this.currentUser) return null;
        return {
            uid: this.currentUser.uid,
            email: this.currentUser.email,
            displayName: this.currentUser.displayName,
            photoURL: this.currentUser.photoURL,
        };
    }

    public getUid(): string | null {
        return this.currentUser?.uid || null;
    }

    public isAuthenticated(): boolean {
        return this.currentUser !== null;
    }

    /**
     * Get secure scoped Firestore path for companion mode.
     * Strictly requires authenticated Google Account UID scoping to eliminate cross-tenant data leaks.
     */
    public getCompanionBasePath(): string {
        const uid = this.getUid();
        const trimmed = (uid || '').trim();
        if (!trimmed || !/^[a-zA-Z0-9_\-]+$/.test(trimmed)) {
            throw new Error('Authentication required: Valid Google Account UID is strictly required for cloud companion synchronization');
        }
        return `users/${trimmed}/companion`;
    }

    /**
     * Safe probe returning null if unauthenticated rather than throwing.
     */
    public getCompanionBasePathSafe(): string | null {
        const uid = this.getUid();
        if (!uid) return null;
        const trimmed = uid.trim();
        if (!trimmed || !/^[a-zA-Z0-9_\-]+$/.test(trimmed)) return null;
        return `users/${trimmed}/companion`;
    }

    /**
     * Sign in with Google Account
     */
    public async signInWithGoogle(): Promise<AuthUserProfile | null> {
        try {
            const provider = new GoogleAuthProvider();
            provider.setCustomParameters({ prompt: 'select_account' });
            const credential = await signInWithPopup(auth, provider);
            this.currentUser = credential.user;

            void credential.user.getIdToken().then((token) => {
                void recordUserLogin({
                    uid: credential.user.uid,
                    email: credential.user.email || '',
                    displayName: credential.user.displayName || '',
                    photoURL: credential.user.photoURL || '',
                    platform: 'arc-ide',
                    provider: 'google.com',
                    firebaseToken: token,
                }).catch(() => {});
            }).catch(() => {});

            return this.getProfile();
        } catch (error: any) {
            console.error('[AuthService] Google Sign-In failed:', error);
            throw new Error(error.message || 'Google Sign-In failed');
        }
    }

    /**
     * Sign out
     */
    public async signOut(): Promise<void> {
        try {
            await firebaseSignOut(auth);
            this.currentUser = null;
        } catch (error) {
            console.error('[AuthService] Sign out error:', error);
        }
    }

    /**
     * Subscribe to authentication state changes
     */
    public onAuthState(callback: (user: AuthUserProfile | null) => void): () => void {
        this.listeners.add(callback);
        callback(this.getProfile());
        return () => {
            this.listeners.delete(callback);
        };
    }
}

export const firebaseAuthService = new FirebaseAuthService();
