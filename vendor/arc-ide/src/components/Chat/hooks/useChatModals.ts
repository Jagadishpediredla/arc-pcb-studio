import { useState, useEffect } from 'react';

export interface UseChatModalsOptions {
    isActive?: boolean;
}

export interface ConfirmDialogState {
    open: boolean;
    title: string;
    message: string;
    note?: string;
    onConfirm: () => void;
    variant?: 'danger' | 'warning' | 'primary';
}

export interface UseChatModalsReturn {
    showYouTubeModal: boolean;
    setShowYouTubeModal: React.Dispatch<React.SetStateAction<boolean>>;
    youtubeModalUrl: string;
    setYoutubeModalUrl: React.Dispatch<React.SetStateAction<string>>;
    showMemoryVaultModal: boolean;
    setShowMemoryVaultModal: React.Dispatch<React.SetStateAction<boolean>>;
    hasNewVaultItem: boolean;
    setHasNewVaultItem: React.Dispatch<React.SetStateAction<boolean>>;
    confirmDialog: ConfirmDialogState;
    showConfirm: (
        title: string,
        message: string,
        onConfirm: () => void,
        variant?: 'danger' | 'warning' | 'primary',
        note?: string
    ) => void;
    dismissConfirm: () => void;
}

export function useChatModals({ isActive }: UseChatModalsOptions = {}): UseChatModalsReturn {
    const [showYouTubeModal, setShowYouTubeModal] = useState(false);
    const [youtubeModalUrl, setYoutubeModalUrl] = useState('');
    const [showMemoryVaultModal, setShowMemoryVaultModal] = useState(false);
    const [hasNewVaultItem, setHasNewVaultItem] = useState(() => {
        try {
            return localStorage.getItem('arc_new_vault_item') === 'true';
        } catch {
            return false;
        }
    });

    useEffect(() => {
        const handleOpenMemoryVault = () => {
            setShowMemoryVaultModal(true);
            setHasNewVaultItem(false);
            try { localStorage.removeItem('arc_new_vault_item'); } catch {}
        };
        const handleNewItem = () => {
            setHasNewVaultItem(true);
            try { localStorage.setItem('arc_new_vault_item', 'true'); } catch {}
        };

        window.addEventListener('app-open-memory-vault', handleOpenMemoryVault);
        window.addEventListener('arc-vault-item-added', handleNewItem);
        window.addEventListener('arc:datasheet-downloaded', handleNewItem);
        window.addEventListener('arc-datasheets-updated', handleNewItem);

        return () => {
            window.removeEventListener('app-open-memory-vault', handleOpenMemoryVault);
            window.removeEventListener('arc-vault-item-added', handleNewItem);
            window.removeEventListener('arc:datasheet-downloaded', handleNewItem);
            window.removeEventListener('arc-datasheets-updated', handleNewItem);
        };
    }, []);

    useEffect(() => {
        const handleOpenYouTubeModal = (e: any) => {
            if (!isActive) return;
            if (e.detail?.url) setYoutubeModalUrl(e.detail.url);
            setShowYouTubeModal(true);
        };

        window.addEventListener('app-open-youtube-modal' as any, handleOpenYouTubeModal);
        return () => window.removeEventListener('app-open-youtube-modal' as any, handleOpenYouTubeModal);
    }, [isActive]);

    const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState>({
        open: false,
        title: '',
        message: '',
        onConfirm: () => {},
    });

    const showConfirm = (
        title: string,
        message: string,
        onConfirm: () => void,
        variant: 'danger' | 'warning' | 'primary' = 'danger',
        note?: string
    ) => {
        setConfirmDialog({ open: true, title, message, onConfirm, variant, note });
    };

    const dismissConfirm = () => setConfirmDialog(prev => ({ ...prev, open: false }));

    return {
        showYouTubeModal,
        setShowYouTubeModal,
        youtubeModalUrl,
        setYoutubeModalUrl,
        showMemoryVaultModal,
        setShowMemoryVaultModal,
        hasNewVaultItem,
        setHasNewVaultItem,
        confirmDialog,
        showConfirm,
        dismissConfirm,
    };
}
