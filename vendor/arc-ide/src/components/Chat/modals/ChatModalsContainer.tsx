import React, { useState, useEffect } from 'react';
import { YouTubeModal } from './YouTubeModal';
import { MemoryVaultModal } from '../../Modals/MemoryVaultModal';
import { ConfirmationModal } from '../../Modals/ConfirmationModal';
import { ConfirmDialogState } from '../hooks/useChatModals';
import { MarkdownImageLightbox } from '../../Editor/markdown/MarkdownImageLightbox';
import { resolveLocalSrc } from '../InputToken';

export interface ChatModalsContainerProps {
    showYouTubeModal: boolean;
    setShowYouTubeModal: (show: boolean) => void;
    youtubeModalUrl: string;
    setYoutubeModalUrl: (url: string) => void;
    onAddYouTubeContext: (url: string, onProgress?: (status: string) => void) => Promise<boolean>;
    showMemoryVaultModal: boolean;
    setShowMemoryVaultModal: (show: boolean) => void;
    confirmDialog: ConfirmDialogState;
    dismissConfirm: () => void;
}

export const ChatModalsContainer: React.FC<ChatModalsContainerProps> = ({
    showYouTubeModal,
    setShowYouTubeModal,
    youtubeModalUrl,
    setYoutubeModalUrl,
    onAddYouTubeContext,
    showMemoryVaultModal,
    setShowMemoryVaultModal,
    confirmDialog,
    dismissConfirm,
}) => {
    const [previewImage, setPreviewImage] = useState<{ src: string; label: string } | null>(null);

    useEffect(() => {
        const handleOpen = (e: any) => {
            const raw = e.detail?.src || e.detail?.content || e.detail?.path;
            if (raw) {
                const src = resolveLocalSrc(raw);
                const label = e.detail?.label || e.detail?.name || 'Image Preview';
                setPreviewImage({ src, label });
            }
        };
        window.addEventListener('app-open-image-preview', handleOpen as EventListener);
        return () => window.removeEventListener('app-open-image-preview', handleOpen as EventListener);
    }, []);

    return (
        <>
            <ConfirmationModal
                isOpen={confirmDialog.open}
                title={confirmDialog.title}
                message={confirmDialog.message}
                note={confirmDialog.note}
                variant={confirmDialog.variant}
                onClose={dismissConfirm}
                onConfirm={() => {
                    confirmDialog.onConfirm();
                    dismissConfirm();
                }}
            />

            <YouTubeModal
                isOpen={showYouTubeModal}
                initialUrl={youtubeModalUrl}
                onClose={() => {
                    setShowYouTubeModal(false);
                    setYoutubeModalUrl('');
                }}
                onAdd={async (url, onProgress) => {
                    await onAddYouTubeContext(url, onProgress);
                }}
            />

            <MemoryVaultModal
                isOpen={showMemoryVaultModal}
                onClose={() => setShowMemoryVaultModal(false)}
            />

            {previewImage && (
                <MarkdownImageLightbox
                    src={previewImage.src}
                    alt={previewImage.label}
                    onClose={() => setPreviewImage(null)}
                />
            )}
        </>
    );
};
