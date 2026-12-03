import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { invoke } from '@tauri-apps/api/core';

export interface DownloadCompletionEventDetail {
    fileName: string;
    filePath?: string;
}

export const DownloadCompletionPopup: React.FC = () => {
    const [download, setDownload] = useState<DownloadCompletionEventDetail | null>(null);

    useEffect(() => {
        let dismissTimer: ReturnType<typeof setTimeout> | null = null;

        const handleDownloadCompleted = (e: Event) => {
            const detail = (e as CustomEvent<DownloadCompletionEventDetail>)?.detail;
            if (!detail || !detail.fileName) return;

            setDownload(detail);

            if (dismissTimer) clearTimeout(dismissTimer);
            dismissTimer = setTimeout(() => {
                setDownload(null);
            }, 10000);
        };

        window.addEventListener('arc-download-completed', handleDownloadCompleted);
        return () => {
            window.removeEventListener('arc-download-completed', handleDownloadCompleted);
            if (dismissTimer) clearTimeout(dismissTimer);
        };
    }, []);

    const handleOpenFile = async () => {
        if (!download) return;
        try {
            if (download.filePath) {
                await invoke('reveal_in_explorer', { path: download.filePath });
            } else {
                const { downloadDir } = await import('@tauri-apps/api/path');
                const dDir = await downloadDir();
                await invoke('reveal_in_explorer', { path: dDir });
            }
        } catch (err) {
            console.error('[DownloadCompletionPopup] Failed to reveal file in explorer:', err);
        }
    };

    return (
        <AnimatePresence>
            {download && (
                <motion.div
                    initial={{ opacity: 0, y: 16, scale: 0.94 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 16, scale: 0.94 }}
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    className="fixed bottom-6 right-6 z-[100070] w-80 rounded-2xl bg-card p-3 shadow-[0_16px_40px_rgba(0,0,0,0.65)] border-0 flex items-center justify-between gap-3 select-none"
                    style={{ backgroundColor: '#161B24' }}
                >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <span className="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                            <span className="material-symbols-outlined text-[18px]">download_done</span>
                        </span>
                        <div className="flex flex-col min-w-0">
                            <span className="text-[12.5px] font-semibold text-white truncate max-w-[155px]" title={download.fileName}>
                                {download.fileName}
                            </span>
                            <span className="text-[10.5px] text-[#94A3B8]">Saved to Downloads</span>
                        </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            onClick={() => void handleOpenFile()}
                            className="h-7 px-2.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition-colors border-0"
                        >
                            <span>Open</span>
                            <span className="material-symbols-outlined text-[13px]">folder_open</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setDownload(null)}
                            aria-label="Dismiss"
                            className="w-6 h-6 rounded-md hover:bg-white/10 text-[#94A3B8] hover:text-white flex items-center justify-center cursor-pointer transition-colors border-0"
                        >
                            <span className="material-symbols-outlined text-[14px]">close</span>
                        </button>
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );
};
