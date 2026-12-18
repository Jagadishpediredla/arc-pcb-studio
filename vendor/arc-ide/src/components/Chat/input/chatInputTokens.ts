import React, { RefObject } from 'react';
import { ContentBlock } from '../../../utils/tokenization';
import { ModelItem } from '../../../store/ModelStore';
import { BRAND_LOGOS, detectUrlBrand, extractUrlHostname, truncateToWords } from '../../../utils/brandIcons';
import { resolveBlockFilename, getFileIconSvg } from '../../../utils/fileIcons';

export const isImageBlock = (block: any): boolean => {
    if (!block) return false;
    if (block.type === 'image') return true;
    if (block.metadata?.mimeType?.startsWith('image/')) return true;
    const name = (block.metadata?.path || block.metadata?.fileName || block.label || '').toLowerCase();
    return /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(name);
};

export function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

export function getTokenIconName(block: ContentBlock): string {
    const meta = block.metadata || {};
    if (meta.icon) return meta.icon;
    const label = (block.label || '').toLowerCase();
    const type = block.type;
    const cat = (meta.sourceType || meta.category || '').toLowerCase();
    const content = (block.content || '').trim();

    if (
        type === 'chat' ||
        (type as string) === 'quote' ||
        meta.source === 'chat' ||
        label.includes('quote') ||
        label.includes('chat')
    ) {
        return 'format_quote';
    }

    if (
        type === 'html' ||
        type === 'ui-element' ||
        (type as string) === 'arc-ui' ||
        meta.assetType === 'arc-ui' ||
        meta.assetType === 'html-render' ||
        label.includes('live interface') ||
        label.includes('arc-ui') ||
        label.includes('widget') ||
        label.includes('html') ||
        label.includes('ui demo') ||
        content.includes('<arc-ui') ||
        content.includes('<html_render') ||
        content.includes('<!DOCTYPE html') ||
        content.includes('<div')
    ) {
        return 'widgets';
    }

    if (
        type === 'mermaid' ||
        meta.language === 'mermaid' ||
        label.includes('mermaid') ||
        label.includes('diagram') ||
        /^(graph|flowchart|sequenceDiagram|stateDiagram|classDiagram|erDiagram|journey|gantt|pie|mindmap|timeline)\b/i.test(
            content
        )
    ) {
        return 'account_tree';
    }

    if (
        type === 'table' ||
        label.includes('table') ||
        (content.startsWith('|') && content.includes('|\n|'))
    ) {
        return 'table_chart';
    }

    if (
        type === 'viz' ||
        label.includes('viz') ||
        label.includes('telemetry') ||
        label.includes('waveform') ||
        label.includes('timing')
    ) {
        return 'timeline';
    }

    if (type === 'chart' || label.includes('chart') || label.includes('metric')) {
        return 'bar_chart';
    }

    if (
        type === 'katex' ||
        label.includes('formula') ||
        label.includes('katex') ||
        label.includes('math') ||
        /^\$\$[\s\S]+\$\$$/.test(content)
    ) {
        return 'functions';
    }

    if (type === 'circuit-component') return 'developer_board';
    if (type === 'circuit-connection' || (type as string) === 'circuit') return 'cable';
    if (type === 'mcad-part') return 'view_in_ar';

    if (type === 'serial') return 'cable';
    if (type === 'terminal' || type === 'terminal-output' || meta.source === 'terminal') return 'terminal';

    if ((type as any) === 'command') return meta.icon || 'terminal';

    if (
        type === 'problems' ||
        type === 'ui-error' ||
        meta.hasError ||
        label.includes('error') ||
        label.includes('problem')
    ) {
        return 'healing';
    }

    if ((type as any) === 'shoppee-product' || meta.source === 'shoppee') return 'memory';

    if (type === 'youtube' || cat === 'youtube' || label.includes('youtube')) return 'play_circle';
    if (cat === 'video' || (type as string) === 'video' || label.match(/\.(mp4|mkv|mov|webm)$/i)) {
        return 'videocam';
    }

    if (label.endsWith('.pdf') || cat === 'pdf' || (meta.path || '').toLowerCase().endsWith('.pdf')) {
        return 'picture_as_pdf';
    }
    if (label.match(/\.(docx?|rtf)$/i) || cat === 'docx') return 'description';

    if (type === 'link' || label.startsWith('http')) return 'link';
    if (type === 'image') return 'image';

    if (label.endsWith('.ino')) return 'developer_board';
    if (
        type === 'code' ||
        label.includes('snippet') ||
        meta.language ||
        label.match(/\.(cpp|c|h|hpp|ino|ts|tsx|js|jsx|py|rs|go|json|html|css|scss|sh|bash|sql)$/i) ||
        (type === 'selection' &&
            (content.includes(';') ||
                content.includes('{') ||
                content.includes('const ') ||
                content.includes('function ')))
    ) {
        return 'code';
    }

    if (type === 'folder') return 'folder';

    if (
        label.startsWith('section:') ||
        meta.source === 'markdown-preview' ||
        label.endsWith('.md') ||
        cat === 'markdown' ||
        type === 'text'
    ) {
        return 'article';
    }

    return 'description';
}

export function getTokenColor(block: ContentBlock): string {
    const meta = block.metadata || {};
    if (meta.color) return meta.color;
    const label = (block.label || '').toLowerCase();
    const type = block.type;
    const cat = (meta.sourceType || meta.category || '').toLowerCase();
    const content = (block.content || '').trim();

    if (
        type === 'chat' ||
        (type as string) === 'quote' ||
        meta.source === 'chat' ||
        label.includes('quote') ||
        label.includes('chat')
    ) {
        return '#818cf8';
    }

    if (
        type === 'html' ||
        type === 'ui-element' ||
        (type as string) === 'arc-ui' ||
        meta.assetType === 'arc-ui' ||
        meta.assetType === 'html-render' ||
        label.includes('live interface') ||
        label.includes('arc-ui') ||
        label.includes('widget') ||
        label.includes('html') ||
        label.includes('ui demo') ||
        content.includes('<arc-ui') ||
        content.includes('<html_render') ||
        content.includes('<!DOCTYPE html') ||
        content.includes('<div')
    ) {
        return '#38bdf8';
    }

    if (
        type === 'mermaid' ||
        meta.language === 'mermaid' ||
        label.includes('mermaid') ||
        label.includes('diagram') ||
        /^(graph|flowchart|sequenceDiagram|stateDiagram|classDiagram|erDiagram|journey|gantt|pie|mindmap|timeline)\b/i.test(
            content
        )
    ) {
        return '#a78bfa';
    }

    if (
        type === 'table' ||
        label.includes('table') ||
        (content.startsWith('|') && content.includes('|\n|'))
    ) {
        return '#10b981';
    }

    if (
        type === 'viz' ||
        label.includes('viz') ||
        label.includes('telemetry') ||
        label.includes('waveform') ||
        label.includes('timing')
    ) {
        return '#fbbf24';
    }

    if (type === 'chart' || label.includes('chart') || label.includes('metric')) {
        return '#34d399';
    }

    if (
        type === 'katex' ||
        label.includes('formula') ||
        label.includes('katex') ||
        label.includes('math') ||
        /^\$\$[\s\S]+\$\$$/.test(content)
    ) {
        return '#818cf8';
    }

    if (type === 'circuit-component') return '#06b6d4';
    if (type === 'circuit-connection' || (type as string) === 'circuit') return '#10b981';
    if (type === 'mcad-part') return '#38bdf8';

    if (type === 'serial') return '#10b981';
    if (type === 'terminal' || type === 'terminal-output' || meta.source === 'terminal') return '#10b981';

    if ((type as any) === 'command') return '#a855f7';

    if (
        type === 'problems' ||
        type === 'ui-error' ||
        meta.hasError ||
        label.includes('error') ||
        label.includes('problem')
    ) {
        return '#f43f5e';
    }

    if ((type as any) === 'shoppee-product' || meta.source === 'shoppee') return '#38bdf8';

    if (type === 'youtube' || cat === 'youtube' || label.includes('youtube')) return '#ef4444';
    if (cat === 'video' || (type as string) === 'video' || label.match(/\.(mp4|mkv|mov|webm)$/i)) {
        return '#c084fc';
    }

    if (label.endsWith('.pdf') || cat === 'pdf' || (meta.path || '').toLowerCase().endsWith('.pdf')) {
        return '#f87171';
    }
    if (label.match(/\.(docx?|rtf)$/i) || cat === 'docx') return '#3b82f6';

    if (type === 'link' || label.startsWith('http')) return '#4285f4';

    if (label.endsWith('.ino')) return '#00979c';
    if (
        type === 'code' ||
        label.includes('snippet') ||
        meta.language ||
        label.match(/\.(cpp|c|h|hpp|ino|ts|tsx|js|jsx|py|rs|go|json|html|css|scss|sh|bash|sql)$/i) ||
        (type === 'selection' &&
            (content.includes(';') ||
                content.includes('{') ||
                content.includes('const ') ||
                content.includes('function ')))
    ) {
        return '#3b82f6';
    }

    if (type === 'folder') return '#fbbf24';

    if (
        label.startsWith('section:') ||
        meta.source === 'markdown-preview' ||
        label.endsWith('.md') ||
        cat === 'markdown' ||
        type === 'text'
    ) {
        return '#38bdf8';
    }

    return '#38bdf8';
}

export function renderTokenHtml(block: ContentBlock, index: number): string {
    const color = getTokenColor(block);
    const isUrlOrMedia = block.type === 'youtube' || block.type === 'link' || Boolean(block.metadata?.url) || (typeof block.content === 'string' && block.content.startsWith('http'));
    const rawLabel = block.label || block.type || 'token';
    const displayLabel = isUrlOrMedia ? truncateToWords(rawLabel, 3) : rawLabel;
    const label = escapeHtml(displayLabel);
    const type = block.type;
    const url = block.metadata?.url || (typeof block.content === 'string' && block.content.startsWith('http') ? block.content : '');

    let iconHtml = '';

    // 1. YouTube Video (Real SVG)
    if (type === 'youtube' || (url && (url.includes('youtube.com') || url.includes('youtu.be')))) {
        iconHtml = `<span class="inline-flex items-center justify-center mr-1.5 w-4 h-4 shrink-0 align-middle leading-none [&>svg]:w-full [&>svg]:h-full [&>svg]:block aspect-square select-none pointer-events-none">${BRAND_LOGOS.youtube.svg}</span>`;
    } 
    // 2. Web Links & Known Company Brands (Google, GitHub, X, Discord, Reddit, Wikipedia, etc.)
    else if (type === 'link' || url) {
        const brand = detectUrlBrand(url);
        if (brand && BRAND_LOGOS[brand]) {
            iconHtml = `<span class="inline-flex items-center justify-center mr-1.5 w-3.5 h-3.5 shrink-0 align-middle leading-none [&>svg]:w-full [&>svg]:h-full [&>svg]:block aspect-square select-none pointer-events-none">${BRAND_LOGOS[brand].svg}</span>`;
        } else {
            const hostname = extractUrlHostname(url);
            if (hostname) {
                iconHtml = `<img src="https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=32" class="w-3.5 h-3.5 mr-1.5 object-contain inline-block align-middle rounded-[2px] shrink-0 select-none pointer-events-none" alt="" onerror="this.style.display='none'" />`;
            } else {
                iconHtml = `<span class="inline-flex items-center justify-center mr-1.5 w-3.5 h-3.5 shrink-0 align-middle leading-none [&>svg]:w-full [&>svg]:h-full [&>svg]:block aspect-square select-none pointer-events-none">${BRAND_LOGOS.web.svg}</span>`;
            }
        }
    } 
    // 3. Known Brands by type or source
    else if (block.metadata?.source && BRAND_LOGOS[block.metadata.source]) {
        iconHtml = `<span class="inline-flex items-center justify-center mr-1.5 w-3.5 h-3.5 shrink-0 align-middle leading-none [&>svg]:w-full [&>svg]:h-full [&>svg]:block aspect-square select-none pointer-events-none">${BRAND_LOGOS[block.metadata.source].svg}</span>`;
    }
    // 4. File / Code / System Path (Real File Explorer SVG from material-file-icons)
    else {
        const resolvedFile = resolveBlockFilename(block);
        const fileSvg = resolvedFile ? getFileIconSvg(resolvedFile) : null;
        if (fileSvg) {
            iconHtml = `<span class="inline-flex items-center justify-center mr-1.5 w-3.5 h-3.5 shrink-0 align-middle leading-none [&>svg]:w-full [&>svg]:h-full [&>svg]:block aspect-square select-none pointer-events-none" style="filter: brightness(1.1) contrast(1.1);">${fileSvg}</span>`;
        } else {
            // 5. Clean Material Symbol fallback
            const iconName = getTokenIconName(block);
            iconHtml = `<span class="material-symbols-outlined leading-none mr-1 select-none pointer-events-none" style="color: ${color}; font-size: 14px; vertical-align: -0.15em;">${iconName}</span>`;
        }
    }

    return (
        `<span contenteditable="false" data-token-block="true" data-token-index="${index}" class="inline-flex items-center align-baseline mr-1 text-[13px] font-sans font-medium select-none cursor-default" style="color: ${color};">` +
        iconHtml +
        `<span class="select-none">${label}</span>` +
        `<button type="button" data-remove-token="${index}" class="inline-flex items-center justify-center ml-1 w-3.5 h-3.5 rounded-full hover:bg-bg-hover text-text-tertiary hover:text-text-primary transition-colors cursor-pointer border-0 bg-transparent text-[12px] leading-none select-none" title="Remove">×</button>` +
        `</span>`
    );
}

export function extractTextFromNodes(nodes: Node[]): string {
    // If the only child is a lone BR (browser contenteditable empty placeholder), treat as empty
    if (nodes.length === 1 && nodes[0].nodeName === 'BR') {
        return '';
    }
    let result = '';
    for (const node of nodes) {
        if (node.nodeType === Node.TEXT_NODE) {
            result += (node.textContent || '').replace(/\u00a0/g, ' ');
        } else if (node.nodeType === Node.ELEMENT_NODE) {
            const elem = node as HTMLElement;
            if (
                elem.getAttribute('data-token-block') === 'true' ||
                elem.getAttribute('contenteditable') === 'false' ||
                elem.getAttribute('data-placeholder') === 'true'
            ) {
                continue;
            }
            if (elem.nodeName === 'BR') {
                result += '\n';
                continue;
            }
            result += extractTextFromNodes(Array.from(elem.childNodes));
        }
    }
    return result;
}

/**
 * Accurately moves the caret to the very end of any contentEditable element,
 * collapsing inside the deepest text node so the cursor never jumps to the top
 * or resets outside the inline flow.
 */
export function moveCaretToEnd(el: HTMLElement | null): void {
    if (!el) return;
    try {
        el.focus({ preventScroll: true });
        const sel = window.getSelection();
        if (!sel) return;

        // Traverse down to find the deepest last child
        let lastNode: Node = el;
        while (lastNode.lastChild) {
            lastNode = lastNode.lastChild;
        }

        const range = document.createRange();
        if (lastNode.nodeType === Node.TEXT_NODE) {
            const len = (lastNode as Text).length;
            range.setStart(lastNode, len);
            range.setEnd(lastNode, len);
        } else {
            range.selectNodeContents(lastNode);
            range.collapse(false);
        }

        sel.removeAllRanges();
        sel.addRange(range);
        el.scrollTop = el.scrollHeight;
    } catch {
        // Safe fallback
    }
}

export interface ChatInputBoxProps {
    containerRef: RefObject<HTMLDivElement | null>;
    inputRef: RefObject<any>;
    isHeroState: boolean;
    isDraggingOver: boolean;
    handleDragOver: (e: React.DragEvent) => void;
    handleDragLeave: () => void;
    handleDrop: (e: React.DragEvent) => void;
    segments: (string | ContentBlock)[];
    displaySegments: (string | ContentBlock)[];
    dictationInterimText: string;
    currentInput: string;
    handleInputChange: (e: React.ChangeEvent<any>) => void;
    handleKeyDown: (e: React.KeyboardEvent<any>) => void;
    handlePaste: (e: React.ClipboardEvent) => void;
    removeBlock: (index: number) => void;
    setEditingBlock: (val: { block: ContentBlock; index: number } | null) => void;
    renderHighlightedText: (text: string) => React.ReactNode;
    isSpecialistOnlySlash: boolean;
    isDataCore: boolean;
    isShoppee: boolean;
    isPico: boolean;
    isOffice: boolean;
    attachBtnRef: RefObject<HTMLButtonElement | null>;
    attachMenuRef: RefObject<HTMLDivElement | null>;
    showAttachMenu: boolean;
    setShowAttachMenu: (val: boolean) => void;
    handleFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
    slashBtnRef: RefObject<HTMLButtonElement | null>;
    showSlashMenu: boolean;
    setShowSlashMenu: (val: boolean) => void;
    atBtnRef: RefObject<HTMLButtonElement | null>;
    showAtMenu: boolean;
    setShowAtMenu: (val: boolean) => void;
    setAtMenuSearch: (val: string) => void;
    setShowChatPicker: (val: boolean) => void;
    setShowFilePicker: (val: boolean) => void;
    modelBtnRef: RefObject<HTMLButtonElement | null>;
    modelMenuRef: RefObject<HTMLDivElement | null>;
    showModelMenu: boolean;
    setShowModelMenu: (val: boolean) => void;
    availableModels: ModelItem[] | Array<{ id: string; name: string; category?: string; provider?: string; isCustom?: boolean }>;
    selectedModel: string;
    onModelChange: (model: string) => void;
    handleRefreshModels: () => void;
    isRefreshingModels: boolean;
    isLoading: boolean;
    queuedComments: Array<{ id: string; text: string; blocks?: ContentBlock[] }>;
    onAddToQueue: (text: string, blocks?: ContentBlock[]) => void;
    setSegments: React.Dispatch<React.SetStateAction<(string | ContentBlock)[]>>;
    isDictating: boolean;
    isTranscribing?: boolean;
    canRetryVoice?: boolean;
    retrySecondsLeft?: number;
    toggleDictation: () => void;
    cancelDictation?: () => void;
    stopAndGetFinalText?: () => Promise<string>;
    formattedDuration?: string;
    voiceMode?: 'local' | 'cloud';
    onStartLive?: () => void;
    onStop?: () => void;
    triggerSend: (overrideSegments?: (string | ContentBlock)[]) => void;
    isActive?: boolean;
    sidebarId?: string;
}
