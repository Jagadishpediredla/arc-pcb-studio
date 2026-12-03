import React, { useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ContentBlock, detectType, normalizeChatSegments } from '../../../utils/tokenization';
import { arcToast } from '../../../utils/toast';
import { DocumentRagService } from '../../../services/DocumentRagService';
import { useFileZustandStore } from '../../../store/FileStore';
import { detectUrlBrand, truncateToWords } from '../../../utils/brandIcons';

interface UseChatInputAttachmentsProps {
    sessionId?: string;
    projectId?: string;
    appendContextBlock: (block: ContentBlock) => void;
    handleMentionToAI: (event: any) => Promise<void>;
    inputRef: React.RefObject<HTMLTextAreaElement | null>;
    setShowAttachMenu: (val: boolean) => void;
    setSegments?: React.Dispatch<React.SetStateAction<(string | ContentBlock)[]>>;
}

export const useChatInputAttachments = ({
    sessionId,
    projectId,
    appendContextBlock,
    handleMentionToAI,
    inputRef,
    setShowAttachMenu,
    setSegments,
}: UseChatInputAttachmentsProps) => {
    const [isDraggingOver, setIsDraggingOver] = useState(false);

    const resolveArtifactsDir = async (): Promise<string> => {
        const activeSession = sessionId || (window as any).__arcActiveSessionId__ || 'default';
        const projectRoot = projectId || (window as any).__ARC_PROJECT_PATH__ || undefined;
        let uploadDir = '';

        if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
            try {
                uploadDir = await invoke<string>('session_get_upload_dir', {
                    sessionId: activeSession,
                    projectRoot: projectRoot || null,
                });
            } catch {
                try {
                    const sessDir = await invoke<string>('artifact_get_session_dir', {
                        sessionId: activeSession,
                        projectRoot: projectRoot || null,
                    });
                    if (sessDir) {
                        uploadDir = `${sessDir.replace(/\\/g, '/')}/chat_artifacts`;
                        await invoke('create_dir', { path: uploadDir }).catch(() => {});
                    }
                } catch {}
            }
        }

        if (!uploadDir) {
            const resolvedBase = (window as any).__ARC_PROJECT_PATH__ || projectId || '.';
            uploadDir = `${String(resolvedBase).replace(/[\\/]+$/, '')}/.arc/sessions/${activeSession}/artifacts`;
        }

        return uploadDir.replace(/\\/g, '/');
    };

    const persistFileToSessionArtifacts = async (
        file: File,
        preferredName?: string
    ): Promise<string> => {
        const fileName = preferredName || file.name;
        const uploadDir = await resolveArtifactsDir();
        const targetPath = `${uploadDir}/${fileName}`.replace(/\\/g, '/');

        try {
            if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
                const buffer = await file.arrayBuffer();
                const bytes = Array.from(new Uint8Array(buffer));
                await invoke('write_file_binary', { path: targetPath, data: bytes });
            }
        } catch (err) {
            console.warn('[ChatInputArea] Failed to persist file to session artifacts:', err);
        }

        return targetPath;
    };

    const persistPastedMedia = async (
        base64: string,
        mimeType: string,
        preferredName?: string
    ): Promise<{ fileName: string; filePath: string }> => {
        const ext = mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
        const timestamp = Date.now();
        const hash = Math.random().toString(36).slice(2, 10);
        const fileName = preferredName || `media_${timestamp}_${hash}.${ext}`;
        const uploadDir = await resolveArtifactsDir();
        const filePath = `${uploadDir}/${fileName}`.replace(/\\/g, '/');

        try {
            if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
                const binary = atob(base64);
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) {
                    bytes[i] = binary.charCodeAt(i);
                }
                await invoke('write_file_binary', { path: filePath, data: Array.from(bytes) });
            }
        } catch (err) {
            console.warn('[ChatInputArea] Failed to persist binary media to disk:', err);
        }
        return { fileName, filePath };
    };

    const processAndAttachFile = async (file: File) => {
        const nameLower = file.name.toLowerCase();
        const isVideo = file.type.startsWith('video/') || /\.(mp4|mkv|mov|avi|webm)$/i.test(nameLower);
        const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(nameLower);
        const ext = nameLower.split('.').pop() || '';
        const isExcel = ext === 'xlsx' || ext === 'xls' || ext === 'csv' || ext === 'tsv';
        const isDoc = ext === 'pdf' || ext === 'docx' || ext === 'doc';

        const targetPath = await persistFileToSessionArtifacts(file);

        if (isVideo) {
            const newBlock: ContentBlock = {
                type: 'video' as any,
                content: targetPath,
                label: file.name,
                metadata: {
                    path: targetPath,
                    fileName: file.name,
                    mimeType: file.type || 'video/mp4',
                    fileType: 'video',
                    source: 'clip_attachment',
                }
            };
            appendContextBlock(newBlock);
            return;
        }

        if (isImage) {
            const newBlock: ContentBlock = {
                type: 'image' as any,
                content: targetPath,
                label: file.name,
                metadata: {
                    path: targetPath,
                    fileName: file.name,
                    mimeType: file.type || 'image/png',
                    fileType: 'image',
                    source: 'clip_attachment',
                }
            };
            appendContextBlock(newBlock);
            return;
        }

        if (isExcel) {
            const newBlock: ContentBlock = {
                type: 'file' as any,
                content: targetPath,
                label: file.name,
                metadata: {
                    path: targetPath,
                    fileName: file.name,
                    mimeType: file.type || (ext === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/vnd.ms-excel'),
                    fileType: 'excel',
                    isExcel: true,
                    source: 'clip_attachment',
                }
            };
            appendContextBlock(newBlock);
            return;
        }

        if (isDoc) {
            let res: any = null;
            try {
                const currentProj = useFileZustandStore.getState().projectPath || undefined;
                res = await DocumentRagService.ingestAndOpenDocument(targetPath, currentProj);
            } catch (docErr) {
                console.warn('[ChatInputArea] DocumentRagService local ingestion fallback:', docErr);
            }

            const newBlock: ContentBlock = {
                type: 'file' as any,
                content: res?.markdown || targetPath,
                label: res ? `${res.title || file.name} (${res.total_chunks || 0} chunks)` : file.name,
                metadata: {
                    path: targetPath,
                    markdownPath: res?.markdown_path,
                    fileName: file.name,
                    docId: res?.doc_id,
                    totalChunks: res?.total_chunks,
                    totalPages: res?.total_pages,
                    fileType: ext === 'pdf' ? 'pdf' : 'docx',
                    isDocumentRag: Boolean(res),
                    source: 'clip_attachment',
                }
            };
            appendContextBlock(newBlock);
            return;
        }

        // Generic text/code/config file
        let textContent = targetPath;
        try {
            textContent = await file.text();
        } catch {}

        const newBlock: ContentBlock = {
            type: 'file' as any,
            content: textContent.length > 5000 ? targetPath : textContent,
            label: file.name,
            metadata: {
                path: targetPath,
                fileName: file.name,
                mimeType: file.type || 'text/plain',
                fileType: ext || 'file',
                source: 'clip_attachment',
            }
        };
        appendContextBlock(newBlock);
    };

    const handlePaste = (e: React.ClipboardEvent) => {
        const items = e.clipboardData.items;
        let hasImage = false;
        for (let i = 0; i < items.length; i++) {
            if (items[i].type.indexOf('image') !== -1) {
                hasImage = true;
                const file = items[i].getAsFile();
                if (file) {
                    const reader = new FileReader();
                    reader.onload = async (ev) => {
                        const content = ev.target?.result as string;
                        const base64 = content.split(',')[1];
                        const { fileName, filePath } = await persistPastedMedia(base64, file.type);
                        
                        const newBlock: ContentBlock = {
                            type: 'image' as any,
                            content: filePath,
                            label: fileName,
                            metadata: {
                                fileName,
                                path: filePath,
                                mimeType: file.type,
                                source: 'clipboard'
                            }
                        };
                        appendContextBlock(newBlock);
                    };
                    reader.readAsDataURL(file);
                }
            }
        }
        
        if (hasImage) return;

        const text = e.clipboardData.getData('text/plain');
        if (text) {
            const trimmed = text.trim();

            if (trimmed.includes('<<BLOCK:')) {
                e.preventDefault();
                const parsed = normalizeChatSegments([trimmed]);
                setSegments?.(prev => {
                    const cleanPrev = prev.filter(s => typeof s !== 'string' || s.trim() !== '');
                    return normalizeChatSegments([...cleanPrev, ...parsed]);
                });
                return;
            }

            // Check if pasted content is a URL
            const isUrl = /^https?:\/\/[^\s]+$/i.test(trimmed);
            if (isUrl) {
                e.preventDefault();
                const ytRegExp = /^.*(youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|\&v=)([^#\&\?]*).*/;
                const ytMatch = trimmed.match(ytRegExp);
                const isYouTube = Boolean(ytMatch && ((ytMatch[2] && ytMatch[2].length === 11) || trimmed.includes('youtube.com') || trimmed.includes('youtu.be')));

                if (isYouTube) {
                    const videoId = (ytMatch && ytMatch[2].length === 11) ? ytMatch[2] : null;
                    const newBlock: ContentBlock = {
                        type: 'youtube' as any,
                        content: trimmed,
                        label: 'YouTube Video',
                        metadata: {
                            url: trimmed,
                            videoId,
                            source: 'youtube',
                            brand: 'youtube',
                            ingested: false,
                        }
                    };
                    appendContextBlock(newBlock);

                    // Fetch official video title asynchronously in background
                    fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(trimmed)}&format=json`)
                        .then(r => r.json())
                        .then(data => {
                            if (data?.title) {
                                const shortTitle = truncateToWords(data.title, 3);
                                setSegments?.(prev => prev.map(s => {
                                    if (typeof s !== 'string' && s.content === trimmed) {
                                        return {
                                            ...s,
                                            label: shortTitle,
                                            metadata: {
                                                ...s.metadata,
                                                title: data.title,
                                                shortTitle,
                                                author: data.author_name,
                                                thumbnail: data.thumbnail_url,
                                            }
                                        };
                                    }
                                    return s;
                                }));
                            }
                        })
                        .catch(() => {});
                    return;
                }

                // Standard Website URL
                let cleanLabel = '';
                try {
                    const u = new URL(trimmed);
                    const host = u.hostname.replace(/^www\./, '');
                    const pathParts = u.pathname.split('/').filter(Boolean);
                    if (pathParts.length > 0) {
                        cleanLabel = `${host}/${pathParts[0]}`;
                    } else {
                        cleanLabel = host;
                    }
                } catch {
                    cleanLabel = trimmed;
                }

                const shortLabel = truncateToWords(cleanLabel, 3);
                const brand = detectUrlBrand(trimmed) || 'web';
                const newBlock: ContentBlock = {
                    type: 'link' as any,
                    content: trimmed,
                    label: shortLabel || trimmed,
                    metadata: {
                        url: trimmed,
                        brand,
                        source: 'web',
                    }
                };
                appendContextBlock(newBlock);
                return;
            }

            // Check if pasted content is a system file path (e.g. C:\work\apd\upload.ps1, /usr/src/app.py, or ./src/file.ts)
            const isSystemFilePath = /^([a-zA-Z]:[/\\]|\/|\.\/|\.\.\/)[^<>:"|?*\n\r\t]+\.[a-zA-Z0-9_]{1,10}$/i.test(trimmed);
            if (isSystemFilePath) {
                e.preventDefault();
                const basename = trimmed.split(/[\\/]/).pop() || trimmed;
                const ext = basename.split('.').pop()?.toLowerCase() || '';
                const newBlock: ContentBlock = {
                    type: 'file' as any,
                    content: trimmed,
                    label: basename,
                    metadata: {
                        path: trimmed,
                        fileName: basename,
                        fileType: ext,
                        source: 'path_paste',
                    }
                };
                appendContextBlock(newBlock);
                return;
            }

            // If pasted text is large (> 1000 chars), chip it while preserving 100% of the raw text
            if (trimmed.length > 1000) {
                e.preventDefault();
                const newBlock: ContentBlock = {
                    type: 'text',
                    content: text,
                    label: `Pasted Text (${text.length} chars)`,
                    metadata: {
                        source: 'clipboard',
                        fullLength: text.length
                    }
                };
                appendContextBlock(newBlock);
                return;
            }

            e.preventDefault();
            document.execCommand('insertText', false, text);
        }
    };

    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        if (!isDraggingOver) setIsDraggingOver(true);
    };

    const handleDragLeave = () => {
        setIsDraggingOver(false);
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDraggingOver(false);
        
        const resourceData = e.dataTransfer.getData('application/arc-resource');
        if (resourceData) {
            try {
                const detail = JSON.parse(resourceData);
                console.log('[Drop] Internal resource:', detail);
                handleMentionToAI({ detail });
                return;
            } catch (err) {
                console.error('[Drop] Failed to parse resource data:', err);
            }
        }

        const mentionData = e.dataTransfer.getData('application/x-arc-mention');
        if (mentionData) {
            try {
                const detail = JSON.parse(mentionData);
                handleMentionToAI({ detail });
                return;
            } catch (err) {
                console.error('[Drop] Failed to parse mention data:', err);
            }
        }

        const droppedFiles = Array.from(e.dataTransfer.files);
        if (droppedFiles.length > 0) {
            (async () => {
                for (const file of droppedFiles) {
                    await processAndAttachFile(file);
                }
            })();
            return;
        }

        const text = e.dataTransfer.getData('text/plain');
        if (text) {
            handleMentionToAI({
                detail: {
                    text: text 
                }
            });
        }
    };

    const handleScreenshotCapture = useCallback(() => {
        setShowAttachMenu(false);
        window.dispatchEvent(new CustomEvent('app-start-screenshot-capture'));
    }, [setShowAttachMenu]);

    const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files.length > 0) {
            const files = Array.from(e.target.files);
            for (const file of files) {
                await processAndAttachFile(file);
            }
            setShowAttachMenu(false);
            e.target.value = '';
        }
    };

    return {
        isDraggingOver,
        handleDragOver,
        handleDragLeave,
        handleDrop,
        handlePaste,
        persistPastedMedia,
        handleScreenshotCapture,
        handleFileUpload,
    };
};
