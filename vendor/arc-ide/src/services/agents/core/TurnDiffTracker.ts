/**
 * TurnDiffTracker — In-Memory Baseline Checkpoint & 1-Click Turn Rollback Engine
 * 
 * Strict portability constraint:
 * Pure TypeScript using standard Web APIs.
 * Zero Node/Electron native dependencies — directly runnable in arc-ide and arc-mobile.
 * 
 * Ported from OpenAI Codex:
 * Reference: codex-rs/core/src/turn_diff_tracker.rs
 * 
 * Provides:
 * 1. Pre-turn baseline snapshots of all files before any mutation occurs.
 * 2. Real-time diff computation (unified diff format) between baseline and current disk state.
 * 3. 1-click surgical turn rollback/undo: reverts all files touched in a turn to their pre-turn state
 *    without touching unrelated git files or requiring hard git resets.
 */

export interface BaselineFileRecord {
    filePath: string;
    existsAtStart: boolean;
    originalContent: string;
    currentContent: string;
    timestamp: number;
}

export interface TurnDiffEntry {
    filePath: string;
    isNewFile: boolean;
    isDeleted: boolean;
    originalLineCount: number;
    currentLineCount: number;
    addedLines: number;
    removedLines: number;
    unifiedDiff: string;
}

export interface TurnDiffSummary {
    filesModified: string[];
    filesAdded: string[];
    filesDeleted: string[];
    totalChanges: number;
    diffs: TurnDiffEntry[];
}

export class TurnDiffTracker {
    private baselineMap: Map<string, BaselineFileRecord> = new Map();
    private turnActive: boolean = false;
    private turnId: string = '';

    constructor() {}

    /**
     * Starts tracking a new conversation turn checkpoint.
     */
    startTurn(turnId?: string): void {
        this.baselineMap.clear();
        this.turnActive = true;
        this.turnId = turnId || `turn_${Date.now()}`;
    }

    /**
     * Checks if a turn is currently active.
     */
    isTracking(): boolean {
        return this.turnActive;
    }

    /**
     * Gets the active turn ID.
     */
    getTurnId(): string {
        return this.turnId;
    }

    /**
     * Normalizes file path keys for cross-platform stability (Windows backslash vs POSIX).
     */
    private normalizePath(filePath: string): string {
        return filePath.replace(/\\/g, '/').toLowerCase();
    }

    /**
     * Pre-operation hook: Records the baseline snapshot of a file BEFORE any mutation occurs.
     * If the file has already been recorded in this turn, the original baseline is strictly preserved.
     */
    recordPreOperation(filePath: string, currentContent: string | null): void {
        const key = this.normalizePath(filePath);
        if (this.baselineMap.has(key)) {
            // Already captured pre-turn state for this file; preserve first seen baseline
            return;
        }

        const existsAtStart = currentContent !== null;
        const content = currentContent || '';

        this.baselineMap.set(key, {
            filePath,
            existsAtStart,
            originalContent: content,
            currentContent: content,
            timestamp: Date.now()
        });
    }

    /**
     * Post-operation hook: Updates the accumulated current content of the file.
     */
    recordPostOperation(filePath: string, updatedContent: string | null): void {
        const key = this.normalizePath(filePath);
        let record = this.baselineMap.get(key);

        if (!record) {
            // If pre-operation wasn't called, initialize with empty baseline
            record = {
                filePath,
                existsAtStart: false,
                originalContent: '',
                currentContent: updatedContent || '',
                timestamp: Date.now()
            };
            this.baselineMap.set(key, record);
        } else {
            record.currentContent = updatedContent || '';
        }
    }

    /**
     * Computes a unified diff for all files modified during this turn.
     */
    getTurnDiffSummary(): TurnDiffSummary {
        const filesModified: string[] = [];
        const filesAdded: string[] = [];
        const filesDeleted: string[] = [];
        const diffs: TurnDiffEntry[] = [];

        for (const [_, record] of this.baselineMap.entries()) {
            if (!record.existsAtStart && record.currentContent.length > 0) {
                filesAdded.push(record.filePath);
            } else if (record.existsAtStart && record.currentContent.length === 0) {
                filesDeleted.push(record.filePath);
            } else if (record.originalContent !== record.currentContent) {
                filesModified.push(record.filePath);
            } else {
                continue; // No changes
            }

            const diffEntry = this.generateUnifiedDiffEntry(record);
            diffs.push(diffEntry);
        }

        return {
            filesModified,
            filesAdded,
            filesDeleted,
            totalChanges: filesModified.length + filesAdded.length + filesDeleted.length,
            diffs
        };
    }

    /**
     * Generates standard unified diff lines for a single file.
     */
    private generateUnifiedDiffEntry(record: BaselineFileRecord): TurnDiffEntry {
        const origLines = record.existsAtStart ? record.originalContent.split('\n') : [];
        const currLines = record.currentContent.length > 0 ? record.currentContent.split('\n') : [];

        let addedLines = 0;
        let removedLines = 0;
        const diffLines: string[] = [
            `--- a/${record.filePath}`,
            `+++ b/${record.filePath}`,
            `@@ -1,${origLines.length} +1,${currLines.length} @@`
        ];

        if (!record.existsAtStart) {
            for (const line of currLines) {
                diffLines.push(`+${line}`);
                addedLines++;
            }
        } else if (record.currentContent.length === 0) {
            for (const line of origLines) {
                diffLines.push(`-${line}`);
                removedLines++;
            }
        } else {
            // Simple line diffing
            let i = 0;
            let j = 0;
            while (i < origLines.length || j < currLines.length) {
                if (i < origLines.length && j < currLines.length && origLines[i] === currLines[j]) {
                    diffLines.push(` ${origLines[i]}`);
                    i++;
                    j++;
                } else if (i < origLines.length && (j >= currLines.length || origLines[i] !== currLines[j])) {
                    diffLines.push(`-${origLines[i]}`);
                    removedLines++;
                    i++;
                } else if (j < currLines.length) {
                    diffLines.push(`+${currLines[j]}`);
                    addedLines++;
                    j++;
                }
            }
        }

        return {
            filePath: record.filePath,
            isNewFile: !record.existsAtStart,
            isDeleted: record.existsAtStart && record.currentContent.length === 0,
            originalLineCount: origLines.length,
            currentLineCount: currLines.length,
            addedLines,
            removedLines,
            unifiedDiff: diffLines.join('\n')
        };
    }

    /**
     * Rolls back all file modifications made in this turn to their exact pre-turn baseline.
     * Invokes the provided file system callbacks.
     */
    async rollbackTurn(callbacks: {
        writeFile: (filePath: string, content: string) => Promise<void>;
        deleteFile: (filePath: string) => Promise<void>;
    }): Promise<{
        restoredFiles: string[];
        deletedFiles: string[];
    }> {
        const restoredFiles: string[] = [];
        const deletedFiles: string[] = [];

        for (const [_, record] of this.baselineMap.entries()) {
            if (!record.existsAtStart) {
                // File did not exist before turn -> delete it
                try {
                    await callbacks.deleteFile(record.filePath);
                    deletedFiles.push(record.filePath);
                } catch (err) {
                    console.error(`[TurnDiffTracker] Failed to delete created file ${record.filePath}:`, err);
                }
            } else if (record.originalContent !== record.currentContent) {
                // File was modified -> restore original content
                try {
                    await callbacks.writeFile(record.filePath, record.originalContent);
                    restoredFiles.push(record.filePath);
                } catch (err) {
                    console.error(`[TurnDiffTracker] Failed to restore file ${record.filePath}:`, err);
                }
            }
        }

        // Reset baseline after successful rollback
        this.baselineMap.clear();
        this.turnActive = false;

        return {
            restoredFiles,
            deletedFiles
        };
    }

    /**
     * Clears tracking after a turn has been accepted or completed.
     */
    commitTurn(): void {
        this.baselineMap.clear();
        this.turnActive = false;
    }
}
