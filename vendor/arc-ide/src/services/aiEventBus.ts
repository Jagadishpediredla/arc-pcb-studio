/**
 * AI Event Bus - Interrupt-Based Notification System
 * 
 * Shared event stack for AI to:
 * - Wait for completion events (compile done, upload done)
 * - Receive terminal output notifications
 * - Get interrupted when actions complete
 * 
 * Uses pub/sub pattern with Promises for async waiting.
 */

export interface AIEvent {
    type: 'compile_complete' | 'upload_complete' | 'install_complete' | 'terminal_output' | 'error' | 'port_connected' | 'port_disconnected' | 'hardware_debug_event' | 'agent_generating_start' | 'agent_generating_stop';
    success: boolean;
    message: string;
    data?: any;
    timestamp: number;
}

type EventCallback = (event: AIEvent) => void;

class AIEventBus {
    private listeners: Map<string, Set<EventCallback>> = new Map();
    private eventStack: AIEvent[] = [];
    private pendingWaiters: Map<string, { resolve: (event: AIEvent) => void; timeout: NodeJS.Timeout }[]> = new Map();
    private readonly MAX_STACK_SIZE = 100;

    /**
     * Subscribe to events of a specific type
     */
    on(eventType: AIEvent['type'], callback: EventCallback): () => void {
        if (!this.listeners.has(eventType)) {
            this.listeners.set(eventType, new Set());
        }
        this.listeners.get(eventType)!.add(callback);

        // Return unsubscribe function
        return () => {
            this.listeners.get(eventType)?.delete(callback);
        };
    }

    /**
     * Emit an event (notifies all listeners)
     */
    emit(event: Omit<AIEvent, 'timestamp'>): void {
        const fullEvent: AIEvent = {
            ...event,
            timestamp: Date.now()
        };

        // Add to stack
        this.eventStack.push(fullEvent);
        if (this.eventStack.length > this.MAX_STACK_SIZE) {
            this.eventStack = this.eventStack.slice(-this.MAX_STACK_SIZE);
        }

        console.log(`[AIEventBus] Emitting: ${event.type}`, event.message);

        // Notify subscribers
        const listeners = this.listeners.get(event.type);
        listeners?.forEach(callback => {
            try {
                callback(fullEvent);
            } catch (e) {
                console.error('[AIEventBus] Callback error:', e);
            }
        });

        // Resolve pending waiters
        const waiters = this.pendingWaiters.get(event.type);
        if (waiters) {
            waiters.forEach(({ resolve, timeout }) => {
                clearTimeout(timeout);
                resolve(fullEvent);
            });
            this.pendingWaiters.set(event.type, []);
        }
    }

    /**
     * Wait for a specific event type (async/await friendly)
     * Returns a Promise that resolves when the event occurs
     */
    async waitFor(eventType: AIEvent['type'], timeoutMs: number = 60000): Promise<AIEvent> {
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error(`Timeout waiting for ${eventType}`));
            }, timeoutMs);

            if (!this.pendingWaiters.has(eventType)) {
                this.pendingWaiters.set(eventType, []);
            }
            this.pendingWaiters.get(eventType)!.push({ resolve, timeout });
        });
    }

    /**
     * Get recent events from stack
     */
    getRecentEvents(count: number = 10): AIEvent[] {
        return this.eventStack.slice(-count);
    }

    /**
     * Get last event of a specific type
     */
    getLastEvent(eventType: AIEvent['type']): AIEvent | undefined {
        for (let i = this.eventStack.length - 1; i >= 0; i--) {
            if (this.eventStack[i].type === eventType) {
                return this.eventStack[i];
            }
        }
        return undefined;
    }

    /**
     * Clear event stack
     */
    clearStack(): void {
        this.eventStack = [];
    }

    /**
     * Get stack for AI context
     */
    getStackSummary(): string {
        const recent = this.getRecentEvents(5);
        return recent.map(e => `[${e.type}] ${e.success ? '✓' : '✗'} ${e.message}`).join('\n');
    }
}

// Singleton
export const aiEventBus = new AIEventBus();

/**
 * Helper functions for common events
 */
export const AIEvents = {
    compileComplete: (success: boolean, message: string, data?: any) => {
        aiEventBus.emit({ type: 'compile_complete', success, message, data });
    },
    uploadComplete: (success: boolean, message: string, data?: any) => {
        aiEventBus.emit({ type: 'upload_complete', success, message, data });
    },
    installComplete: (success: boolean, message: string, data?: any) => {
        aiEventBus.emit({ type: 'install_complete', success, message, data });
    },
    terminalOutput: (message: string, data?: any) => {
        aiEventBus.emit({ type: 'terminal_output', success: true, message, data });
    },
    error: (message: string, data?: any) => {
        aiEventBus.emit({ type: 'error', success: false, message, data });
    },
    portConnected: (port: string) => {
        aiEventBus.emit({ type: 'port_connected', success: true, message: `Connected to ${port}`, data: { port } });
    },
    portDisconnected: (port: string) => {
        aiEventBus.emit({ type: 'port_disconnected', success: true, message: `Disconnected from ${port}`, data: { port } });
    },
    hardwareDebugEvent: (message: string, data: any) => {
        aiEventBus.emit({ type: 'hardware_debug_event', success: true, message, data });
    },
    agentGeneratingStart: (agentId: string) => {
        aiEventBus.emit({ type: 'agent_generating_start', success: true, message: `Agent ${agentId} started generating`, data: { agentId } });
    },
    agentGeneratingStop: (agentId: string) => {
        aiEventBus.emit({ type: 'agent_generating_stop', success: true, message: `Agent ${agentId} stopped generating`, data: { agentId } });
    }
};

/**
 * Terminal output watcher for AI
 * Watches for specific patterns and notifies when found
 */
export class TerminalWatcher {
    private patterns: Map<string, RegExp> = new Map();
    private unsubscribe: (() => void) | null = null;

    /**
     * Add a pattern to watch for
     */
    addPattern(name: string, pattern: RegExp): void {
        this.patterns.set(name, pattern);
    }

    /**
     * Start watching terminal output
     */
    start(onMatch: (patternName: string, line: string) => void): void {
        this.unsubscribe = aiEventBus.on('terminal_output', (event) => {
            for (const [name, pattern] of this.patterns) {
                if (pattern.test(event.message)) {
                    onMatch(name, event.message);
                }
            }
        });
    }

    /**
     * Stop watching
     */
    stop(): void {
        this.unsubscribe?.();
        this.unsubscribe = null;
    }
}
