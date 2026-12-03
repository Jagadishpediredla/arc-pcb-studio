/**
 * GitService - Native Git Operations via git2-rs
 * 
 * Provides auto-initialization and management of Git repos for .ino files.
 * Uses the bundled libgit2 library (no external Git required).
 */

import { invoke } from '@tauri-apps/api/core';
import { getCompatStorage } from '../utils/arcStorage';

// Types matching git.rs structs
export interface GitCommit {
    hash: string;
    message: string;
    author: string;
    date: string;
    stats?: {
        files_changed: number;
        insertions: number;
        deletions: number;
    };
}

export interface GitStatus {
    path: string;
    status: string;
}

export interface GitDiffStats {
    path: string;
    insertions: number;
    deletions: number;
    status: string;
}

class GitService {
    private currentProjectPath: string | null = null;
    private isInitialized: boolean = false;

    /**
     * Get the project folder for a given file path
     * For .ino files, the project folder is the parent directory
     */
    getProjectPath(filePath: string): string {
        // Normalize slashes
        const normalized = filePath.replace(/\\/g, '/');

        // Get parent directory (project folder)
        const parts = normalized.split('/');
        parts.pop(); // Remove filename
        return parts.join('/');
    }

    /**
     * Check if a directory has a Git repository
     */
    async isRepo(projectPath: string): Promise<boolean> {
        try {
            return await invoke<boolean>('git_is_repo', { projectPath });
        } catch (e) {
            console.error('[GitService] isRepo error:', e);
            return false;
        }
    }

    /**
     * Initialize a Git repository for a project
     * Auto-creates initial commit
     */
    async init(projectPath: string): Promise<boolean> {
        try {
            console.log('[GitService] Initializing repo at:', projectPath);
            await invoke<string>('git_init', { projectPath });

            // Create initial commit
            await invoke<string>('git_commit', {
                projectPath,
                message: 'Initial commit'
            });

            console.log('[GitService] Repository initialized with initial commit');
            return true;
        } catch (e) {
            console.error('[GitService] init error:', e);
            return false;
        }
    }

    /**
     * Ensure Git is initialized for a file's project folder
     * This is the main auto-init function
     */
    async ensureGitForFile(filePath: string): Promise<boolean> {
        const projectPath = this.getProjectPath(filePath);

        // Skip if same project already checked
        if (this.currentProjectPath === projectPath && this.isInitialized) {
            return true;
        }

        // Check if repo exists
        const hasRepo = await this.isRepo(projectPath);

        if (!hasRepo) {
            console.log('[GitService] No Git found, auto-initializing for:', projectPath);
            const success = await this.init(projectPath);
            if (success) {
                this.currentProjectPath = projectPath;
                this.isInitialized = true;

                // Dispatch event to update UI
                window.dispatchEvent(new CustomEvent('git-repo-initialized', {
                    detail: { projectPath }
                }));
                window.dispatchEvent(new CustomEvent('git-project-ready', {
                    detail: { projectPath }
                }));
            }
            return success;
        }

        // Repo exists
        this.currentProjectPath = projectPath;
        this.isInitialized = true;
        window.dispatchEvent(new CustomEvent('git-project-ready', {
            detail: { projectPath }
        }));
        return true;
    }

    /**
     * Ensure Git is initialized for a project directory.
     * Auto-creates repo and initial commit if missing.
     */
    async ensureRepo(projectPath: string): Promise<boolean> {
        if (!projectPath) return false;
        try {
            const hasRepo = await this.isRepo(projectPath);
            if (!hasRepo) {
                console.log('[GitService] No Git repo found, auto-initializing for:', projectPath);
                const success = await this.init(projectPath);
                if (success) {
                    this.currentProjectPath = projectPath;
                    this.isInitialized = true;
                    window.dispatchEvent(new CustomEvent('git-repo-initialized', {
                        detail: { projectPath }
                    }));
                    window.dispatchEvent(new CustomEvent('git-project-ready', {
                        detail: { projectPath }
                    }));
                }
                return success;
            }
            this.currentProjectPath = projectPath;
            this.isInitialized = true;
            return true;
        } catch (e) {
            console.error('[GitService] ensureRepo error:', e);
            return false;
        }
    }

    /**
     * Creates a pre-turn baseline checkpoint.
     * If there are uncommitted working tree changes before the turn starts,
     * stages and commits them so they are safely preserved.
     * Returns the exact HEAD commit hash representing the pre-turn baseline state.
     */
    async createPreTurnCheckpoint(projectPath: string, promptPreview: string): Promise<string | null> {
        if (!projectPath) return null;
        try {
            await this.ensureRepo(projectPath);
            const status = await this.getStatus();
            if (status && status.length > 0) {
                const cleanPrompt = promptPreview.trim().slice(0, 50).replace(/[\r\n]+/g, ' ');
                const commitHash = await this.commit(`Pre-turn baseline: ${cleanPrompt}`);
                if (commitHash) return commitHash;
            }
            return await invoke<string>('git_head', { projectPath });
        } catch (e) {
            console.error('[GitService] createPreTurnCheckpoint error:', e);
            return null;
        }
    }

    /**
     * Commits all modifications made by the AI agent during a turn.
     * Returns the new commit hash, or null if no files were touched.
     */
    async commitTurnChanges(projectPath: string, promptPreview: string): Promise<string | null> {
        if (!projectPath) return null;
        try {
            await this.ensureRepo(projectPath);
            const status = await this.getStatus();
            if (status && status.length > 0) {
                const cleanPrompt = promptPreview.trim().slice(0, 50).replace(/[\r\n]+/g, ' ');
                return await this.commit(`Agent turn output: ${cleanPrompt}`);
            }
            return null;
        } catch (e) {
            console.error('[GitService] commitTurnChanges error:', e);
            return null;
        }
    }

    /**
     * Performs a hard reset / rollback to a specific commit.
     */
    async rollbackToCommit(projectPath: string, commitHash: string): Promise<boolean> {
        if (!projectPath || !commitHash) return false;
        try {
            await invoke('git_checkout', { projectPath, commitHash });
            window.dispatchEvent(new CustomEvent('git-commit-created', { detail: { hash: commitHash, message: 'Rollback' } }));
            return true;
        } catch (e) {
            console.error('[GitService] rollbackToCommit error:', e);
            return false;
        }
    }

    /**
     * Get commit history for current project
     */
    async getLog(limit: number = 50): Promise<GitCommit[]> {
        if (!this.currentProjectPath) return [];

        try {
            return await invoke<GitCommit[]>('git_log', {
                projectPath: this.currentProjectPath,
                limit
            });
        } catch (e) {
            console.error('[GitService] getLog error:', e);
            return [];
        }
    }

    /**
     * Get status of changed files
     */
    async getStatus(): Promise<GitStatus[]> {
        if (!this.currentProjectPath) return [];

        try {
            return await invoke<GitStatus[]>('git_status', {
                projectPath: this.currentProjectPath
            });
        } catch (e) {
            console.error('[GitService] getStatus error:', e);
            return [];
        }
    }

    /**
     * Create a commit with all changes
     */
    async commit(message: string): Promise<string | null> {
        if (!this.currentProjectPath) return null;

        try {
            const hash = await invoke<string>('git_commit', {
                projectPath: this.currentProjectPath,
                message
            });

            // Dispatch event to update UI
            window.dispatchEvent(new CustomEvent('git-commit-created', {
                detail: { hash, message }
            }));

            return hash;
        } catch (e) {
            console.error('[GitService] commit error:', e);
            return null;
        }
    }

    /**
     * Get diff for a file (or all files)
     */
    async getDiff(filePath?: string): Promise<string> {
        if (!this.currentProjectPath) return '';

        try {
            return await invoke<string>('git_diff', {
                projectPath: this.currentProjectPath,
                filePath
            });
        } catch (e) {
            console.error('[GitService] getDiff error:', e);
            return '';
        }
    }

    /**
     * Get diff stats (insertions/deletions per file)
     */
    async getDiffStats(): Promise<GitDiffStats[]> {
        if (!this.currentProjectPath) return [];

        try {
            return await invoke<GitDiffStats[]>('git_diff_stats', {
                projectPath: this.currentProjectPath
            });
        } catch (e) {
            console.error('[GitService] getDiffStats error:', e);
            return [];
        }
    }

    /**
     * Get files changed in a commit (or compared to a baseline commit)
     */
    async getCommitFiles(commitHash: string, compareToHash?: string, projectPathOverride?: string): Promise<GitDiffStats[]> {
        const projectPath = projectPathOverride || this.currentProjectPath || getCompatStorage('projectPath') || '';
        if (projectPath && !this.currentProjectPath) this.currentProjectPath = projectPath;
        if (!projectPath || !commitHash) return [];

        try {
            return await invoke<GitDiffStats[]>('git_commit_files', {
                projectPath,
                commitHash,
                compareToHash
            });
        } catch (e) {
            console.error('[GitService] getCommitFiles error:', e);
            return [];
        }
    }

    /**
     * Get diff patch string for a specific file in a commit
     */
    async getCommitFileDiff(commitHash: string, filePath: string, compareToHash?: string, projectPathOverride?: string): Promise<string> {
        const projectPath = projectPathOverride || this.currentProjectPath || getCompatStorage('projectPath') || '';
        if (projectPath && !this.currentProjectPath) this.currentProjectPath = projectPath;
        if (!projectPath || !commitHash || !filePath) return '';

        try {
            return await invoke<string>('git_commit_file_diff', {
                projectPath,
                commitHash,
                filePath,
                compareToHash
            });
        } catch (e) {
            console.error('[GitService] getCommitFileDiff error:', e);
            return '';
        }
    }

    /**
     * Get file content at a specific commit
     */
    async show(hash: string, filePath: string): Promise<string> {
        if (!this.currentProjectPath) return '';

        try {
            return await invoke<string>('git_show', {
                projectPath: this.currentProjectPath,
                hash,
                filePath
            });
        } catch (e) {
            console.error('[GitService] show error:', e);
            return '';
        }
    }

    /**
     * Discard changes to a file
     */
    async discardChanges(filePath: string): Promise<boolean> {
        if (!this.currentProjectPath) return false;

        try {
            await invoke<void>('git_discard_changes', {
                projectPath: this.currentProjectPath,
                filePath
            });
            return true;
        } catch (e) {
            console.error('[GitService] discardChanges error:', e);
            return false;
        }
    }

    /**
     * Stash current changes
     */
    async stash(message?: string): Promise<string> {
        if (!this.currentProjectPath) return '';
        try {
            return await invoke<string>('git_stash', {
                projectPath: this.currentProjectPath,
                message
            });
        } catch (e) {
            console.error('[GitService] stash error:', e);
            return '';
        }
    }

    /**
     * Pop the last stash
     */
    async stashPop(): Promise<boolean> {
        if (!this.currentProjectPath) return false;
        try {
            await invoke<void>('git_stash_pop', {
                projectPath: this.currentProjectPath
            });
            return true;
        } catch (e) {
            console.error('[GitService] stashPop error:', e);
            return false;
        }
    }

    /**
     * List current branches
     */
    async listBranches(): Promise<string[]> {
        if (!this.currentProjectPath) return [];
        try {
            return await invoke<string[]>('git_branch_list', {
                projectPath: this.currentProjectPath
            });
        } catch (e) {
            console.error('[GitService] listBranches error:', e);
            return [];
        }
    }

    /**
     * Create a new branch
     */
    async createBranch(branchName: string): Promise<string | null> {
        if (!this.currentProjectPath || !branchName) return null;
        try {
            return await invoke<string>('git_create_branch', {
                projectPath: this.currentProjectPath,
                branchName
            });
        } catch (e) {
            console.error('[GitService] createBranch error:', e);
            return null;
        }
    }

    /**
     * Switch to an existing branch
     */
    async switchBranch(branchName: string): Promise<string | null> {
        if (!this.currentProjectPath || !branchName) return null;
        try {
            const res = await invoke<string>('git_switch_branch', {
                projectPath: this.currentProjectPath,
                branchName
            });
            window.dispatchEvent(new CustomEvent('git-branch-changed', { detail: { branchName } }));
            return res;
        } catch (e) {
            console.error('[GitService] switchBranch error:', e);
            return null;
        }
    }

    /**
     * Delete a local branch
     */
    async deleteBranch(branchName: string): Promise<boolean> {
        if (!this.currentProjectPath || !branchName) return false;
        try {
            await invoke<string>('git_delete_branch', {
                projectPath: this.currentProjectPath,
                branchName
            });
            return true;
        } catch (e) {
            console.error('[GitService] deleteBranch error:', e);
            return false;
        }
    }

    /**
     * Discard changes for a specific file
     */
    async discardFile(filePath: string): Promise<boolean> {
        if (!this.currentProjectPath || !filePath) return false;
        try {
            await invoke<void>('git_discard_file', {
                projectPath: this.currentProjectPath,
                filePath
            });
            return true;
        } catch (e) {
            console.error('[GitService] discardFile error:', e);
            return false;
        }
    }

    /**
     * Get current project path
     */
    getCurrentProjectPath(): string | null {
        return this.currentProjectPath;
    }

    /**
     * Reset when switching to a different project
     */
    reset(): void {
        this.currentProjectPath = null;
        this.isInitialized = false;
    }
}

// Singleton export
export const gitService = new GitService();
