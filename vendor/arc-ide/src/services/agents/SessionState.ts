/**
 * Session State Manager
 * 
 * Implements Google ADK session.state pattern with prefixed keys:
 * - user:* - User preferences (persists across sessions)
 * - app:* - Application state (current workspace)
 * - agent:* - Agent observations (shared between agents)
 * - temp:* - Temporary per-turn data (cleared each turn)
 * 
 * @see https://google.github.io/adk-docs/sessions/state/
 */

import { ChatMessage } from '../../types';

// Agent observation stored in session state
export interface AgentObservation {
    agentId: string;
    observation: string;
    sources?: string[];
    timestamp: number;
    metadata?: Record<string, any>;
}

// Full session state structure
export interface SessionState {
    // Workspace identifier (based on .ino file path hash)
    workspaceId: string;

    // Chat history for this workspace
    chatHistory: ChatMessage[];

    // Agent observations with prefix pattern
    agentObservations: Record<string, AgentObservation>;

    // User preferences (persists globally)
    userPreferences: {
        defaultBoard?: string;
        defaultPort?: string;
        theme?: string;
        [key: string]: any;
    };

    // Application state (current session)
    appState: {
        activeFile?: string;
        selectedBoard?: string;
        selectedPort?: string;
        isCompiling?: boolean;
        lastCompileResult?: 'success' | 'error';
        [key: string]: any;
    };

    // Temporary per-turn data (cleared on new conversation turn)
    temp: Record<string, any>;

    // Metadata
    lastModified: string;
    version: string;
}

// Create a new empty session state
export function createEmptySessionState(workspaceId: string): SessionState {
    return {
        workspaceId,
        chatHistory: [],
        agentObservations: {},
        userPreferences: {},
        appState: {},
        temp: {},
        lastModified: new Date().toISOString(),
        version: '1.0.0'
    };
}

// Generate workspace ID from file path
export function getWorkspaceId(filePath: string): string {
    // Use a simple hash of the file path
    if (!filePath) return 'default';

    let hash = 0;
    for (let i = 0; i < filePath.length; i++) {
        const char = filePath.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash = hash & hash; // Convert to 32-bit integer
    }

    return `ws_${Math.abs(hash).toString(16)}`;
}

/**
 * Session State Manager Class
 * 
 * Manages state with Google ADK patterns:
 * - Prefixed keys for different state types
 * - Automatic persistence
 * - Agent observation sharing
 */
export class SessionStateManager {
    private state: SessionState;
    private persistCallback?: (state: SessionState) => Promise<void>;
    private isDirty: boolean = false;
    private autoSaveTimer: NodeJS.Timeout | null = null;

    constructor(initialState: SessionState) {
        this.state = initialState;
    }

    // === GETTERS ===

    getWorkspaceId(): string {
        return this.state.workspaceId;
    }

    getChatHistory(): ChatMessage[] {
        return this.state.chatHistory;
    }

    getAgentObservation(agentId: string): AgentObservation | undefined {
        return this.state.agentObservations[agentId];
    }

    getAllAgentObservations(): AgentObservation[] {
        return Object.values(this.state.agentObservations);
    }

    getUserPreference<T = any>(key: string): T | undefined {
        return this.state.userPreferences[key];
    }

    getAppState<T = any>(key: string): T | undefined {
        return this.state.appState[key];
    }

    getTemp<T = any>(key: string): T | undefined {
        return this.state.temp[key];
    }

    // === SETTERS (with ADK prefix pattern) ===

    /**
     * Set a value using ADK prefix pattern:
     * - user:key - User preferences
     * - app:key - App state
     * - agent:agentId - Agent observation
     * - temp:key - Temporary data
     */
    set(prefixedKey: string, value: any): void {
        const [prefix, ...keyParts] = prefixedKey.split(':');
        const key = keyParts.join(':');

        switch (prefix) {
            case 'user':
                this.state.userPreferences[key] = value;
                break;
            case 'app':
                this.state.appState[key] = value;
                break;
            case 'agent':
                if (typeof value === 'object' && value.observation) {
                    this.state.agentObservations[key] = {
                        agentId: key,
                        observation: value.observation,
                        sources: value.sources,
                        timestamp: Date.now(),
                        metadata: value.metadata
                    };
                }
                break;
            case 'temp':
                this.state.temp[key] = value;
                break;
            default:
                // No prefix - default to app state
                this.state.appState[prefixedKey] = value;
        }

        this.markDirty();
    }

    /**
     * Get a value using ADK prefix pattern
     */
    get(prefixedKey: string): any {
        const [prefix, ...keyParts] = prefixedKey.split(':');
        const key = keyParts.join(':');

        switch (prefix) {
            case 'user':
                return this.state.userPreferences[key];
            case 'app':
                return this.state.appState[key];
            case 'agent':
                return this.state.agentObservations[key];
            case 'temp':
                return this.state.temp[key];
            default:
                return this.state.appState[prefixedKey];
        }
    }

    // === CHAT HISTORY ===

    addChatMessage(message: ChatMessage): void {
        this.state.chatHistory.push(message);
        this.markDirty();
    }

    setChatHistory(history: ChatMessage[]): void {
        this.state.chatHistory = history;
        this.markDirty();
    }

    clearChatHistory(): void {
        this.state.chatHistory = [];
        this.markDirty();
    }

    // === AGENT OBSERVATIONS ===

    addAgentObservation(agentId: string, observation: string, sources?: string[], metadata?: Record<string, any>): void {
        this.state.agentObservations[agentId] = {
            agentId,
            observation,
            sources,
            timestamp: Date.now(),
            metadata
        };
        this.markDirty();
    }

    /**
     * Get relevant context from agent observations
     * Returns observations that might be relevant to the query
     */
    getRelevantContext(query: string, maxResults: number = 3): string[] {
        const observations = this.getAllAgentObservations();

        // Simple relevance: sort by recency and return formatted strings
        return observations
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, maxResults)
            .map(obs => `[${obs.agentId}]: ${obs.observation}`);
    }

    // === TEMP STATE (per-turn) ===

    clearTemp(): void {
        this.state.temp = {};
        // Don't mark dirty - temp is not persisted
    }

    // === PERSISTENCE ===

    setPersistCallback(callback: (state: SessionState) => Promise<void>): void {
        this.persistCallback = callback;
    }

    private markDirty(): void {
        this.isDirty = true;
        this.state.lastModified = new Date().toISOString();

        // Auto-save after 1 second of no changes
        if (this.autoSaveTimer) {
            clearTimeout(this.autoSaveTimer);
        }

        this.autoSaveTimer = setTimeout(() => {
            this.persist();
        }, 1000);
    }

    async persist(): Promise<void> {
        if (!this.isDirty) return;

        if (this.persistCallback) {
            try {
                await this.persistCallback(this.state);
                this.isDirty = false;
                console.log('[SessionState] Persisted state for workspace:', this.state.workspaceId);
            } catch (error) {
                console.error('[SessionState] Failed to persist:', error);
            }
        }
    }

    // Get full state (for persistence)
    getFullState(): SessionState {
        return { ...this.state };
    }

    // Replace full state (for loading)
    loadState(state: SessionState): void {
        this.state = state;
        this.isDirty = false;
    }
}

// Global session state instance (singleton pattern)
let globalSessionManager: SessionStateManager | null = null;

export function getSessionManager(): SessionStateManager {
    if (!globalSessionManager) {
        globalSessionManager = new SessionStateManager(createEmptySessionState('default'));
    }
    return globalSessionManager;
}

export function initSessionManager(workspaceId: string, initialState?: Partial<SessionState>): SessionStateManager {
    const state = {
        ...createEmptySessionState(workspaceId),
        ...initialState
    };
    globalSessionManager = new SessionStateManager(state);
    return globalSessionManager;
}
