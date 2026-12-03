import { invoke } from '@tauri-apps/api/core';

/**
 * Universal clipboard copy utility that uses native Rust implementation
 * via Tauri invoke for reliability across all environments.
 */
export async function copyToClipboard(text: string): Promise<void> {
    try {
        await invoke('copy_to_clipboard', { text });
        console.log('[Clipboard] Copied to native clipboard');
    } catch (err) {
        console.error('[Clipboard] Native copy failed, falling back to navigator:', err);
        // Fallback to standard web API if native fails
        try {
            await navigator.clipboard.writeText(text);
        } catch (fallbackErr) {
            console.error('[Clipboard] All copy methods failed:', fallbackErr);
        }
    }
}
