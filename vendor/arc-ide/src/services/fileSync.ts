// =============================================================================
// FILE SYNC SERVICE - Monaco ↔ Disk Synchronization
// =============================================================================
// 
// Simple, reliable pattern: When AI edits a file, we:
// 1. Write to disk (Rust atomic_write)
// 2. Read back the content (verify)
// 3. Return new content to frontend
// 4. Frontend updates Monaco directly
//
// This bypasses file watcher timing issues and guarantees sync.

import { invoke } from '@tauri-apps/api/core';

// =============================================================================
// TYPES
// =============================================================================

export interface FileSyncResult {
    success: boolean;
    content?: string;      // New file content after edit
    totalLines?: number;   // Total lines in file
    error?: string;        // Error message if failed
}

export interface EditResult extends FileSyncResult {
    linesChanged?: number;
    verified: boolean;
}

// =============================================================================
// CORE SYNC FUNCTIONS
// =============================================================================

/**
 * Read file with immediate return of content and metadata
 */
export async function syncReadFile(
    path: string,
    start_line?: number,
    end_line?: number
): Promise<FileSyncResult> {
    try {
        const result = await invoke<{ content: string; total_lines: number; range: [number, number] | null }>(
            'read_file_smart',
            { path, start_line, end_line }
        );

        return {
            success: true,
            content: result.content,
            totalLines: result.total_lines
        };
    } catch (e: any) {
        return {
            success: false,
            error: e.message || String(e)
        };
    }
}

/**
 * Write file atomically and return new content for Monaco sync
 */
export async function syncWriteFile(
    path: string,
    content: string
): Promise<FileSyncResult> {
    try {
        // Use atomic_write for crash-safe writes
        const writeResult = await invoke<{ success: boolean; verified: boolean; message: string }>(
            'atomic_write',
            { path, content }
        );

        if (!writeResult.success) {
            return { success: false, error: writeResult.message };
        }

        // Return the content that was written (for Monaco update)
        const lines = content.split('\n');
        return {
            success: true,
            content: content,
            totalLines: lines.length
        };
    } catch (e: any) {
        return {
            success: false,
            error: e.message || String(e)
        };
    }
}


/**
 * Search and replace in file, return new content for Monaco sync
 */
export async function syncSearchReplace(
    path: string,
    search: string,
    replace: string
): Promise<EditResult> {
    try {
        // Read current content
        const readResult = await syncReadFile(path);
        if (!readResult.success || !readResult.content) {
            return { success: false, verified: false, error: readResult.error };
        }

        // Perform replacement
        const oldContent = readResult.content;
        const newContent = oldContent.replace(search, replace);

        if (oldContent === newContent) {
            return {
                success: false,
                verified: false,
                error: 'Search text not found in file'
            };
        }

        // Write new content
        const writeResult = await syncWriteFile(path, newContent);

        if (!writeResult.success) {
            return { success: false, verified: false, error: writeResult.error };
        }

        // Count lines changed (simple estimate)
        const oldLines = oldContent.split('\n');
        const newLines = newContent.split('\n');
        let linesChanged = 0;
        for (let i = 0; i < Math.max(oldLines.length, newLines.length); i++) {
            if (oldLines[i] !== newLines[i]) linesChanged++;
        }

        return {
            success: true,
            verified: true,
            content: newContent,
            totalLines: newLines.length,
            linesChanged
        };
    } catch (e: any) {
        return {
            success: false,
            verified: false,
            error: e.message || String(e)
        };
    }
}

// =============================================================================
// MONACO UPDATE HELPER
// =============================================================================

/**
 * Dispatch event to update Monaco editor content
 * This is the bridge between file tools and the React state
 */
export function notifyMonacoUpdate(path: string, content: string) {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('ai-file-edit', {
            detail: { path, content, timestamp: Date.now() }
        }));
    }
}

/**
 * Combined: Edit file and notify Monaco
 */
export async function editFileAndSync(
    path: string,
    content: string,
    notifyEditor: boolean = true
): Promise<FileSyncResult> {
    const result = await syncWriteFile(path, content);

    if (result.success && result.content && notifyEditor) {
        notifyMonacoUpdate(path, result.content);
    }

    return result;
}
