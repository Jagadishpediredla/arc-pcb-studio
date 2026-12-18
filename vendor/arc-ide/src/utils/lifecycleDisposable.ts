/**
 * VS Code-grade Lifecycle Disposal, Safe Storage, Bounded Fetch & User Home Utilities.
 *
 * - `DisposableStore`: Deterministic cleanup of DOM listeners, intervals, timers,
 *   and Tauri event unlisteners so panels/services never leak across workspace switches or HMR.
 * - `reportSoftError`: Replaces silent empty `catch {}` blocks with a bounded ring buffer
 *   surfaced on `window.__arcSoftErrors__` for `/__harness/diagnose` visibility.
 * - `safeLocalStorageSet/Get/Remove`: Guards against `QuotaExceededError` / `SecurityError`.
 * - `fetchWithTimeout`: Prevents unbounded network hangs from stalling agent or toolchain flows.
 * - `resolveUserHomeDir`: Cross-platform Tauri home directory resolver with zero hardcoded developer paths.
 */

export interface IDisposable {
    dispose(): void;
}

export interface SoftErrorEntry {
    scope: string;
    message: string;
    ts: number;
}

const MAX_SOFT_ERRORS = 100;
const softErrorRing: SoftErrorEntry[] = [];

export function reportSoftError(scope: string, error: unknown): void {
    const message =
        error instanceof Error
            ? error.message
            : typeof error === 'string'
                ? error
                : String(error);
    softErrorRing.push({ scope, message, ts: Date.now() });
    if (softErrorRing.length > MAX_SOFT_ERRORS) {
        softErrorRing.shift();
    }
    if (typeof window !== 'undefined') {
        (window as unknown as Record<string, unknown>).__arcSoftErrors__ = softErrorRing;
    }
}

export function getSoftErrors(): readonly SoftErrorEntry[] {
    return softErrorRing;
}

export function safeLocalStorageGet(key: string): string | null {
    try {
        if (typeof localStorage === 'undefined') return null;
        return localStorage.getItem(key);
    } catch (err) {
        reportSoftError(`localStorage.get(${key})`, err);
        return null;
    }
}

export function safeLocalStorageSet(key: string, value: string): boolean {
    try {
        if (typeof localStorage === 'undefined') return false;
        localStorage.setItem(key, value);
        return true;
    } catch (err) {
        reportSoftError(`localStorage.set(${key})`, err);
        return false;
    }
}

export function safeLocalStorageRemove(key: string): void {
    try {
        if (typeof localStorage === 'undefined') return;
        localStorage.removeItem(key);
    } catch (err) {
        reportSoftError(`localStorage.remove(${key})`, err);
    }
}

/**
 * Wraps `fetch` with a deterministic timeout while respecting any caller-provided AbortSignal.
 */
export async function fetchWithTimeout(
    input: RequestInfo | URL,
    init: RequestInit = {},
    timeoutMs: number = 30000
): Promise<Response> {
    const controller = new AbortController();
    const externalSignal = init.signal;
    const onExternalAbort = () => controller.abort();

    if (externalSignal) {
        if (externalSignal.aborted) {
            controller.abort();
        } else {
            externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
    }

    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(input, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
        if (externalSignal) {
            externalSignal.removeEventListener('abort', onExternalAbort);
        }
    }
}

let cachedUserHomeDir: string | null = null;

/**
 * Synchronous best-effort home directory lookup from Tauri-injected window globals.
 * Returns empty string if not yet hydrated (callers should avoid personal path hardcodes).
 */
export function resolveUserHomeDirSync(): string {
    if (cachedUserHomeDir) return cachedUserHomeDir;
    if (typeof window !== 'undefined') {
        const w = window as unknown as Record<string, unknown>;
        const fromWin = typeof w.__ARC_USER_HOME__ === 'string' ? w.__ARC_USER_HOME__.trim() : '';
        if (fromWin) {
            cachedUserHomeDir = fromWin.replace(/\\/g, '/').replace(/\/+$/, '');
            return cachedUserHomeDir;
        }
        // Synchronous fallback: infer home directory from any known /.arc/ workspace path
        // until the async Tauri `get_home_dir` warm-up finishes.
        const candidates = [
            typeof w.__arcActiveProjectPath__ === 'string' ? w.__arcActiveProjectPath__ : '',
            (() => { try { return localStorage.getItem('arc_project_path') || ''; } catch { return ''; } })(),
        ];
        for (const raw of candidates) {
            const norm = raw.trim().replace(/\\/g, '/');
            const idx = norm.toLowerCase().indexOf('/.arc/');
            if (idx > 0) {
                cachedUserHomeDir = norm.slice(0, idx).replace(/\/+$/, '');
                w.__ARC_USER_HOME__ = cachedUserHomeDir;
                return cachedUserHomeDir;
            }
        }
    }
    return '';
}

/**
 * Async cross-platform home directory resolver backed by Tauri `get_home_dir`.
 */
export async function resolveUserHomeDir(): Promise<string> {
    const sync = resolveUserHomeDirSync();
    if (sync) return sync;
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        const dir = await invoke<string>('get_home_dir');
        if (dir && typeof dir === 'string') {
            cachedUserHomeDir = dir.replace(/\\/g, '/').replace(/\/+$/, '');
            if (typeof window !== 'undefined') {
                (window as unknown as Record<string, unknown>).__ARC_USER_HOME__ = cachedUserHomeDir;
            }
            return cachedUserHomeDir;
        }
    } catch (err) {
        reportSoftError('resolveUserHomeDir', err);
    }
    return '';
}

if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    void resolveUserHomeDir();
}

export function toDisposable(fn: () => void): IDisposable {
    let disposed = false;
    return {
        dispose() {
            if (disposed) return;
            disposed = true;
            try {
                fn();
            } catch (err) {
                reportSoftError('toDisposable', err);
            }
        },
    };
}

export class DisposableStore implements IDisposable {
    private readonly items = new Set<IDisposable>();
    private isDisposed = false;

    public add<T extends IDisposable>(disposable: T): T {
        if (this.isDisposed) {
            disposable.dispose();
            return disposable;
        }
        this.items.add(disposable);
        return disposable;
    }

    public addFn(fn: () => void): IDisposable {
        return this.add(toDisposable(fn));
    }

    public addEventListener<K extends keyof WindowEventMap>(
        target: Window,
        type: K,
        listener: (ev: WindowEventMap[K]) => void,
        options?: boolean | AddEventListenerOptions
    ): IDisposable {
        target.addEventListener(type, listener as EventListener, options);
        return this.addFn(() => target.removeEventListener(type, listener as EventListener, options));
    }

    public addInterval(fn: () => void, ms: number): IDisposable {
        const handle = setInterval(fn, ms);
        return this.addFn(() => clearInterval(handle));
    }

    public addTimeout(fn: () => void, ms: number): IDisposable {
        const handle = setTimeout(fn, ms);
        return this.addFn(() => clearTimeout(handle));
    }

    public clear(): void {
        for (const item of Array.from(this.items)) {
            try {
                item.dispose();
            } catch (err) {
                reportSoftError('DisposableStore.clear', err);
            }
        }
        this.items.clear();
    }

    public dispose(): void {
        if (this.isDisposed) return;
        this.isDisposed = true;
        this.clear();
    }
}
