const compatKeys = {
    userId: ['arc-user-id', 'aura-user-id', 'userId', 'arc_user_id'],
    userEmail: ['arc-user-email', 'aura-user-email', 'userEmail', 'arc_user_email'],
    projectId: ['arc-project-id', 'aura-project-id', 'projectId', 'arc_project_id'],
    projectPath: ['arc-project-path', 'aura-project-path', 'projectPath', 'arc_project_path'],
    location: ['arc-location', 'aura-location', 'location'],
    activeSessionId: ['arc-active-session-id', 'aura-active-session-id', 'activeSessionId'],
    deviceId: ['arc-device-id', 'aura-device-id', 'deviceId'],
    adkApiUrl: ['arc-adk-api-url', 'aura-adk-api-url', 'adkApiUrl'],
    adkEngineMode: ['arc-adk-engine-mode', 'aura-adk-engine-mode', 'adkEngineMode'],
    adkCloudUrl: ['arc-adk-cloud-url', 'aura-adk-cloud-url', 'adkCloudUrl'],
    adkLocalUrl: ['arc-adk-local-url', 'adk-local-url', 'adkLocalUrl'],
    arc_user_credits: ['arc_user_credits', 'arc-user-credits'],
    authState: ['arc-auth-state', 'aura-auth-state', 'authState'],
    firebaseIdToken: ['arc-firebase-id-token', 'firebaseIdToken', 'arc_firebase_id_token'],
    arcAuthUserJson: ['arc-auth-user-json', 'arcAuthUserJson', 'arc_auth_user_json'],
} as const;

export type CompatKey = keyof typeof compatKeys | (string & {});

const memoryCache = new Map<string, string>();
const STALE_CLOUD_RUN_HOSTS = ['366027813981', 'gamerz-ai-engine', '934795219801', 'arc-cloud-'];

export function getCompatStorage(key: CompatKey): string {
    if (typeof localStorage === 'undefined') return '';
    const cached = memoryCache.get(key);
    if (cached !== undefined) return cached;

    const candidates = compatKeys[key] || [String(key)];
    for (const candidate of candidates) {
        let value = (localStorage.getItem(candidate) || '').trim();
        if (value) {
            if ((key === 'adkCloudUrl' || key === 'adkApiUrl') && STALE_CLOUD_RUN_HOSTS.some(h => value.includes(h))) {
                localStorage.removeItem(candidate);
                value = '';
                continue;
            }
            memoryCache.set(key, value);
            return value;
        }
    }
    memoryCache.set(key, '');
    return '';
}

export function setCompatStorage(key: CompatKey, value: string): void {
    if (typeof localStorage === 'undefined') return;
    const normalized = value ?? '';
    memoryCache.set(key, normalized);
    const candidates = compatKeys[key] || [String(key)];
    localStorage.setItem(candidates[0], normalized);
}

export function removeCompatStorage(key: CompatKey): void {
    if (typeof localStorage === 'undefined') return;
    memoryCache.delete(key);
    const candidates = compatKeys[key] || [String(key)];
    for (const candidate of candidates) {
        localStorage.removeItem(candidate);
    }
}

// Invalidate in-memory cache when storage changes across windows
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', () => {
        memoryCache.clear();
    });
}

