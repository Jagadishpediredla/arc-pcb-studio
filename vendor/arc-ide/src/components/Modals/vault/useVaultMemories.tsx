import { useState, useCallback, useMemo } from 'react';
import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useFileZustandStore } from '../../../store/FileStore';
import { arcToast } from '../../../utils/toast';
import { datasheetHunter } from '../../../services/DatasheetHunterService';
import { CapsuleInfo, CategoryGroup } from './vaultTypes';
import { VaultIcon, YouTubeIcon } from './VaultIcons';

export function useVaultMemories(searchQuery: string, onClose: () => void) {
    const [capsules, setCapsules] = useState<CapsuleInfo[]>([]);
    const [isLoadingCapsules, setIsLoadingCapsules] = useState(false);
    const [sourceMode, setSourceMode] = useState<'file' | 'youtube'>('file');
    const [selectedFilePath, setSelectedFilePath] = useState('');
    const [youtubeUrlInput, setYoutubeUrlInput] = useState('');
    const [isConverting, setIsConverting] = useState(false);
    const [statusMessage, setStatusMessage] = useState('');
    const [capsuleToDelete, setCapsuleToDelete] = useState<CapsuleInfo | null>(null);
    const [isDeletingCapsule, setIsDeletingCapsule] = useState(false);

    const loadCapsules = useCallback(async () => {
        setIsLoadingCapsules(true);
        try {
            const list = await invoke<CapsuleInfo[]>('memx_list_capsules');
            setCapsules(list || []);
        } catch {
        } finally {
            setIsLoadingCapsules(false);
        }
    }, []);

    const handleSelectFile = async () => {
        try {
            const { open } = await import('@tauri-apps/plugin-dialog');
            const selected = await open({
                multiple: false,
                directory: false,
                filters: [
                    {
                        name: 'Knowledge Documents',
                        extensions: ['pdf', 'doc', 'docx', 'md', 'markdown', 'txt'],
                    },
                ],
            });
            if (selected && typeof selected === 'string') {
                setSelectedFilePath(selected);
                setSourceMode('file');
            }
        } catch (err) {
            console.warn('[MemoryVault] File dialog error:', err);
        }
    };

    const handleStartConversion = async () => {
        const target = sourceMode === 'file' ? selectedFilePath.trim() : youtubeUrlInput.trim();
        if (!target) {
            arcToast.error(sourceMode === 'file' ? 'Select a file' : 'Enter a YouTube URL');
            return;
        }

        setIsConverting(true);
        setStatusMessage('Extracting & structuring...');

        try {
            const res = await invoke<any>('memx_ingest_source', {
                source: target,
                outputPath: undefined,
            });

            setStatusMessage(`Created ${res.total_chunks} chunks.`);

            if (res.markdown_path) {
                try {
                    const rawName = res.title || 'Document';
                    const fileBase = res.markdown_path.replace(/\\/g, '/').split('/').pop()?.replace(/\.md$/i, '') || rawName;
                    const mdContent = await invoke<string>('read_file', { path: res.markdown_path }).catch(() => '');
                    if (mdContent) {
                        const encoder = new TextEncoder();
                        await datasheetHunter.saveFile(fileBase, encoder.encode(mdContent), 'md');
                        await datasheetHunter.addDatasheet({
                            id: fileBase,
                            name: res.title,
                            manufacturer: res.detected_type === 'youtube' ? 'YouTube' : 'Knowledge Vault',
                            category: res.detected_type === 'youtube' ? 'YouTube Transcript' : 'Markdown Document',
                            description: `Ingested intermediate transcript and context for ${res.title}`,
                            savedAt: Date.now(),
                            extension: 'md'
                        });
                        window.dispatchEvent(new CustomEvent('arc-datasheets-updated'));
                    }
                } catch (dvErr) {
                    console.warn('[MemoryVault] Auto-add to DataVault error:', dvErr);
                }
            }

            try {
                await invoke('memx_vectorize_capsule', {
                    capsulePath: res.capsule_path,
                    model: 'perplexity/pplx-embed-v1-0.6b',
                });
            } catch {
            }

            arcToast.success(`Converted "${res.title}" to MEMX Capsule`);
            setSelectedFilePath('');
            setYoutubeUrlInput('');
            await loadCapsules();
        } catch (err: any) {
            console.error('[MemoryVault] Conversion failed:', err);
            arcToast.error(err?.toString() || 'Conversion failed');
        } finally {
            setIsConverting(false);
            setStatusMessage('');
        }
    };

    const getCategory = (cap: CapsuleInfo): 'youtube' | 'pdf' | 'docx' | 'markdown' | 'other' => {
        const s = (cap.source_type || '').toLowerCase();
        const f = (cap.file_name || '').toLowerCase();
        if (s.includes('youtube') || s.includes('yt') || f.includes('youtube') || f.includes('yt_')) return 'youtube';
        if (s.includes('pdf') || f.endsWith('.pdf.memx') || f.endsWith('.pdf')) return 'pdf';
        if (s.includes('doc') || f.includes('.doc')) return 'docx';
        if (s.includes('md') || s.includes('markdown') || f.endsWith('.md.memx') || f.endsWith('.md')) return 'markdown';
        return 'other';
    };

    const handleOpenInEditor = async (cap: CapsuleInfo) => {
        if (!cap || !cap.file_path) return;
        const cat = getCategory(cap);
        let targetPath = '';

        if (cat === 'youtube') {
            const mdPath = cap.file_path.replace(/\.memx$/i, '.md');
            const exists = await invoke<boolean>('file_exists', { path: mdPath }).catch(() => false);
            if (exists) {
                targetPath = mdPath;
            } else {
                const clean = cap.file_path.replace(/\\/g, '/');
                const dir = clean.substring(0, clean.lastIndexOf('/'));
                const base = clean.substring(clean.lastIndexOf('/') + 1).replace(/\.memx$/i, '.md');
                const altName = base.startsWith('yt_') ? base.replace(/^yt_/, '') : `yt_${base}`;
                const altPath = `${dir}/${altName}`;
                const altExists = await invoke<boolean>('file_exists', { path: altPath }).catch(() => false);
                targetPath = altExists ? altPath : cap.file_path;
            }
        } else {
            try {
                const payload = await invoke<any>('memx_load_capsule', { source: cap.file_path });
                const origPath = payload?.metadata?.source_path || payload?.source_path;
                if (origPath && typeof origPath === 'string') {
                    const normalizedOrig = origPath.replace(/\\/g, '/');
                    const exists = await invoke<boolean>('file_exists', { path: normalizedOrig }).catch(() => false);
                    if (exists) {
                        targetPath = normalizedOrig;
                    }
                }
            } catch {
            }

            if (!targetPath) {
                const mdPath = cap.file_path.replace(/\.memx$/i, '.md');
                const mdExists = await invoke<boolean>('file_exists', { path: mdPath }).catch(() => false);
                targetPath = mdExists ? mdPath : cap.file_path;
            }
        }

        const store = useFileZustandStore.getState();
        const cleanPath = targetPath.replace(/\\/g, '/');
        store.setActiveFile(cleanPath);
        void store.loadContent(cleanPath, { forceReload: true });
        window.dispatchEvent(new CustomEvent('app-open-file', { detail: cleanPath }));
        window.dispatchEvent(new CustomEvent('app-action-open_file', { detail: { path: cleanPath } }));
        window.dispatchEvent(new CustomEvent('arc-auto-open-command-panel'));
        window.dispatchEvent(new CustomEvent('file-open', { detail: { path: cleanPath } }));
        arcToast.info(`Opened ${cleanPath.split('/').pop()} in Editor`);
        onClose();
    };

    const handleMentionInChat = (cap: CapsuleInfo, metaLabel: string) => {
        const cat = getCategory(cap);
        let ext = '.txt';
        if (cat === 'youtube') ext = '.yt';
        else if (cat === 'pdf') ext = '.pdf';
        else if (cat === 'docx') ext = '.docx';
        else if (cat === 'markdown') ext = '.md';

        const cleanTitle = cap.title || cap.file_name;
        const virtualFilename = cleanTitle.toLowerCase().endsWith(ext) ? cleanTitle : `${cleanTitle}${ext}`;

        window.dispatchEvent(
            new CustomEvent('mention-to-ai', {
                detail: {
                    type: cat === 'youtube' ? 'youtube' : 'file',
                    label: cleanTitle,
                    content: `[Knowledge Capsule: ${cap.title}]\nPath: ${cap.file_path}\nType: ${metaLabel}\nCategory: ${cat}`,
                    source: cat === 'youtube' ? 'youtube' : 'capsule',
                    path: virtualFilename,
                    metadata: {
                        path: virtualFilename,
                        filePath: cap.file_path,
                        capsulePath: cap.file_path,
                        sourceType: cat,
                        category: cat,
                        chunks: cap.chunk_count,
                    },
                },
            })
        );
        arcToast.success(`Tagged "${cleanTitle}" into AI Chat`);
    };

    const categoryGroups = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        const filterCap = (c: CapsuleInfo) => {
            if (!q) return true;
            return c.title.toLowerCase().includes(q) || c.file_name.toLowerCase().includes(q);
        };

        const groups: CategoryGroup[] = [];

        const ytItems = capsules.filter((c) => getCategory(c) === 'youtube' && filterCap(c));
        if (ytItems.length > 0) {
            groups.push({
                key: 'youtube',
                label: 'YouTube Transcripts',
                iconComponent: <YouTubeIcon size={16} />,
                color: 'text-rose-400',
                items: ytItems,
            });
        }

        const pdfItems = capsules.filter((c) => getCategory(c) === 'pdf' && filterCap(c));
        if (pdfItems.length > 0) {
            groups.push({
                key: 'pdf',
                label: 'PDF Datasheets',
                fileIconFilename: 'file.pdf',
                iconName: 'picture_as_pdf',
                color: 'text-amber-400',
                items: pdfItems,
            });
        }

        const docxItems = capsules.filter((c) => getCategory(c) === 'docx' && filterCap(c));
        if (docxItems.length > 0) {
            groups.push({
                key: 'docx',
                label: 'Word Documents',
                fileIconFilename: 'doc.docx',
                iconName: 'description',
                color: 'text-blue-400',
                items: docxItems,
            });
        }

        const mdItems = capsules.filter((c) => getCategory(c) === 'markdown' && filterCap(c));
        if (mdItems.length > 0) {
            groups.push({
                key: 'markdown',
                label: 'Markdown Documentation',
                fileIconFilename: 'doc.md',
                iconName: 'article',
                color: 'text-sky-400',
                items: mdItems,
            });
        }

        const otherItems = capsules.filter((c) => getCategory(c) === 'other' && filterCap(c));
        if (otherItems.length > 0) {
            groups.push({
                key: 'other',
                label: 'Other Knowledge Capsules',
                iconComponent: <VaultIcon size={16} className="text-purple-400" />,
                color: 'text-purple-400',
                items: otherItems,
            });
        }

        return groups;
    }, [capsules, searchQuery]);

    return {
        capsules,
        setCapsules,
        isLoadingCapsules,
        sourceMode,
        setSourceMode,
        selectedFilePath,
        youtubeUrlInput,
        setYoutubeUrlInput,
        isConverting,
        statusMessage,
        capsuleToDelete,
        setCapsuleToDelete,
        isDeletingCapsule,
        setIsDeletingCapsule,
        loadCapsules,
        handleSelectFile,
        handleStartConversion,
        handleOpenInEditor,
        handleMentionInChat,
        categoryGroups,
    };
}
