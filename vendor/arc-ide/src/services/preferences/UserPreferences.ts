/**
 * User Preferences Service
 * 
 * Manages persistent user settings (auto-compile, auto-upload, etc.)
 * Stores data in ~/.aura/preferences.json
 */

import { localADK } from '../local_adk';

export interface UserPreferencesData {
    auto_compile: boolean;
    auto_upload: boolean;
    git_commit_on_save: boolean;
    use_verbose_logs: boolean;
    [key: string]: boolean | string | number; // Allow extensibility
}

const DEFAULT_PREFERENCES: UserPreferencesData = {
    auto_compile: false,
    auto_upload: false,
    git_commit_on_save: false,
    use_verbose_logs: false
};

class UserPreferencesService {
    private cache: UserPreferencesData | null = null;
    private preferencesPath: string | null = null;

    /**
     * Initialize path and load preferences
     */
    async initialize(): Promise<void> {
        if (this.preferencesPath) return;

        try {
            // Strategy: Get sketchbook path (Documents/Arduino) and go up to User Home
            const sketchbook = await localADK.getSketchbookPath();
            if (!sketchbook) {
                console.warn('[UserPreferences] Could not resolve sketchbook path, using defaults.');
                this.cache = { ...DEFAULT_PREFERENCES };
                return;
            }

            // sketchbook = C:\Users\user\Documents\Arduino
            // Need C:\Users\user\.aura\preferences.json
            // Split by separator (handle both / and \)
            const parts = sketchbook.replace(/\\/g, '/').split('/');

            // Expected depth: Users/Name/Documents/Arduino (length >= 4)
            // We want to keep up to 'Name'
            let homeDir = '';

            // Simple heuristic: if ends with Documents/Arduino or Documents/Arduino15
            const docIndex = parts.findIndex(p => p.toLowerCase() === 'documents');
            if (docIndex > 0) {
                homeDir = parts.slice(0, docIndex).join('/');
            } else {
                // Fallback: Just assume standard windows if structure is weird
                // or parallel sibling of Documents
                homeDir = parts.slice(0, parts.length - 2).join('/');
            }

            this.preferencesPath = `${homeDir}/.aura/preferences.json`;
            console.log('[UserPreferences] Path resolved:', this.preferencesPath);

            await this.load();

        } catch (e) {
            console.error('[UserPreferences] Init failed:', e);
            this.cache = { ...DEFAULT_PREFERENCES };
        }
    }

    /**
     * Load preferences from disk
     */
    async load(): Promise<UserPreferencesData> {
        if (!this.preferencesPath) await this.initialize();
        if (!this.preferencesPath) return DEFAULT_PREFERENCES;

        try {
            const exists = await localADK.fileExists(this.preferencesPath);
            if (!exists) {
                this.cache = { ...DEFAULT_PREFERENCES };
                // Create file with defaults
                await this.save(this.cache);
                return this.cache;
            }

            const content = await localADK.readFile(this.preferencesPath);
            const parsed = JSON.parse(content);

            // Merge with defaults to ensure all keys exist
            this.cache = { ...DEFAULT_PREFERENCES, ...parsed };
            return this.cache!;

        } catch (e) {
            console.error('[UserPreferences] Load error:', e);
            return DEFAULT_PREFERENCES;
        }
    }

    /**
     * Get current preferences (sync access to cache)
     * Returns defaults if not initialized
     */
    get(): UserPreferencesData {
        return this.cache || DEFAULT_PREFERENCES;
    }

    /**
     * Update a specific preference
     */
    async set(key: keyof UserPreferencesData | string, value: any): Promise<boolean> {
        if (!this.cache) await this.initialize();

        this.cache = {
            ...this.get(),
            [key]: value
        };

        return await this.save(this.cache);
    }

    /**
     * Save to disk
     */
    private async save(data: UserPreferencesData): Promise<boolean> {
        if (!this.preferencesPath) return false;
        try {
            const content = JSON.stringify(data, null, 4);
            await localADK.saveFile(this.preferencesPath, content);
            return true;
        } catch (e) {
            console.error('[UserPreferences] Save failed:', e);
            return false;
        }
    }

    /**
     * Get preferences formatted as XML for the Prompt
     */
    getForPrompt(): string {
        const prefs = this.get();
        const lines = ['<user_preferences>'];

        for (const [key, val] of Object.entries(prefs)) {
            lines.push(`  <preference name="${key}">${val}</preference>`);
        }

        lines.push('</user_preferences>');
        return lines.join('\n');
    }
}

export const userPreferences = new UserPreferencesService();
