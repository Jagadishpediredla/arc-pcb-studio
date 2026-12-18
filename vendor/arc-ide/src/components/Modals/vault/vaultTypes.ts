import React from 'react';

export interface MemoryVaultModalProps {
    isOpen: boolean;
    onClose: () => void;
}

export interface CapsuleInfo {
    file_name: string;
    file_path: string;
    title: string;
    source_type: string;
    chunk_count: number;
    embedding_dim: number;
    file_size_bytes: number;
    updated_at: number;
}

export interface CategoryGroup {
    key: string;
    label: string;
    iconComponent?: React.ReactNode;
    fileIconFilename?: string;
    iconName?: string;
    color: string;
    items: CapsuleInfo[];
}

export type VaultTab = 'memories' | 'actions' | 'mcp' | 'data-vault';
