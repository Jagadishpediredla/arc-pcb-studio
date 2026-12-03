/**
 * Arc IDE User Tracking Service
 * Safely records user login and first-time registration via Arc Cloud Engine (/v1/user/record-login).
 * Zero direct database connections or credentials exposed in the frontend.
 */

export interface UserLoginRecord {
    uid: string;
    email?: string | null;
    displayName?: string | null;
    photoURL?: string | null;
    platform?: 'arc-ide' | 'arc-mobile' | 'web';
    provider?: string;
    appVersion?: string;
    firebaseToken?: string | null;
}

export interface UserLoginResult {
    success: boolean;
    isFirstTimeUser: boolean;
    firstLoginAt: string;
    lastLoginAt: string;
    loginCount: number;
}

import { serverConfig } from '../serverConfig';


export function detectIdeDeviceModel(): string {
    if (typeof navigator === "undefined") return "ARC IDE Desktop";
    const ua = navigator.userAgent || "";
    if (/Windows/i.test(ua)) return "Windows 11 • ARC IDE";
    if (/Macintosh|Mac OS/i.test(ua)) return "macOS • ARC IDE";
    if (/Linux/i.test(ua)) return "Linux • ARC IDE";
    return "ARC IDE Workspace";
}

export function getOrCreateIdeDeviceId(): string {
    try {
        let id = localStorage.getItem("arc_ide_device_id");
        if (!id) {
            id = "ide_" + Math.random().toString(36).slice(2, 10);
            localStorage.setItem("arc_ide_device_id", id);
        }
        return id;
    } catch {
        return "ide_desktop";
    }
}

export async function registerDeviceForCrossDeviceApproval(email: string, token?: string | null): Promise<void> {
    if (!email) return;
    try {
        const cloudUrl = serverConfig.getActiveBaseUrl().replace(/\/+$/, "");
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (token) headers["Authorization"] = `Bearer ${token}`;
        await fetch(`${cloudUrl}/v1/notifications/register-token`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                user_email: email,
                device_id: getOrCreateIdeDeviceId(),
                platform: "desktop",
                token: "arc_ide_live",
                model: detectIdeDeviceModel(),
                app_version: "1.0.0",
            }),
        });
    } catch {}
}

function sanitizeKey(key: string): string {
    return (key || 'unknown_user').replace(/[.#$[\]/]/g, '_');
}

/**
 * Records user login securely via Arc Cloud Engine with offline localStorage fallback.
 */
export async function recordUserLogin(user: UserLoginRecord): Promise<UserLoginResult> {
    if (!user || !user.uid) {
        return {
            success: false,
            isFirstTimeUser: false,
            firstLoginAt: new Date().toISOString(),
            lastLoginAt: new Date().toISOString(),
            loginCount: 1,
        };
    }

    const payload = {
        uid: user.uid,
        email: user.email || '',
        displayName: user.displayName || (user.email ? user.email.split('@')[0] : 'ARC User'),
        photoURL: user.photoURL || '',
        provider: user.provider || 'google.com',
        platform: user.platform || 'arc-ide',
        appVersion: user.appVersion || '1.0.0',
    };

    // 1. Primary Path: Arc Cloud Engine
    try {
        const cloudUrl = serverConfig.getActiveBaseUrl();
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 6000);

        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'X-Tenant-UserId': user.uid,
            'X-Client-Type': 'arc-ide',
        };
        if (user.firebaseToken) {
            headers['Authorization'] = `Bearer ${user.firebaseToken}`;
        }

        const resp = await fetch(`${cloudUrl.replace(/\/+$/, '')}/v1/user/record-login`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
            signal: controller.signal,
        });
        clearTimeout(timeoutId);

        if (resp.ok) {
            const data = await resp.json();
            console.log('[UserTracking] Login successfully recorded via Arc Cloud Engine:', data);
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem('arc_is_first_time_user', String(!!data.isFirstTimeUser));
                localStorage.setItem('arc_first_login_at', data.firstLoginAt || '');
            }
            return {
                success: true,
                isFirstTimeUser: !!data.isFirstTimeUser,
                firstLoginAt: data.firstLoginAt || new Date().toISOString(),
                lastLoginAt: data.lastLoginAt || new Date().toISOString(),
                loginCount: data.loginCount || 1,
            };
        }
    } catch (cloudErr) {
        console.warn('[UserTracking] Arc Cloud Engine record-login deferred, applying safe local fallback:', cloudErr);
    }

    // 2. Safe Local Storage Fallback (Offline Resilience)
    const cleanUid = sanitizeKey(user.uid);
    const nowIso = new Date().toISOString();
    let isFirstTime = false;
    let firstLoginAt = nowIso;
    let loginCount = 1;

    if (typeof localStorage !== 'undefined') {
        try {
            const storedFirst = localStorage.getItem(`arc_first_login_${cleanUid}`);
            const storedCount = localStorage.getItem(`arc_login_count_${cleanUid}`);
            if (storedFirst) {
                firstLoginAt = storedFirst;
                loginCount = (parseInt(storedCount || '1', 10) || 1) + 1;
            } else {
                isFirstTime = true;
                localStorage.setItem(`arc_first_login_${cleanUid}`, nowIso);
            }
            localStorage.setItem(`arc_login_count_${cleanUid}`, String(loginCount));
            localStorage.setItem('arc_is_first_time_user', String(isFirstTime));
            localStorage.setItem('arc_first_login_at', firstLoginAt);
        } catch {}
    }

    return {
        success: true,
        isFirstTimeUser: isFirstTime,
        firstLoginAt,
        lastLoginAt: nowIso,
        loginCount,
    };
}
