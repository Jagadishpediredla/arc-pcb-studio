import React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Icon } from '../Icon';

export interface ConfirmationModalProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void;
    title: string;
    message: string;
    note?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    variant?: 'danger' | 'warning' | 'primary';
    isProcessing?: boolean;
}

export const ConfirmationModal: React.FC<ConfirmationModalProps> = ({
    isOpen,
    onClose,
    onConfirm,
    title,
    message,
    note,
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    variant = 'danger',
    isProcessing = false
}) => {
    const [internalOpen, setInternalOpen] = React.useState(isOpen);

    React.useEffect(() => {
        if (isOpen) {
            window.dispatchEvent(new CustomEvent('arc-native-overlay-hide'));
            return () => {
                window.dispatchEvent(new CustomEvent('arc-native-overlay-show'));
            };
        }
    }, [isOpen]);

    const variantStyles = {
        danger: {
            icon: 'delete_forever',
            color: 'text-red-400',
            confirmBtn: 'bg-red-500/90 hover:bg-red-600 text-white shadow-red-500/20'
        },
        warning: {
            icon: 'warning',
            color: 'text-amber-400',
            confirmBtn: 'bg-amber-500/90 hover:bg-amber-600 text-white shadow-amber-500/20'
        },
        primary: {
            icon: 'info',
            color: 'text-primary',
            confirmBtn: 'bg-primary hover:bg-primary/90 text-white shadow-primary/20'
        }
    }[variant];

    return (
        <DialogPrimitive.Root open={isOpen} onOpenChange={(open) => !open && !isProcessing && onClose()}>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Overlay className="fixed inset-0 z-[999999] bg-black/60 backdrop-blur-md animate-in fade-in-0 duration-150" />
                <DialogPrimitive.Content
                    onEscapeKeyDown={(e) => isProcessing && e.preventDefault()}
                    onPointerDownOutside={(e) => isProcessing && e.preventDefault()}
                    className="fixed left-[50%] top-[50%] z-[999999] w-full max-w-[340px] translate-x-[-50%] translate-y-[-50%] overflow-hidden rounded-xl border-0 bg-[#12151D] shadow-[0_25px_80px_rgba(0,0,0,0.95)] animate-in fade-in-0 zoom-in-95 duration-150 outline-none select-none"
                >
                    <div className="p-4">
                        <div className="flex items-center gap-2.5">
                            <div className={`flex h-8 w-8 items-center justify-center rounded-lg bg-white/5 ${variantStyles.color}`}>
                                <Icon name={variantStyles.icon} className="text-[18px]" />
                            </div>
                            <DialogPrimitive.Title className="text-sm font-semibold text-text-primary">
                                {title}
                            </DialogPrimitive.Title>
                        </div>
                        
                        <DialogPrimitive.Description className="mt-2 text-xs leading-relaxed text-text-secondary">
                            {message}
                        </DialogPrimitive.Description>

                        {note && (
                            <div className="mt-2.5 rounded-lg bg-[#161B24] px-3 py-2 text-[12px] font-sans text-slate-200 leading-relaxed border-0 shadow-sm">
                                {note}
                            </div>
                        )}

                        <div className="mt-4 flex items-center justify-end gap-2 pt-2">
                            <button
                                type="button"
                                onClick={onClose}
                                disabled={isProcessing}
                                className="flex-1 rounded-md px-3 py-1.5 text-xs font-medium text-text-tertiary hover:bg-white/5 hover:text-text-primary transition-colors disabled:opacity-50 border-0 bg-transparent cursor-pointer"
                            >
                                {cancelLabel}
                            </button>
                            
                            <button
                                type="button"
                                onClick={onConfirm}
                                disabled={isProcessing}
                                className={`flex-1 flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-semibold transition-all disabled:opacity-50 border-0 cursor-pointer ${variantStyles.confirmBtn}`}
                            >
                                {isProcessing ? (
                                    <span className="material-symbols-outlined text-[14px] animate-spin">progress_activity</span>
                                ) : (
                                    confirmLabel
                                )}
                            </button>
                        </div>
                    </div>
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    );
};
