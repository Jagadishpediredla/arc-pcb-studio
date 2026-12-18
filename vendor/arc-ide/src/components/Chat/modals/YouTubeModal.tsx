import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { serverConfig } from '../../../services/serverConfig';

export interface YouTubeModalProps {
    isOpen: boolean;
    initialUrl?: string;
    onClose: () => void;
    onAdd: (url: string, onProgress: (status: string) => void) => Promise<{ artifactName?: string; artifactPath?: string; warnings?: string } | void> | void;
}

export const YouTubeModal: React.FC<YouTubeModalProps> = React.memo(({
    isOpen,
    initialUrl,
    onClose,
    onAdd,
}) => {
    const [url, setUrl] = useState(initialUrl || '');
    const [error, setError] = useState('');
    const [videoId, setVideoId] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [successMessage, setSuccessMessage] = useState('');
    const [statusLine, setStatusLine] = useState('');

    const parseId = (input: string) => {
        const regExp = /^.*(youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|\&v=)([^#\&\?]*).*/;
        const match = input.match(regExp);
        return (match && match[2].length === 11) ? match[2] : null;
    };

    useEffect(() => {
        const id = parseId(url);
        setVideoId(id);
        if (url && !id) setError('Invalid YouTube URL');
        else if (!isSubmitting) setError('');
    }, [url, isSubmitting]);

    useEffect(() => {
        if (!isOpen) {
            setUrl('');
            setError('');
            setVideoId(null);
            setIsSubmitting(false);
            setSuccessMessage('');
            setStatusLine('');
        } else {
            window.dispatchEvent(new CustomEvent('arc-native-overlay-hide'));
            if (initialUrl) setUrl(initialUrl);
            return () => {
                window.dispatchEvent(new CustomEvent('arc-native-overlay-show'));
            };
        }
    }, [isOpen, initialUrl]);

    // Handle Escape key to close
    useEffect(() => {
        if (!isOpen) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !isSubmitting) {
                e.preventDefault();
                onClose();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, isSubmitting, onClose]);

    if (!isOpen) return null;

    const modalContent = (
        <div 
            role="dialog"
            aria-modal="true"
            data-modal="true"
            className="fixed inset-0 z-[999999] flex items-center justify-center p-4 animate-in fade-in duration-200"
        >
            <div className="absolute inset-0 bg-black/75 backdrop-blur-md" onClick={!isSubmitting ? onClose : undefined} />
            <div 
                className="relative z-10 bg-panel border-0 rounded-2xl w-full max-w-lg shadow-[0_25px_80px_rgba(0,0,0,0.95)] overflow-hidden animate-in zoom-in-95 duration-200"
                onClick={e => e.stopPropagation()}
            >
                <div className="px-6 py-4 bg-card border-0 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2.5">
                        <span className="material-symbols-outlined text-red-500 text-[20px]">smart_display</span>
                        Add YouTube Video
                    </h3>
                    <button 
                        onClick={onClose} 
                        disabled={isSubmitting}
                        className="w-8 h-8 flex items-center justify-center hover:bg-bg-hover rounded-lg text-icon-secondary hover:text-text-primary transition-colors border-0 shadow-none cursor-pointer disabled:opacity-30 shrink-0"
                    >
                        <span className="material-symbols-outlined text-[18px] leading-none">close</span>
                    </button>
                </div>

                <div className="p-6 space-y-5 bg-panel">
                    {isSubmitting && (
                        <div className="rounded-xl border-0 bg-cyan-500/10 px-4 py-3 shadow-lg">
                            <div className="flex items-center gap-3 text-sm text-cyan-200">
                                <div className="flex items-center gap-1.5">
                                    <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-pulse" />
                                    <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-pulse [animation-delay:120ms]" />
                                    <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-pulse [animation-delay:240ms]" />
                                </div>
                                <span className="font-medium">Processing Memory Stream...</span>
                            </div>
                            <p className="mt-1.5 text-[10px] uppercase tracking-wider font-bold text-cyan-400/80">
                                {statusLine || 'Processing metadata and transcript'}
                            </p>
                        </div>
                    )}
                    {successMessage && !isSubmitting && (
                        <div className="rounded-xl border-0 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-400 flex items-center gap-3 shadow-lg">
                            <span className="material-symbols-outlined text-[20px]">check_circle</span>
                            <span className="font-medium">{successMessage} — Added to Context</span>
                        </div>
                    )}
                    <div className="space-y-2">
                        <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider pl-0.5">Video URL</label>
                        <div className="relative group">
                            <input
                                autoFocus
                                type="text"
                                value={url}
                                onChange={(e) => setUrl(e.target.value)}
                                placeholder="https://www.youtube.com/watch?v=..."
                                className={`w-full bg-card border-0 rounded-xl px-4 py-3 text-xs text-text-primary placeholder-white/30 focus:outline-none focus:ring-1 focus:ring-primary/60 transition-all shadow-inner ${isSubmitting ? 'opacity-50' : ''}`}
                                disabled={isSubmitting}
                            />
                        </div>
                        {error && (
                            <div className="p-2.5 mt-2 rounded-xl bg-red-500/10 border-0 flex items-center gap-2 animate-in slide-in-from-top-1">
                                <span className="material-symbols-outlined text-red-400 text-sm">error</span>
                                <p className="text-[11px] font-medium text-red-400">{error}</p>
                            </div>
                        )}
                    </div>

                    {videoId && (
                        <div className="space-y-2 animate-in fade-in duration-300">
                            <label className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider pl-0.5">Live Preview</label>
                            <div className="aspect-video w-full rounded-xl overflow-hidden border-0 bg-black shadow-2xl relative">
                                <iframe
                                    width="100%"
                                    height="100%"
                                    src={`https://www.youtube.com/embed/${videoId}`}
                                    title="YouTube video player"
                                    frameBorder="0"
                                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                                    allowFullScreen
                                />
                            </div>
                        </div>
                    )}
                </div>

                <div className="px-6 py-4 bg-card border-0 flex items-center justify-end gap-2.5">
                    <button 
                        onClick={onClose} 
                        disabled={isSubmitting} 
                        className="px-4 py-2 text-xs font-medium text-text-secondary hover:text-text-primary bg-elevated hover:bg-elevated-hover rounded-lg transition-colors disabled:opacity-30 border-0 shadow-none cursor-pointer"
                    >
                        Cancel
                    </button>
                    <button
                        disabled={!videoId || isSubmitting}
                        onClick={async () => {
                            if (!videoId || isSubmitting) return;
                            setIsSubmitting(true);
                            setError('');
                            setSuccessMessage('');
                            try {
                                await onAdd(url, (status) => setStatusLine(status));
                                setSuccessMessage('Completed');
                                setTimeout(onClose, 400);
                            } catch (err: any) {
                                if (err.message && err.message.includes('Failed to fetch')) {
                                    setError(`Specialist server unreachable at ${serverConfig.getMemxFactoryUrl()}`);
                                } else {
                                    setError(err.message || 'Ingestion Failed');
                                }
                                setIsSubmitting(false);
                            }
                        }}
                        className="px-4 py-2 bg-primary hover:bg-primary/90 active:bg-primary/80 text-on-primary text-xs font-semibold rounded-lg transition-all border-0 shadow-md disabled:opacity-40 cursor-pointer"
                    >
                        {isSubmitting ? 'Processing...' : 'Add Video'}
                    </button>
                </div>
            </div>
        </div>
    );

    if (typeof document !== 'undefined') {
        return createPortal(modalContent, document.body);
    }
    return modalContent;
});

YouTubeModal.displayName = 'YouTubeModal';
