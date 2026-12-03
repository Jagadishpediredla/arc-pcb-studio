import { useState, useCallback, useMemo, useEffect } from 'react';
import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { arcToast } from '../../../utils/toast';
import { emitArcEvent, onArcEvent } from '../../../services/events/arcEvents';
import { datasheetHunter, type DatasheetItem } from '../../../services/DatasheetHunterService';
import { YouTubeIcon } from './VaultIcons';

let sessionCachedDatasheets: DatasheetItem[] = [];
let hasLoadedDatasheetsOnce = false;

export function useVaultDatasheets(searchQuery: string, onClose: () => void) {
    const [datasheets, setDatasheets] = useState<DatasheetItem[]>(() => {
        if (sessionCachedDatasheets.length > 0) return sessionCachedDatasheets;
        return datasheetHunter.getCachedDatasheets();
    });
    const [isLoadingDatasheets, setIsLoadingDatasheets] = useState(false);
    const [datasheetToDelete, setDatasheetToDelete] = useState<DatasheetItem | null>(null);
    const [isDeletingDatasheet, setIsDeletingDatasheet] = useState(false);

    const loadDatasheets = useCallback(async (force = false) => {
        if (!hasLoadedDatasheetsOnce && sessionCachedDatasheets.length === 0) {
            setIsLoadingDatasheets(true);
        }
        try {
            const items = await datasheetHunter.loadDatasheets(force);
            sessionCachedDatasheets = items || [];
            hasLoadedDatasheetsOnce = true;
            setDatasheets(sessionCachedDatasheets);
        } catch (err) {
            console.error('[MemoryVault] Failed to load datasheets:', err);
        } finally {
            setIsLoadingDatasheets(false);
        }
    }, []);

    useEffect(() => {
        const handleUpdate = () => {
            loadDatasheets(true);
        };
        window.addEventListener('arc:datasheet-downloaded', handleUpdate);
        window.addEventListener('arc-vault-item-added', handleUpdate);
        const offDatasheets = onArcEvent('arc-datasheets-updated', handleUpdate);
        return () => {
            window.removeEventListener('arc:datasheet-downloaded', handleUpdate);
            window.removeEventListener('arc-vault-item-added', handleUpdate);
            offDatasheets();
        };
    }, [loadDatasheets]);

    const getDatasheetCategory = (ds: DatasheetItem): string => {
        const id = (ds.id || '').toLowerCase();
        const name = (ds.name || '').toLowerCase();
        const manufacturer = (ds.manufacturer || '').toLowerCase();
        const category = (ds.category || '').toLowerCase();
        const desc = (ds.description || '').toLowerCase();
        const ext = (ds.extension || (ds.id.startsWith('img_') ? 'png' : 'pdf')).toLowerCase();

        if (
            manufacturer === 'youtube' ||
            category.includes('youtube') ||
            category.includes('yt') ||
            id.startsWith('yt_') ||
            name.startsWith('yt_') ||
            desc.includes('youtube')
        ) {
            return 'youtube';
        }

        if (
            ['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'bmp', 'ico', 'tiff'].includes(ext) ||
            id.startsWith('img_') ||
            category.includes('image')
        ) {
            return 'image';
        }

        if (ext === 'pdf' || category.includes('pdf') || category.includes('datasheet')) {
            return 'pdf';
        }

        if (['xls', 'xlsx', 'csv', 'tsv', 'ods'].includes(ext) || category.includes('excel') || category.includes('sheet') || category.includes('table')) {
            return 'spreadsheet';
        }

        if (['doc', 'docx', 'txt', 'rtf', 'odt', 'pages'].includes(ext) || category.includes('word') || category.includes('text')) {
            return 'doc';
        }

        if (['md', 'markdown', 'mdown', 'mkd'].includes(ext) || category.includes('markdown')) {
            return 'markdown';
        }

        if (['ino', 'c', 'cpp', 'h', 'hpp', 'py', 'js', 'ts', 'tsx', 'jsx', 'json', 'yaml', 'yml', 'xml', 'rs'].includes(ext) || category.includes('project') || category.includes('code')) {
            return 'code';
        }

        return 'other';
    };

    const datasheetCategoryGroups = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        const filterDs = (d: DatasheetItem) => {
            if (!q) return true;
            return (
                d.name.toLowerCase().includes(q) ||
                (d.description && d.description.toLowerCase().includes(q)) ||
                (d.manufacturer && d.manufacturer.toLowerCase().includes(q)) ||
                (d.category && d.category.toLowerCase().includes(q)) ||
                d.id.toLowerCase().includes(q)
            );
        };

        const groups: {
            key: string;
            label: string;
            iconComponent?: React.ReactNode;
            iconName?: string;
            color: string;
            items: DatasheetItem[];
        }[] = [];

        const ytItems = datasheets.filter(d => getDatasheetCategory(d) === 'youtube' && filterDs(d));
        if (ytItems.length > 0) {
            groups.push({
                key: 'youtube',
                label: 'YouTube Transcripts',
                iconComponent: <YouTubeIcon size={16} />,
                color: 'text-rose-400',
                items: ytItems,
            });
        }

        const pdfItems = datasheets.filter(d => getDatasheetCategory(d) === 'pdf' && filterDs(d));
        if (pdfItems.length > 0) {
            groups.push({
                key: 'pdf',
                label: 'PDF Datasheets',
                iconName: 'picture_as_pdf',
                color: 'text-amber-400',
                items: pdfItems,
            });
        }

        const imgItems = datasheets.filter(d => getDatasheetCategory(d) === 'image' && filterDs(d));
        if (imgItems.length > 0) {
            groups.push({
                key: 'image',
                label: 'Images & Schematics',
                iconName: 'image',
                color: 'text-emerald-400',
                items: imgItems,
            });
        }

        const sheetItems = datasheets.filter(d => getDatasheetCategory(d) === 'spreadsheet' && filterDs(d));
        if (sheetItems.length > 0) {
            groups.push({
                key: 'spreadsheet',
                label: 'Spreadsheets & Data',
                iconName: 'table_chart',
                color: 'text-green-400',
                items: sheetItems,
            });
        }

        const docItems = datasheets.filter(d => getDatasheetCategory(d) === 'doc' && filterDs(d));
        if (docItems.length > 0) {
            groups.push({
                key: 'doc',
                label: 'Word & Text Documents',
                iconName: 'description',
                color: 'text-blue-400',
                items: docItems,
            });
        }

        const mdItems = datasheets.filter(d => getDatasheetCategory(d) === 'markdown' && filterDs(d));
        if (mdItems.length > 0) {
            groups.push({
                key: 'markdown',
                label: 'Markdown Documents',
                iconName: 'article',
                color: 'text-sky-400',
                items: mdItems,
            });
        }

        const codeItems = datasheets.filter(d => getDatasheetCategory(d) === 'code' && filterDs(d));
        if (codeItems.length > 0) {
            groups.push({
                key: 'code',
                label: 'Hardware & Code Assets',
                iconName: 'developer_board',
                color: 'text-cyan-400',
                items: codeItems,
            });
        }

        const otherItems = datasheets.filter(d => getDatasheetCategory(d) === 'other' && filterDs(d));
        if (otherItems.length > 0) {
            groups.push({
                key: 'other',
                label: 'Other Technical Assets',
                iconName: 'folder',
                color: 'text-slate-400',
                items: otherItems,
            });
        }

        return groups;
    }, [datasheets, searchQuery]);

    const handleUploadToDataVault = async () => {
        try {
            const { open } = await import('@tauri-apps/plugin-dialog');
            const selected = await open({
                multiple: false,
                directory: false,
                title: 'Select Document to Add to Data Vault'
            });
            if (!selected || typeof selected !== 'string') return;

            const filePath = selected;
            const fileName = filePath.replace(/\\/g, '/').split('/').pop() || 'document';
            const ext = fileName.includes('.') ? fileName.split('.').pop() || 'dat' : 'dat';
            const baseName = fileName.includes('.') ? fileName.substring(0, fileName.lastIndexOf('.')) : fileName;
            const sanitizedId = `${baseName.replace(/[^a-z0-9]/gi, '_')}_${Date.now().toString(36)}`;

            arcToast.info(`Importing "${fileName}" into Data Vault...`);
            const rawBytes = await invoke<number[]>('read_file_binary', { path: filePath });
            await datasheetHunter.saveFile(sanitizedId, new Uint8Array(rawBytes), ext);
            await datasheetHunter.addDatasheet({
                id: sanitizedId,
                name: fileName,
                manufacturer: 'Local Import',
                category: 'Imported Document',
                description: `Imported from: ${filePath}`,
                savedAt: Date.now(),
                extension: ext
            });

            arcToast.success(`Added "${fileName}" to Data Vault!`);
            await loadDatasheets();
            emitArcEvent('arc-datasheets-updated');
        } catch (err: any) {
            console.error('[MemoryVault] Upload to Data Vault failed:', err);
            arcToast.error(`Failed to add file: ${err.message || String(err)}`);
        }
    };

    const handleOpenDatasheetInEditor = async (ds: DatasheetItem) => {
        try {
            const ext = ds.extension || (ds.id.startsWith('img_') ? 'png' : 'pdf');
            const filePath = await datasheetHunter.getFilePath(ds.id, ext);
            if (filePath) {
                window.dispatchEvent(new CustomEvent('app-open-file', { detail: filePath }));
                window.dispatchEvent(new CustomEvent('app-action-open_file', { detail: { path: filePath } }));
                onClose();
            }
        } catch (err: any) {
            console.error('[MemoryVault] Failed to open datasheet:', err);
            arcToast.error(`Cannot open file: ${err.message || String(err)}`);
        }
    };

    const handleMentionDatasheet = (e: React.MouseEvent, ds: DatasheetItem) => {
        e.stopPropagation();
        const ext = ds.extension || (ds.id.startsWith('img_') ? 'png' : 'pdf');
        const displayName = `${ds.name}.${ext}`;
        window.dispatchEvent(
            new CustomEvent('mention-to-ai', {
                detail: {
                    type: ds.id.startsWith('img_') ? 'image' : 'file',
                    label: displayName,
                    content: `[DATA VAULT ASSET: ${displayName}]\nID: ${ds.id}\nCategory: ${ds.category || 'Datasheet'}\nManufacturer: ${ds.manufacturer || 'Datasheet Archive'}\nDescription: ${ds.description || ''}`,
                    source: 'datasheet',
                    path: displayName,
                    metadata: {
                        source: 'datasheet',
                        dsId: ds.id,
                        extension: ext
                    }
                }
            })
        );
        arcToast.success(`Tagged "${displayName}" into AI Chat`);
    };

    return {
        datasheets,
        setDatasheets,
        isLoadingDatasheets,
        datasheetToDelete,
        setDatasheetToDelete,
        isDeletingDatasheet,
        setIsDeletingDatasheet,
        loadDatasheets,
        hasLoadedDatasheetsOnce,
        datasheetCategoryGroups,
        handleUploadToDataVault,
        handleOpenDatasheetInEditor,
        handleMentionDatasheet,
    };
}
