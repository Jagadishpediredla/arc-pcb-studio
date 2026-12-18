/**
 * arcEventBus.ts — Unified Strongly-Typed Event Engine for Arc IDE
 *
 * Replaces ad-hoc `window.dispatchEvent(new CustomEvent(...))` calls with a
 * high-performance, strongly-typed pub/sub event bus with automatic listener cleanup,
 * error isolation, and async interruption handling.
 */

export interface ArcEventPayloadMap {
    // Serial & Hardware Telemetry
    'serial:lines-batch': { lines: Array<{ port: string; line: string; timestamp: number }> };
    'serial:monitor-state': { port: string; isOpen: boolean; baud: number; timestamp: number };
    'serial:data': { port: string; key: string; value: any; timestamp: number };
    'serial:reset': { port: string; timestamp: number };
    
    // Compiler & Build Engine
    'compiler:start': { action: 'verify' | 'upload' | 'compile'; timestamp: number };
    'compiler:progress': { state: 'compiling' | 'uploading' | 'done' | 'error'; progress?: number; log?: string };
    'compiler:complete': { success: boolean; duration: number; stats?: any; error?: string };
    'compiler:clear-logs': void;

    // Agent & AI Interoperability
    'agent:mention': {
        type: string;
        content: string;
        label: string;
        source?: string;
        metadata?: Record<string, any>;
    };
    'agent:status': { active: boolean; task?: string };
    'background-task:completed': any;
    'background-task:progress': any;
    'system-notification': string;
    'arc-agent-task-notification': any;

    // Editor & Code Navigation
    'editor:cursor-moved': { line: number; col: number; file?: string };
    'editor:code-navigation': { file: string; line: number; col?: number };
    'editor:save-file': { file?: string };
}

export type ArcEventName = keyof ArcEventPayloadMap;
export type ArcEventListener<E extends ArcEventName> = (payload: ArcEventPayloadMap[E]) => void;

class ArcEventBusEngine {
    private listeners: Map<string, Set<Function>> = new Map();

    /**
     * Subscribe to a typed event with lifecycle cleanup function returned.
     */
    on<E extends ArcEventName>(event: E, listener: ArcEventListener<E>): () => void {
        if (!this.listeners.has(event)) {
            this.listeners.set(event, new Set());
        }
        const set = this.listeners.get(event)!;
        set.add(listener);

        return () => {
            set.delete(listener);
            if (set.size === 0) {
                this.listeners.delete(event);
            }
        };
    }

    /**
     * Emit a typed event to all active subscribers.
     * Also dispatches to window CustomEvent for backward compatibility during migration.
     */
    emit<E extends ArcEventName>(event: E, payload: ArcEventPayloadMap[E]): void {
        const listeners = this.listeners.get(event);
        if (listeners) {
            listeners.forEach((fn) => {
                try {
                    fn(payload);
                } catch (err) {
                    console.error(`[ArcEventBus] Handler error on event '${String(event)}':`, err);
                }
            });
        }

        // Bridge to window CustomEvent for legacy event handlers
        if (typeof window !== 'undefined') {
            const legacyEventName = this.toLegacyEventName(event);
            if (legacyEventName) {
                try {
                    window.dispatchEvent(new CustomEvent(legacyEventName, { detail: payload }));
                } catch {
                    // Ignore window dispatch error if payload contains non-cloneable objects
                }
            }
        }
    }

    /**
     * Wait for a single event matching the filter criteria.
     */
    waitFor<E extends ArcEventName>(
        event: E,
        filter?: (payload: ArcEventPayloadMap[E]) => boolean,
        timeoutMs: number = 30000
    ): Promise<ArcEventPayloadMap[E]> {
        return new Promise((resolve, reject) => {
            let timer: ReturnType<typeof setTimeout> | null = null;
            let unsubscribe: (() => void) | null = null;

            const cleanup = () => {
                if (timer) clearTimeout(timer);
                if (unsubscribe) unsubscribe();
            };

            timer = setTimeout(() => {
                cleanup();
                reject(new Error(`[ArcEventBus] Timeout waiting for event '${String(event)}' after ${timeoutMs}ms`));
            }, timeoutMs);

            unsubscribe = this.on(event, (payload) => {
                if (!filter || filter(payload)) {
                    cleanup();
                    resolve(payload);
                }
            });
        });
    }

    private toLegacyEventName(event: ArcEventName): string | null {
        switch (event) {
            case 'serial:lines-batch': return 'serial-lines-batch';
            case 'serial:monitor-state': return 'serial-monitor-state';
            case 'serial:data': return 'serial-data';
            case 'agent:mention': return 'mention-to-ai';
            case 'editor:cursor-moved': return 'arc-cursor-moved';
            case 'editor:code-navigation': return 'app-code-navigation';
            case 'compiler:clear-logs': return 'clear-terminal-logs';
            default: return null;
        }
    }
}

export const arcEventBus = new ArcEventBusEngine();
