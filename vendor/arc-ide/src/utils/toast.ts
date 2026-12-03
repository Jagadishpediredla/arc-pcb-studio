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
import { toast } from 'sonner';

const DEFAULT_DURATION = 4000;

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
    ) => toast.promise(fn, messages),

    dismiss: () => toast.dismiss(),
};

// Direct re-export for convenience
export { toast } from 'sonner';
