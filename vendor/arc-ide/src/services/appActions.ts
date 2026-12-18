/**
 * AppActions Service - Centralized Action Registry
 * 
 * Allows AI to directly invoke existing UI buttons/actions without
 * making duplicate API calls. Buttons are already integrated with backend.
 * 
 * AI can:
 * - Trigger compile/upload via existing button handlers
 * - See terminal output in real-time
 * - Control UI state (panels, views)
 */

type ActionHandler = (...args: any[]) => void | Promise<any>;

interface RegisteredAction {
    name: string;
    description: string;
    handler: ActionHandler;
    category: 'compile' | 'upload' | 'file' | 'ui' | 'hardware' | 'terminal';
}

class AppActionsRegistry {
    private actions: Map<string, RegisteredAction> = new Map();

    /**
     * Register an action that AI can invoke
     */
    register(action: RegisteredAction): void {
        this.actions.set(action.name, action);
        console.log(`[AppActions] Registered: ${action.name}`);
    }

    /**
     * Invoke an action by name
     */
    async invoke(name: string, ...args: any[]): Promise<any> {
        const action = this.actions.get(name);
        if (!action) {
            console.warn(`[AppActions] Action not found: ${name}`);
            return { error: `Action '${name}' not found` };
        }
        try {
            console.log(`[AppActions] Invoking: ${name}`, args);
            const result = await action.handler(...args);
            return { success: true, result };
        } catch (e: any) {
            return { error: e.message };
        }
    }

    /**
     * Get all registered actions (for AI context)
     */
    listActions(): { name: string; description: string; category: string }[] {
        return Array.from(this.actions.values()).map(a => ({
            name: a.name,
            description: a.description,
            category: a.category
        }));
    }

    /**
     * Check if action exists
     */
    has(name: string): boolean {
        return this.actions.has(name);
    }

    /**
     * Clear all actions (for cleanup)
     */
    clear(): void {
        this.actions.clear();
    }
}

// Singleton instance
export const appActions = new AppActionsRegistry();

/**
 * Dispatch a custom event to trigger UI actions
 * This is how AI can invoke buttons without direct references
 */
export function dispatchAppAction(action: string, payload?: any): void {
    window.dispatchEvent(new CustomEvent(`app-action-${action}`, {
        detail: payload,
        bubbles: true
    }));
}

/**
 * Pre-defined action names for consistency
 */
export const APP_ACTIONS = {
    // Compile/Upload
    COMPILE: 'compile',
    UPLOAD: 'upload',
    VERIFY: 'verify',

    // File Operations
    SAVE_FILE: 'save_file',
    NEW_FILE: 'new_file',
    OPEN_FILE: 'open_file',

    // UI Controls
    TOGGLE_TERMINAL: 'toggle_terminal',
    TOGGLE_CHAT: 'toggle_chat',
    TOGGLE_SIDEBAR: 'toggle_sidebar',

    // Hardware
    CONNECT_PORT: 'connect_port',
    DISCONNECT_PORT: 'disconnect_port',
    SELECT_BOARD: 'select_board',
    SCAN_BOARDS: 'scan_boards',

    // Terminal
    CLEAR_TERMINAL: 'clear_terminal',
    SEND_SERIAL: 'send_serial',
} as const;

export type AppActionName = typeof APP_ACTIONS[keyof typeof APP_ACTIONS];
