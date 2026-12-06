/**
 * Arc IDE — Centralized Toast Utility
 *
 * Use these helpers anywhere in the app instead of importing sonner directly.
 * This makes it easy to swap the underlying library later if needed.
 *
 * Usage:
 *   import { arcToast } from '@/utils/toast';
 *   arcToast.error('Board not selected');
 *   arcToast.success('Compiled successfully');
 *   arcToast.warning('Timeout — check server');
 *   arcToast.info('Uploading firmware...');
 *   arcToast.promise(compileFn(), { loading: 'Compiling...', success: 'Done!', error: 'Failed' });
 */
import { toast as sonnerToast } from 'sonner';

const DEFAULT_DURATION = 4000;

/**
 * Keeps toast copy short and user-friendly: strips raw multi-option FQBN strings
 * (e.g. esp32:esp32:esp32s3:UploadSpeed=921600,USBMode=...) and collapses long
 * paths or multi-line compiler traces into a clean single-line summary.
 */
export function sanitizeToastText(text?: unknown, maxLen: number = 96): string | undefined {
    if (text === undefined || text === null) return undefined;
    if (typeof text !== 'string') return String(text);
    let clean = text
        // Strip raw FQBN option lists after the 3rd colon (vendor:arch:board:opt1=v1,opt2=v2...)
        .replace(/([a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+):[^\s"'\]]+/g, '$1')
        // Strip deep build staging path prefixes (C:\...\build\sketch\file.ino:31:22: -> file.ino:31:)
        .replace(/[A-Za-z]:[\\/][^\s:]+[\\/]([^\\/:\s]+\.\w+):(\d+)(?::\d+)?:/g, '$1:$2:')
        // Collapse newlines and redundant whitespace
        .replace(/[\r\n]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
    if (clean.length > maxLen) {
        clean = clean.slice(0, maxLen - 1).trimEnd() + '…';
    }
    return clean;
}

function sanitizeOpts(opts?: any): any {
    if (!opts || typeof opts !== 'object') return opts;
    if (typeof opts.description === 'string') {
        return { ...opts, description: sanitizeToastText(opts.description, 100) };
    }
    return opts;
}

// Wrap direct toast re-export too so every toast.success/error/info/warning across the app stays concise
export const toast: typeof sonnerToast = Object.assign(
    ((message: any, data?: any) =>
        sonnerToast(typeof message === 'string' ? (sanitizeToastText(message, 84) || message) : message, sanitizeOpts(data))) as any,
    sonnerToast,
    {
        error: (message: any, data?: any) =>
            sonnerToast.error(typeof message === 'string' ? (sanitizeToastText(message, 84) || message) : message, sanitizeOpts(data)),
        warning: (message: any, data?: any) =>
            sonnerToast.warning(typeof message === 'string' ? (sanitizeToastText(message, 84) || message) : message, sanitizeOpts(data)),
        success: (message: any, data?: any) =>
            sonnerToast.success(typeof message === 'string' ? (sanitizeToastText(message, 84) || message) : message, sanitizeOpts(data)),
        info: (message: any, data?: any) =>
            sonnerToast.info(typeof message === 'string' ? (sanitizeToastText(message, 84) || message) : message, sanitizeOpts(data)),
    }
);

export const arcToast = {
    error: (message: string, description?: string) =>
        toast.error(message, { description, duration: DEFAULT_DURATION }),

    warning: (message: string, description?: string) =>
        toast.warning(message, { description, duration: DEFAULT_DURATION }),

    success: (
        message: string,
        description?: string,
        action?: { label: string; onClick: () => void },
        duration: number = 3000
    ) =>
        toast.success(message, { description, action, duration }),

    info: (message: string, description?: string) =>
        toast.info(message, { description, duration: DEFAULT_DURATION }),

    promise: <T>(
        fn: Promise<T>,
        messages: { loading: string; success: string; error: string }
    ) => sonnerToast.promise(fn, messages),

    dismiss: () => sonnerToast.dismiss(),
};
