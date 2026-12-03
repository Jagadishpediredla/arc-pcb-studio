import { useCallback } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { ContentBlock, parseMarkers, wrapWithMarkers } from '../../../utils/tokenization';
import { summarizeContentForTag, summarizeHtmlForTag, summarizeTableForTag } from '../../../utils/tagSummarizer';
import { getAnyPaneFullscreenState } from '../../../services/fullscreenPaneTracker';
import { getFullscreenChatMinimized, setFullscreenChatMinimized } from '../../../services/fullscreenChatPrefs';

interface UseChatInputMentionProps {
    sidebarId?: string;
    isShoppee: boolean;
    specialistAgentId?: string;
    containerRef: React.RefObject<HTMLDivElement | null>;
    inputRef: React.RefObject<HTMLTextAreaElement | null>;
    pendingFocusRef: React.MutableRefObject<boolean>;
    setSegments: React.Dispatch<React.SetStateAction<(string | ContentBlock)[]>>;
    appendContextBlock: (block: ContentBlock) => void;
}

export function useChatInputMention({
    sidebarId,
    isShoppee,
    specialistAgentId,
    containerRef,
    inputRef,
    pendingFocusRef,
    setSegments,
    appendContextBlock,
}: UseChatInputMentionProps) {
    const handleMentionToAI = useCallback(async (event: any) => {
        const container = containerRef.current;
        if (!container) return;

        const detail = event?.detail || event;
        if (!detail) return;

        const eventTarget: string | undefined = detail.target;

        const isFullscreen = getAnyPaneFullscreenState().isFullscreen;
        const isFloatingChat = Boolean(
            container.closest('[data-floating-chat-overlay="true"]') ||
            container.closest('[data-fullscreen-chat-overlay]')
        );

        // Universal policy: The currently active composer receives all mentions.
        // In fullscreen mode, ONLY the floating chat composer accepts mentions.
        // In standard workspace mode, floating chat is idle and all sidebar chat instances accept mentions.
        // NEVER filter out mention nodes based on agent mode or .hidden class — Arc Agent can handle everything.
        if (isFullscreen) {
            if (!isFloatingChat) return;
        } else {
            if (isFloatingChat) return;
        }

        // When in fullscreen mode and floating chat receives a mention, ensure it is unminimized/shown
        if (isFullscreen && isFloatingChat) {
            if (getFullscreenChatMinimized()) {
                setFullscreenChatMinimized(false);
            }
        }

        let content = detail.content || '';
        let label = detail.label || '';
        let type = detail.type || 'text';
        const source = detail.source || type;
        const metadata = detail.metadata || {};

        const fileName = (detail.path || detail.label || '').split(/[/\\]/).pop() || '';
        const isImg = detail.type === 'image' || 
            (metadata?.mimeType && metadata.mimeType.startsWith('image/')) ||
            /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(fileName);

        if (isImg) {
            type = 'image';
            if (content && typeof content === 'string' && content.length > 100 && !content.startsWith('http') && !content.includes('/') && !content.includes('\\')) {
                try {
                    const activeSession = (window as any).__arcActiveSessionId__ || 'default';
                    let uploadDir = '';
                    if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
                        try {
                            uploadDir = await invoke<string>('session_get_upload_dir', { sessionId: activeSession });
                        } catch {}
                    }
                    if (!uploadDir) {
                        const resolvedBase = (window as any).__ARC_PROJECT_PATH__ || '.';
                        uploadDir = `${String(resolvedBase).replace(/[\\/]+$/, '')}/.arc/sessions/${activeSession}/artifacts`;
                    }
                    const sName = label || `screenshot_${Date.now()}.png`;
                    const sPath = `${uploadDir}/${sName}`.replace(/\\/g, '/');
                    const cleanBase64 = content.replace(/^data:image\/\w+;base64,/, '');
                    const binary = atob(cleanBase64);
                    const bytes = new Uint8Array(binary.length);
                    for (let i = 0; i < binary.length; i++) {
                        bytes[i] = binary.charCodeAt(i);
                    }
                    if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
                        await invoke('write_file_binary', { path: sPath, data: Array.from(bytes) });
                    }
                    metadata.path = sPath;
                    metadata.fileName = sName;
                    metadata.source = detail.source || 'screenshot';
                    content = sPath;
                } catch (saveErr) {
                    console.warn('[useChatInputMention] Failed to persist image to session artifacts:', saveErr);
                }
            } else if (!content && detail.path) {
                content = detail.path;
            }
            if (!label) {
                label = fileName || 'Image';
            }
            if (!metadata.mimeType) {
                const ext = fileName.split('.').pop()?.toLowerCase() || 'png';
                metadata.mimeType = `image/${ext === 'jpg' ? 'jpeg' : ext}`;
            }
            if (!metadata.path && detail.path) {
                metadata.path = detail.path;
            }
        } else if ((detail.type === 'file' || detail.type === 'folder') && !content && detail.path) {
            const isFolder = detail.type === 'folder' || metadata.nodeType === 'folder';
            type = isFolder ? 'folder' : 'file';
            content = detail.path;
            if (!label) {
                label = fileName || (isFolder ? 'Folder' : 'File');
            }
        }

        if ((type === 'terminal' || type === 'terminal-output') && content) {
            const hasErrors = /error|fail|exception|stderr/i.test(content);
            const hasWarnings = /warning|warn/i.test(content);
            if (hasErrors || hasWarnings) {
                type = 'problems';
                if (!label) label = hasErrors ? 'Terminal Errors' : 'Terminal Warnings';
            }
        }

        if (detail.text) {
            const parsedSegments = parseMarkers(wrapWithMarkers(detail.text));
            setSegments(prev => {
                const newSegs = [...prev];
                parsedSegments.forEach(seg => {
                    if (typeof seg === 'string') {
                        if (newSegs.length > 0 && typeof newSegs[newSegs.length - 1] === 'string') {
                            newSegs[newSegs.length - 1] += seg;
                        } else {
                            newSegs.push(seg);
                        }
                    } else {
                        newSegs.push(seg);
                        newSegs.push(' ');
                    }
                });
                pendingFocusRef.current = true;
                return newSegs;
            });
        } else {
            metadata.fullContent = metadata.fullContent || content;
            content = summarizeContentForTag(content, type, label, metadata);
            if (type === 'ui-element' || metadata.assetType === 'arc-ui' || metadata.assetType === 'html-render') {
                type = 'html';
            }

            // Auto-detect specific block type if passed as generic 'text' or 'selection'
            const lowerLabel = (label || '').toLowerCase();
            const trimmedContent = (content || '').trim();
            if (type === 'quote' || lowerLabel.includes('quote') || metadata.source === 'chat' || (detail as any).source === 'chat') {
                type = 'chat';
            } else if (lowerLabel.includes('mermaid') || /^(graph|flowchart|sequenceDiagram|stateDiagram|classDiagram|erDiagram|journey|gantt|pie|mindmap|timeline)\b/i.test(trimmedContent)) {
                type = 'mermaid';
            } else if (lowerLabel.includes('table') || (trimmedContent.startsWith('|') && trimmedContent.includes('|\n|'))) {
                type = 'table';
            } else if (lowerLabel.includes('viz') || lowerLabel.includes('telemetry') || lowerLabel.includes('waveform')) {
                type = 'viz';
            } else if (lowerLabel.includes('chart') || lowerLabel.includes('metric')) {
                type = 'chart';
            } else if (lowerLabel.includes('arc-ui') || lowerLabel.includes('live interface') || trimmedContent.includes('<arc-ui') || trimmedContent.includes('<html_render') || trimmedContent.includes('<!DOCTYPE html')) {
                type = 'html';
            } else if (lowerLabel.includes('snippet') || /```[a-z0-9_-]*\r?\n/i.test(trimmedContent)) {
                type = 'code';
            }

            let finalLabel = label || (type === 'selection' ? 'Selection' : 'Context');
            if (metadata.lineStart !== undefined) {
                const range = metadata.lineEnd !== undefined && metadata.lineEnd !== metadata.lineStart
                    ? `${metadata.lineStart}-${metadata.lineEnd}`
                    : `${metadata.lineStart}`;
                finalLabel = `${finalLabel}:${range}`;
            }

            const newBlock: ContentBlock = {
                type: (['command', 'youtube', 'link', 'chat', 'quote', 'text', 'selection', 'terminal-output', 'serial', 'terminal', 'file', 'folder', 'problems', 'image', 'table', 'layout', 'ui-element', 'shoppee-product', 'html', 'mermaid', 'viz', 'chart', 'katex', 'ui-error', 'circuit-component', 'circuit-connection', 'mcad-part', 'circuit', 'memory', 'datasheet'].includes(type) || type.startsWith('code'))
                    ? (type === 'quote' ? 'chat' : (type.startsWith('code') ? 'code' : type as any))
                    : 'text',
                content: content,
                label: finalLabel,
                metadata: {
                    ...metadata,
                    icon: detail.icon || metadata.icon,
                    color: detail.color || metadata.color,
                    language: metadata.language || (type.includes(':') ? type.split(':')[1] : (type === 'code' ? 'text' : undefined)),
                    path: detail.path || metadata.path,
                    source: source || metadata.source,
                    lineStart: metadata.lineStart,
                    lineEnd: metadata.lineEnd,
                    image: detail.image || metadata.image || detail.thumbnail || metadata.thumbnail,
                    thumbnail: detail.thumbnail || metadata.thumbnail || detail.image || metadata.image,
                    product: detail.product || metadata.product
                }
            };
            appendContextBlock(newBlock);
        }
        
// Focus handled smoothly by requestAnimationFrame in ChatInputArea
    }, [sidebarId, isShoppee, specialistAgentId, containerRef, inputRef, pendingFocusRef, setSegments, appendContextBlock]);

    return { handleMentionToAI };
}
