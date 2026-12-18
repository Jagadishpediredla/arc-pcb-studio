/**
 * Scratchpad: Temporary Agent Working Memory
 * Persists within session, cleared between sessions
 * 
 * Based on context engineering research:
 * - Write context: Save info outside context window
 * - Prevents context rot by offloading working memory
 */

interface ScratchpadEntry {
    value: any;
    metadata?: any;
    timestamp: number;
    sessionId: string;
}

export class AgentScratchpad {
    private storage: Map<string, ScratchpadEntry> = new Map();
    private sessionId: string;

    constructor(sessionId: string) {
        this.sessionId = sessionId;
        this.loadFromStorage();
        console.log(`[Scratchpad] Initialized for session: ${sessionId}`);
    }

    /**
     * Write value to scratchpad
     */
    write(key: string, value: any, metadata?: any): void {
        this.storage.set(key, {
            value,
            metadata,
            timestamp: Date.now(),
            sessionId: this.sessionId
        });
        this.persist();
        console.log(`[Scratchpad] Wrote: ${key}`);
    }

    /**
     * Read value from scratchpad
     */
    read(key: string): any | undefined {
        const entry = this.storage.get(key);
        if (entry) {
            console.log(`[Scratchpad] Read: ${key}`);
            return entry.value;
        }
        return undefined;
    }

    /**
     * Check if key exists
     */
    has(key: string): boolean {
        return this.storage.has(key);
    }

    /**
     * Delete key
     */
    delete(key: string): boolean {
        const result = this.storage.delete(key);
        if (result) {
            this.persist();
            console.log(`[Scratchpad] Deleted: ${key}`);
        }
        return result;
    }

    /**
     * List all keys
     */
    listKeys(filter?: (key: string) => boolean): string[] {
        const keys = Array.from(this.storage.keys());
        return filter ? keys.filter(filter) : keys;
    }

    /**
     * Get all entries
     */
    getAll(): Record<string, any> {
        const entries: Record<string, any> = {};
        this.storage.forEach((entry, key) => {
            entries[key] = entry.value;
        });
        return entries;
    }

    /**
     * Clear all entries
     */
    clear(): void {
        this.storage.clear();
        localStorage.removeItem(`scratchpad_${this.sessionId}`);
        console.log(`[Scratchpad] Cleared session: ${this.sessionId}`);
    }

    /**
     * Persist to localStorage
     */
    private persist(): void {
        try {
            const data = Array.from(this.storage.entries());
            localStorage.setItem(
                `scratchpad_${this.sessionId}`,
                JSON.stringify(data)
            );
        } catch (e) {
            console.error('[Scratchpad] Failed to persist:', e);
        }
    }

    /**
     * Load from localStorage
     */
    private loadFromStorage(): void {
        try {
            const data = localStorage.getItem(`scratchpad_${this.sessionId}`);
            if (data) {
                const entries: [string, ScratchpadEntry][] = JSON.parse(data);
                this.storage = new Map(entries);
                console.log(`[Scratchpad] Loaded ${entries.length} entries`);
            }
        } catch (e) {
            console.error('[Scratchpad] Failed to load:', e);
        }
    }

    /**
     * Get session statistics
     */
    getStats(): {
        sessionId: string;
        entryCount: number;
        totalSize: number;
        oldestEntry: number | null;
        newestEntry: number | null;
    } {
        const entries = Array.from(this.storage.values());
        const timestamps = entries.map(e => e.timestamp);

        return {
            sessionId: this.sessionId,
            entryCount: this.storage.size,
            totalSize: JSON.stringify(Array.from(this.storage.entries())).length,
            oldestEntry: timestamps.length > 0 ? Math.min(...timestamps) : null,
            newestEntry: timestamps.length > 0 ? Math.max(...timestamps) : null
        };
    }

    /**
     * Add observation (for agent communication)
     * Observations are stored as sequential entries
     */
    addObservation(observation: string): void {
        const key = `obs_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        this.write(key, observation, { type: 'observation' });
    }

    /**
     * Get relevant observations (simple keyword matching)
     * Returns observations that contain query keywords
     */
    getRelevant(query: string, limit: number = 5): string[] {
        const queryLower = query.toLowerCase();
        const queryWords = queryLower.split(/\s+/).filter(w => w.length > 2);

        const observations: Array<{ key: string; value: string; score: number }> = [];

        this.storage.forEach((entry, key) => {
            if (key.startsWith('obs_') && typeof entry.value === 'string') {
                const valueLower = entry.value.toLowerCase();
                let score = 0;

                // Score based on keyword matches
                queryWords.forEach(word => {
                    if (valueLower.includes(word)) {
                        score += 1;
                    }
                });

                if (score > 0) {
                    observations.push({ key, value: entry.value, score });
                }
            }
        });

        // Sort by score descending and return top N
        return observations
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
            .map(obs => obs.value);
    }
}

// Example usage:
/*
const scratchpad = new AgentScratchpad('session_123');

// Agent writes compilation plan
scratchpad.write('compilation_plan', {
  steps: ['analyze deps', 'compile core', 'link'],
  board: 'Arduino Uno',
  estimatedTime: 5000
});

// Later, agent retrieves the plan
const plan = scratchpad.read('compilation_plan');
console.log(plan); // { steps: [...], board: 'Arduino Uno', ... }

// Check stats
console.log(scratchpad.getStats());
*/
