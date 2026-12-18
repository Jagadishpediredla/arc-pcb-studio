import React, { useState, useCallback } from 'react';
import { resolveLocalSrc } from './resolveLocalSrc';
import { arcToast } from '../../../utils/toast';
import { emitArcEvent } from '../../../services/events/arcEvents';
import { MarkdownImageLightbox } from '../../Editor/markdown/MarkdownImageLightbox';

export interface MarkdownImageProps {
    src?: string;
    alt?: string;
    className?: string;
}

export const MarkdownImage: React.FC<MarkdownImageProps> = ({ src = '', alt = '', className = '' }) => {
    const [isError, setIsError] = useState(false);
    const [isDownloading, setIsDownloading] = useState(false);
    const [isVaulting, setIsVaulting] = useState(false);
    const [showLightbox, setShowLightbox] = useState(false);

    const isWeb = Boolean(src && (src.startsWith('http://') || src.startsWith('https://')));
    const resolvedSrc = resolveLocalSrc(src);

    // Download to Downloads folder
    const handleDownload = useCallback(async (e: React.MouseEvent) => {
        e.stopPropagation();
        if (isDownloading || !src) return;
        setIsDownloading(true);

        try {
            // Determine filename
            let fileName = 'downloaded_image.png';
            try {
                const urlObj = new URL(src);
                const seg = urlObj.pathname.split('/').filter(Boolean).pop();
                if (seg) fileName = decodeURIComponent(seg);
            } catch {
                fileName = `image_${Date.now()}.png`;
            }
            if (!fileName.includes('.')) fileName += '.png';

            // Fetch image data
            const response = await fetch(src);
            if (!response.ok) throw new Error(`HTTP error ${response.status}`);
            const blob = await response.blob();
            const arrayBuf = await blob.arrayBuffer();
            const uint8 = new Uint8Array(arrayBuf);

            // Attempt native Tauri Downloads folder save
            let savedNatively = false;
            try {
                const { downloadDir, join } = await import('@tauri-apps/api/path');
                const { invoke } = await import('@tauri-apps/api/core');
                const dDir = await downloadDir();
                const destPath = await join(dDir, fileName);
                await invoke('write_file_binary', { path: destPath, data: Array.from(uint8) });
                savedNatively = true;
                arcToast.success(`Downloaded to Downloads/${fileName}`);
            } catch {
                savedNatively = false;
            }

            // Fallback to browser blob download anchor
            if (!savedNatively) {
                const blobUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = blobUrl;
                a.download = fileName;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(blobUrl);
                arcToast.success(`Downloaded ${fileName}`);
            }
        } catch (err: any) {
            console.error('[MarkdownImage] Download error:', err);
            arcToast.error(`Download failed: ${err.message || String(err)}`);
        } finally {
            setIsDownloading(false);
        }
    }, [src, isDownloading]);

    // Add directly to Data Vault
    const handleAddToVault = useCallback(async (e: React.MouseEvent) => {
        e.stopPropagation();
        if (isVaulting || !src) return;
        setIsVaulting(true);

        try {
            // Determine name & extension
            let fileName = 'image.png';
            try {
                const urlObj = new URL(src);
                const seg = urlObj.pathname.split('/').filter(Boolean).pop();
                if (seg) fileName = decodeURIComponent(seg);
            } catch {
                fileName = `image_${Date.now()}.png`;
            }
            const ext = fileName.includes('.') ? fileName.split('.').pop() || 'png' : 'png';
            const baseName = fileName.includes('.') ? fileName.substring(0, fileName.lastIndexOf('.')) : fileName;
            const sanitizedId = `${baseName.replace(/[^a-z0-9]/gi, '_')}_${Date.now().toString(36)}`;

            // Fetch image bytes
            const response = await fetch(src);
            if (!response.ok) throw new Error(`HTTP error ${response.status}`);
            const blob = await response.blob();
            const arrayBuf = await blob.arrayBuffer();
            const uint8 = new Uint8Array(arrayBuf);

            const { datasheetHunter } = await import('../../../services/DatasheetHunterService');
            arcToast.info(`Adding "${fileName}" to Data Vault...`);

            await datasheetHunter.saveFile(sanitizedId, uint8, ext);
            await datasheetHunter.addDatasheet({
                id: sanitizedId,
                name: fileName,
                manufacturer: 'Web Resource',
                category: 'Image',
                description: `Saved from chat: ${fileName}`,
                savedAt: Date.now(),
                extension: ext,
            });

            arcToast.success(`Added "${fileName}" to Data Vault!`);
            await datasheetHunter.loadDatasheets(true);
            emitArcEvent('arc-datasheets-updated');
        } catch (err: any) {
            console.error('[MarkdownImage] Add to Vault error:', err);
            arcToast.error(`Failed to add to Data Vault: ${err.message || String(err)}`);
        } finally {
            setIsVaulting(false);
        }
    }, [src, isVaulting]);

    const handleTagInChat = useCallback((e: React.MouseEvent) => {
        e.stopPropagation();
        emitArcEvent('arc-chat-insert-tag', {
            id: `image-${Date.now().toString(36)}`,
            label: alt || 'Image',
            type: 'image',
        });
        arcToast.success('Tagged in chat input');
    }, [alt]);

    if (!src || (isError && src.startsWith('data:'))) {
        return null;
    }

    if (isError) {
        return (
            <div className="my-3 flex items-center gap-3 px-4 py-3 rounded-xl bg-card border-0 shadow-lg text-text-secondary select-none">
                <span className="material-symbols-outlined text-[20px] text-red-400/80">broken_image</span>
                <div className="flex flex-col min-w-0">
                    <span className="text-[12px] font-semibold text-white/80">Image Unavailable</span>
                    <span className="text-[10px] text-slate-500 truncate max-w-sm font-mono">{src}</span>
                </div>
            </div>
        );
    }

    return (
        <>
            <div className={`my-4 group/img relative overflow-hidden rounded-xl bg-card border-0 shadow-[0_8px_24px_rgba(0,0,0,0.45)] ${className}`}>
                {/* Floating Top Action Bar: strictly Tag in Chat and Full Screen on normal hover */}
                <div className="absolute top-2.5 right-2.5 z-20 flex items-center gap-1 opacity-0 group-hover/img:opacity-100 transition-all duration-200">
                    <button
                        type="button"
                        onClick={handleTagInChat}
                        title="Tag in Chat"
                        className="w-7 h-7 rounded-lg bg-card hover:bg-elevated-hover text-text-secondary hover:text-text-primary flex items-center justify-center shadow-lg border-0 cursor-pointer transition-all"
                    >
                        <span className="material-symbols-outlined text-[15px]">add_comment</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowLightbox(true)}
                        title="Full Screen"
                        className="w-7 h-7 rounded-lg bg-card hover:bg-elevated-hover text-text-secondary hover:text-text-primary flex items-center justify-center shadow-lg border-0 cursor-pointer transition-all"
                    >
                        <span className="material-symbols-outlined text-[15px]">open_in_full</span>
                    </button>
                </div>

                {/* Main Image */}
                <div 
                    onClick={() => setShowLightbox(true)} 
                    className="cursor-zoom-in relative overflow-hidden flex items-center justify-center p-1 bg-panel"
                >
                    <img
                        src={resolvedSrc}
                        alt={alt || 'Image'}
                        loading="lazy"
                        onError={() => setIsError(true)}
                        className="w-full h-auto object-contain max-h-[440px] rounded-lg transition-transform duration-300 group-hover/img:scale-[1.01]"
                    />
                </div>

                {/* Alt / Caption Bar */}
                {alt && (
                    <div className="px-3.5 py-1.5 bg-card border-0 flex items-center justify-between text-[11px] text-text-secondary">
                        <span className="truncate font-medium">{alt}</span>
                    </div>
                )}
            </div>

            {/* Lightbox Overlay */}
            {showLightbox && (
                <MarkdownImageLightbox
                    src={resolvedSrc}
                    alt={alt || 'Image preview'}
                    onClose={() => setShowLightbox(false)}
                />
            )}
        </>
    );
};
