/**
 * TransientMemory - Automatic tracking of in-progress tasks
 * 
 * Stores temporary state like background jobs, pending file writes, 
 * and agent "expectations" between chat turns.
 */

import { invoke } from '@tauri-apps/api/core';

export interface BackgroundJob {
    id: string;
    command: string;
    startTime: number;
    cwd?: string;
    status: 'running' | 'completed' | 'failed';
    exitCode?: number;
}

class TransientMemoryClass {
    private activeJobs: Map<string, BackgroundJob> = new Map();
    private completedJobs: BackgroundJob[] = []; // History of recent job completions
    private toolHistory: Array<{ name: string; timestamp: number; summary: string }> = []; // All tools
    private recentlyChangedFiles: Set<string> = new Set();
    private expectations: string[] = [];

    /**
     * Register a new background job
     */
    public registerJob(job: BackgroundJob): void {
        const MAX_ACTIVE_JOBS = 50;
        if (this.activeJobs.size >= MAX_ACTIVE_JOBS) {
            const oldest = this.activeJobs.keys().next().value;
            if (oldest) this.activeJobs.delete(oldest);
        }
        this.activeJobs.set(job.id, job);
    }

    public updateJobStatus(id: string, status: BackgroundJob['status'], exitCode?: number): void {
        const job = this.activeJobs.get(id);
        if (job) {
            job.status = status;
            if (exitCode !== undefined) job.exitCode = exitCode;

            if (status !== 'running') {
                this.completedJobs.unshift({ ...job });
                // Keep only last 5 completed jobs
                if (this.completedJobs.length > 5) this.completedJobs.pop();
                // We keep it in activeJobs for a short while or until pruned
            }
        }
    }

    /**
     * Get all currently running jobs
     */
    public getActiveJobs(): BackgroundJob[] {
        return Array.from(this.activeJobs.values()).filter(j => j.status === 'running');
    }

    /**
     * Record a tool invocation
     */
    public recordToolCall(name: string, summary: string): void {
        this.toolHistory.unshift({ name, timestamp: Date.now(), summary });
        if (this.toolHistory.length > 10) this.toolHistory.pop();
    }

    /**
     * Track a file change
     */
    public trackFileChange(path: string): void {
        this.recentlyChangedFiles.add(path);
        // Keep only last 10
        if (this.recentlyChangedFiles.size > 10) {
            const first = this.recentlyChangedFiles.values().next().value;
            this.recentlyChangedFiles.delete(first);
        }
    }

    /**
     * Get all files changed in the current session/turn
     */
    public getRecentlyChangedFiles(): string[] {
        return Array.from(this.recentlyChangedFiles);
    }

    /**
     * Clear the change tracking (called after linter runs)
     */
    public clearRecentlyChangedFiles(): void {
        this.recentlyChangedFiles.clear();
    }

    /**
     * Add an "expectation" (internal note for the next turn)
     */
    public addExpectation(note: string): void {
        this.expectations.push(note);
    }

    /**
     * Clear expectations (called after they are injected)
     */
    public clearExpectations(): void {
        this.expectations = [];
    }

    // Cached system info (fetched from Tauri backend)
    private cachedSystemInfo: { os: string; shell: string; syntax: string } | null = null;
    private systemInfoPromise: Promise<void> | null = null;

    /**
     * Initialize system info from Tauri backend (call once on startup)
     */
    public async initSystemInfo(): Promise<void> {
        if (this.cachedSystemInfo) return;
        if (this.systemInfoPromise) return this.systemInfoPromise;

        const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
        if (!hasTauri) {
            this.cachedSystemInfo = this.getFallbackEnvironmentInfo();
            return;
        }

        this.systemInfoPromise = (async () => {
            try {
                const info = await invoke<{
                    os: string;
                    arch: string;
                    default_shell: string;
                    shell_syntax: string;
                }>('get_system_info');

                this.cachedSystemInfo = {
                    os: info.os,
                    shell: info.default_shell,
                    syntax: info.shell_syntax
                };
                console.log('[TransientMemory] System info loaded:', this.cachedSystemInfo);
            } catch (e) {
                console.warn('[TransientMemory] Failed to get system info, using fallback:', e);
                // Fallback to navigator-based detection
                this.cachedSystemInfo = this.getFallbackEnvironmentInfo();
            }
        })();

        return this.systemInfoPromise;
    }

    /**
     * Fallback detection (used if Tauri command fails or during SSR)
     */
    private getFallbackEnvironmentInfo(): { os: string; shell: string; syntax: string } {
        if (typeof process !== 'undefined' && process.platform) {
            if (process.platform === 'win32') {
                return { os: 'windows', shell: 'powershell', syntax: 'powershell' };
            } else if (process.platform === 'darwin') {
                return { os: 'macos', shell: 'zsh', syntax: 'posix' };
            } else {
                return { os: 'linux', shell: 'bash', syntax: 'posix' };
            }
        }
        const isWindows = typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows');
        const isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac');

        if (isWindows) {
            return { os: 'windows', shell: 'powershell', syntax: 'powershell' };
        } else if (isMac) {
            return { os: 'macos', shell: 'zsh', syntax: 'posix' };
        } else {
            return { os: 'linux', shell: 'bash', syntax: 'posix' };
        }
    }

}

export const transientMemory = new TransientMemoryClass();

// Auto-initialize system info from Tauri backend on module load
transientMemory.initSystemInfo().catch(() => {
    // Silent fail - will use fallback detection
});
