import React, { useMemo } from 'react';
import { ContentBlock } from '../../utils/tokenization';
import { FileIcon, resolveBlockFilename } from '../../utils/fileIcons';
import { BrandIcon, UrlFavicon, truncateToWords } from '../../utils/brandIcons';
import { resolveImageBlockSrc, resolveLocalSrc } from './structured/resolveLocalSrc';

export { resolveImageBlockSrc, resolveLocalSrc };

interface InputTokenProps {
    block: ContentBlock;
    onRemove?: () => void;
    onClick?: () => void;
    isSmall?: boolean;
    variant?: 'card' | 'inline';
}

interface ChipStyle {
    color: string;       // The vibrant fallback color
    glassBg: string;      // The main chip background
    brand?: string;      // Optional brand name for BrandIcon
}

export const InputToken: React.FC<InputTokenProps> = ({ block, onRemove, onClick, isSmall = false, variant = 'card' }) => {
    
    const getStyles = (): ChipStyle => {
        const type = block.type;
        const label = (block.label || '').toUpperCase();
        const meta = block.metadata || {};
        const source = meta.source || '';
        const cat = (meta.sourceType || meta.category || '').toLowerCase();
        const path = (meta.path || '').toLowerCase();

        // 0. UI Assets & Custom Micro-Icons
        if (type === 'ui-error' || meta.hasError) {
            return {
                color: '#f43f5e',
                glassBg: 'rgba(244, 63, 94, 0.08)',
                brand: 'ui-error'
            };
        }
        if (type === 'html' || type === 'ui-element' || (type as string) === 'arc-ui' || meta.assetType === 'arc-ui' || meta.assetType === 'html-render' || label.includes('ARC-UI') || label.includes('UI DEMO') || label.includes('UI COMPONENT') || label.includes('WIDGET') || (block.content && (block.content.includes('<arc-ui') || block.content.includes('<html_render') || block.content.includes('<!DOCTYPE html')))) {
            return {
                color: '#38BDF8',
                glassBg: 'rgba(56, 189, 248, 0.08)',
                brand: 'html'
            };
        }
        if (type === 'mermaid' || label.includes('MERMAID') || label.includes('DIAGRAM')) {
            return {
                color: '#a78bfa',
                glassBg: 'rgba(167, 139, 250, 0.08)',
                brand: 'mermaid'
            };
        }
        if (type === 'viz' || label.includes('VIZ') || label.includes('TELEMETRY') || label.includes('WAVEFORM')) {
            return {
                color: '#fbbf24',
                glassBg: 'rgba(251, 191, 36, 0.08)',
                brand: 'viz'
            };
        }
        if (type === 'chart' || label.includes('CHART')) {
            return {
                color: '#34d399',
                glassBg: 'rgba(52, 211, 153, 0.08)',
                brand: 'chart'
            };
        }
        if (type === 'katex' || label.includes('FORMULA') || label.includes('KATEX') || label.includes('MATH')) {
            return {
                color: '#818cf8',
                glassBg: 'rgba(129, 140, 248, 0.08)',
                brand: 'katex'
            };
        }
        if (type === 'table' || label.includes('TABLE')) {
            return {
                color: '#10b981',
                glassBg: 'rgba(16, 185, 129, 0.08)',
                brand: 'table'
            };
        }

        // 1. Knowledge Capsule / Memory Vault specific styles
        if (cat === 'video' || (type as string) === 'video' || label.endsWith('.MP4') || label.endsWith('.MKV') || label.endsWith('.MOV') || label.endsWith('.WEBM') || ((type === 'file' || type === 'folder') && (path.endsWith('.mp4') || path.endsWith('.mkv') || path.endsWith('.mov') || path.endsWith('.webm')))) {
            return {
                color: '#c084fc',
                glassBg: 'rgba(192, 132, 252, 0.08)',
                brand: 'video'
            };
        }
        if (cat === 'youtube' || (type as string) === 'youtube' || source === 'youtube' || label.includes('YOUTUBE')) {
            return {
                color: '#EF4444',
                glassBg: 'rgba(239, 68, 68, 0.08)',
                brand: 'youtube'
            };
        }
        if (cat === 'pdf' || source === 'pdf-viewer' || source === 'pdf' || label.includes('.PDF') || ((type === 'file' || type === 'folder') && path.endsWith('.pdf'))) {
            return {
                color: '#f87171',
                glassBg: 'rgba(248, 113, 113, 0.08)',
                brand: 'pdf'
            };
        }
        if (cat === 'docx' || source === 'docx' || label.includes('.DOC') || ((type === 'file' || type === 'folder') && (path.endsWith('.docx') || path.endsWith('.doc')))) {
            return {
                color: '#3b82f6',
                glassBg: 'rgba(59, 130, 246, 0.08)',
                brand: 'word'
            };
        }
        if ((type === 'file' || type === 'folder' || cat === 'markdown' || source === 'markdown' || label.includes('.MD')) && (path.endsWith('.md') || label.endsWith('.MD'))) {
            return {
                color: '#38bdf8',
                glassBg: 'rgba(56, 189, 248, 0.08)',
                brand: 'markdown'
            };
        }

        // 2. Terminal / Serial
        if (type === 'terminal' || type === 'serial' || source === 'terminal' || label.includes('TERM')) {
            return {
                color: '#10B981', 
                glassBg: 'rgba(16, 185, 129, 0.08)',
                brand: 'terminal'
            };
        }

        // 3. Chat / History / Quote
        if (type === 'chat' || source === 'chat' || label.includes('CHAT') || label.includes('QUOTE')) {
            return {
                color: '#818cf8', 
                glassBg: 'rgba(129, 140, 248, 0.08)',
                brand: 'chat'
            };
        }

        // 4. Knowledge Base / Sourcing Vault
        if (source === 'datasheet' || source === 'datacore-explorer' || label.includes('DATASHEET')) {
            return {
                color: '#22d3ee', 
                glassBg: 'rgba(34, 211, 238, 0.08)',
                brand: 'datasheet'
            };
        }
        if (source === 'memory' || source === 'datacore-memory' || label.includes('MEMORY')) {
            return {
                color: '#c084fc', 
                glassBg: 'rgba(192, 132, 252, 0.08)',
                brand: 'memory'
            };
        }

        // 5. Multimedia / Screenshots
        if (type === 'image' || source === 'screenshot') {
            return {
                color: '#34d399', 
                glassBg: 'rgba(52, 211, 153, 0.08)',
                brand: 'image'
            };
        }

        // 6. Links / Web
        if (type === 'link' || (type as string) === 'youtube' || label.includes('HTTP')) {
            if ((type as string) === 'youtube' || label.includes('YOUTUBE')) {
                return { color: '#F43F5E', glassBg: 'rgba(244, 63, 94, 0.08)', brand: 'youtube' };
            }
            if (label.includes('.PDF')) {
                return { color: '#f87171', glassBg: 'rgba(248, 113, 113, 0.08)' };
            }
            return { color: '#4285F4', glassBg: 'rgba(66, 133, 244, 0.08)', brand: 'web' };
        }

        // 7. Code / Selection (Use File Colors)
        if (type === 'selection' || type === 'file' || type === 'folder' || source === 'editor' || type === 'code' || label.includes('SNIPPET')) {
            const ext = (block.label || meta.path || '').split('.').pop()?.toLowerCase();
            if (ext === 'ino') {
                return { color: '#00979C', glassBg: 'rgba(0, 151, 156, 0.08)', brand: 'arduino' };
            }
            return {
                color: '#3B82F6', 
                glassBg: 'rgba(59, 130, 246, 0.08)',
                brand: 'code'
            };
        }

        // 8. Problems / Errors
        if (type === 'problems' || label.includes('ERR')) {
            return {
                color: '#F97316', 
                glassBg: 'rgba(249, 115, 22, 0.08)',
                brand: 'problems'
            };
        }

        // 9. Shoppee Electronic Components (Exact Image Preview)
        if ((type as any) === 'shoppee-product' || source === 'shoppee' || (block as any).metadata?.source === 'shoppee') {
            return {
                color: '#38bdf8', 
                glassBg: 'rgba(56, 189, 248, 0.1)',
                brand: 'shoppee'
            };
        }

        // 10. Circuit Diagrams / Elements & MCAD 3D Parts
        if (type === 'circuit-component' || type === 'circuit-connection') {
            return {
                color: type === 'circuit-component' ? '#3b82f6' : '#10b981',
                glassBg: type === 'circuit-component' ? 'rgba(59, 130, 246, 0.08)' : 'rgba(16, 185, 129, 0.08)',
                brand: type === 'circuit-component' ? 'browse' : 'cable'
            };
        }
        if (type === 'mcad-part') {
            return {
                color: '#38bdf8',
                glassBg: 'rgba(56, 189, 248, 0.08)',
                brand: 'mcad-part'
            };
        }

        // 11. Slash Commands
        if (type as any === 'command') {
            return {
                color: meta.color || '#fbbf24',
                glassBg: 'rgba(251, 191, 36, 0.12)',
            };
        }

        // Default
        return {
            color: '#3B82F6', 
            glassBg: 'rgba(59, 130, 246, 0.08)'
        };
    };

    const styles = getStyles();
    
    // Clean and format label: avoid dumping raw HTML/code syntax into the chip label
    const displayLabel = useMemo(() => {
        let text = block.label || (block.type === 'folder' ? 'DIR' : (block.type === 'selection' ? 'Selection' : block.type));
        if (text.includes('<') || text.includes('`') || text.includes('{')) {
            text = text.replace(/<[^>]*>/g, '').replace(/[`{}]/g, '').trim();
        }
        if (block.type === 'youtube' || block.type === 'link' || Boolean(block.metadata?.url) || (typeof block.content === 'string' && block.content.startsWith('http'))) {
            return truncateToWords(text, 3);
        }
        if (text.length > 50) {
            text = text.slice(0, 50) + '…';
        }
        return text || block.type;
    }, [block.label, block.type, block.metadata?.url, block.content]);

    const renderIcon = () => {
        if (block.type === 'image') {
            const finalSrc = resolveImageBlockSrc(block);

            return (
                <div className="w-4 h-4 rounded overflow-hidden bg-card border-0 shrink-0 shadow-sm inline-flex items-center justify-center">
                    {finalSrc ? (
                        <img
                            src={finalSrc}
                            alt="preview"
                            className="w-full h-full object-cover"
                            onError={(e) => {
                                (e.target as HTMLImageElement).style.display = 'none';
                            }}
                        />
                    ) : (
                        <span className="material-symbols-outlined text-[12px] text-slate-400">image</span>
                    )}
                </div>
            );
        }

        // 1. UI Assets & Custom Micro-Icons (Generative UI, Architecture Diagrams, Telemetry, Charts, Tables, Formulas)
        if (block.type === 'ui-error' || styles.brand === 'ui-error') {
            return <span className="material-symbols-outlined text-[14px] text-rose-400 opacity-90 animate-pulse">healing</span>;
        }
        if (block.type === 'html' || block.type === 'ui-element' || styles.brand === 'html' || (block.type as any) === 'arc-ui') {
            return <span className="material-symbols-outlined text-[14px] text-[#38BDF8] opacity-90">widgets</span>;
        }
        if (block.type === 'mermaid' || styles.brand === 'mermaid') {
            return <span className="material-symbols-outlined text-[14px] text-violet-400 opacity-90">account_tree</span>;
        }
        if (block.type === 'viz' || styles.brand === 'viz') {
            return <span className="material-symbols-outlined text-[14px] text-amber-400 opacity-90">timeline</span>;
        }
        if (block.type === 'chart' || styles.brand === 'chart') {
            return <span className="material-symbols-outlined text-[14px] text-emerald-400 opacity-90">bar_chart</span>;
        }
        if (block.type === 'katex' || styles.brand === 'katex') {
            return <span className="material-symbols-outlined text-[14px] text-indigo-400 opacity-90">functions</span>;
        }
        if (block.type === 'table' || styles.brand === 'table') {
            return <span className="material-symbols-outlined text-[14px] text-emerald-400 opacity-90">table_chart</span>;
        }
        if (block.type === 'circuit-component' || styles.brand === 'browse') {
            return <span className="material-symbols-outlined text-[14px] text-blue-400 opacity-80">{block.metadata?.icon || 'developer_board'}</span>;
        }
        if (block.type === 'circuit-connection' || styles.brand === 'cable') {
            return <span className="material-symbols-outlined text-[14px] text-emerald-400 opacity-80">cable</span>;
        }

        // 2. Knowledge Capsule / Memory Vault specific icons
        const cat = (block.metadata?.sourceType || block.metadata?.category || '').toLowerCase();
        const path = (block.metadata?.path || '').toLowerCase();
        const label = (block.label || '').toUpperCase();

        if (cat === 'video' || (block.type as string) === 'video' || styles.brand === 'video' || path.endsWith('.mp4') || path.endsWith('.mkv') || path.endsWith('.mov') || path.endsWith('.webm')) {
            return <span className="material-symbols-outlined text-[15px] text-purple-400">videocam</span>;
        }

        if (cat === 'youtube' || (block.type as string) === 'youtube' || styles.brand === 'youtube' || label.includes('YOUTUBE')) {
            return <BrandIcon brand="youtube" className="w-3.5 h-3.5" />;
        }

        const isFileOrFolder = block.type === 'file' || block.type === 'folder';

        const isPdf = isFileOrFolder && (cat === 'pdf' || styles.brand === 'pdf' || label.includes('.PDF') || block.metadata?.source === 'pdf-viewer'
            || path.endsWith('.pdf') || path.includes('.pdf.'));
        if (isPdf) {
            return <FileIcon filename="file.pdf" className="w-3.5 h-3.5" />;
        }

        const isDocx = isFileOrFolder && (cat === 'docx' || styles.brand === 'word' || label.includes('.DOC') || block.metadata?.source === 'docx'
            || path.endsWith('.docx') || path.endsWith('.doc') || path.includes('.doc.'));
        if (isDocx) {
            return <FileIcon filename="document.docx" className="w-3.5 h-3.5" />;
        }

        const isMarkdown = isFileOrFolder && (cat === 'markdown' || styles.brand === 'markdown' || label.includes('.MD') || block.metadata?.source === 'markdown'
            || path.endsWith('.md') || path.includes('.md.'));
        if (isMarkdown) {
            return <FileIcon filename="doc.md" className="w-3.5 h-3.5" />;
        }

        if (cat === 'other' || block.metadata?.source === 'capsule') {
            return <BrandIcon brand="memory" className="w-3.5 h-3.5" />;
        }

        // 3. Web links
        if (block.type === 'link' || styles.brand === 'web') {
            const url = block.metadata?.url || (block.content && typeof block.content === 'string' && block.content.startsWith('http') ? block.content : '');
            if (url) {
                return <UrlFavicon url={url} className="w-3.5 h-3.5" />;
            }
            return <BrandIcon brand="web" className="w-3.5 h-3.5" />;
        }

        // 4. File / Code / System Path → Real File Explorer FileIcon (material-file-icons)
        const resolvedFile = resolveBlockFilename(block);
        if (resolvedFile) {
            return <FileIcon filename={resolvedFile} isFolder={block.type === 'folder'} className="w-3.5 h-3.5" />;
        }

        // 5. Text / Markdown Section
        if (block.type === 'text') {
            return <span className="material-symbols-outlined text-[14px] text-sky-400 opacity-90">article</span>;
        }

        // 5. Shoppee Electronic Component
        const isShoppee = (block.type as any) === 'shoppee-product' || block.metadata?.source === 'shoppee' || (block as any).source === 'shoppee' || styles.brand === 'shoppee';

    if (isShoppee) {
            const imgUrl = block.metadata?.image || block.metadata?.thumbnail;
            return (
                <div className="w-5 h-5 rounded-md overflow-hidden bg-app shrink-0 shadow-sm flex items-center justify-center border-none">
                    {imgUrl ? (
                        <img 
                            src={imgUrl} 
                            alt="component" 
                            className="w-full h-full object-contain p-0.5" 
                            onError={(e) => {
                                (e.target as HTMLImageElement).style.display = 'none';
                            }}
                        />
                    ) : (
                        <span className="material-symbols-outlined text-[13px] text-sky-400">memory</span>
                    )}
                </div>
            );
        }

        // 6. Chat / Quote
        if (block.type === 'chat' || styles.brand === 'chat' || label.includes('QUOTE')) {
            return <span className="material-symbols-outlined text-[14px] text-indigo-400 opacity-90">format_quote</span>;
        }

        // 7. Code Snippet
        if (block.type === 'code' || styles.brand === 'code' || label.includes('SNIPPET') || label.includes('CODE')) {
            return <BrandIcon brand="code" className="w-3.5 h-3.5" />;
        }

        // 8. Slash Commands
        if (block.type as any === 'command') {
            return <span className="material-symbols-outlined text-[14px] opacity-90" style={{ color: styles.color }}>{block.metadata?.icon || 'terminal'}</span>;
        }

        if (block.type === 'mcad-part' || styles.brand === 'mcad-part') {
            return <span className="material-symbols-outlined text-[14px] text-[#38BDF8] opacity-90">view_in_ar</span>;
        }

        if (styles.brand) {
            return <BrandIcon brand={styles.brand} className="w-3.5 h-3.5" />;
        }

        // 9. Fallback
        const typeMap: Record<string, string> = {
            code: 'code',
            selection: 'selection',
            link: 'web',
            terminal: 'terminal',
            chat: 'chat'
        };
        return <BrandIcon brand={typeMap[block.type] || 'code'} className="w-3.5 h-3.5" />;
    };

    const isShoppee = (block.type as any) === 'shoppee-product' || block.metadata?.source === 'shoppee' || (block as any).source === 'shoppee' || styles.brand === 'shoppee';
    const isImage = block.type === 'image';

    const handleImageClick = (e: React.MouseEvent) => {
        if (isImage) {
            e.stopPropagation();
            if (onClick) {
                onClick(e);
                return;
            }
            const finalSrc = resolveImageBlockSrc(block) || '';
            window.dispatchEvent(new CustomEvent('app-open-image-preview', {
                detail: { src: finalSrc, label: displayLabel }
            }));
        } else if (onClick) {
            onClick(e);
        }
    };

    if (variant === 'inline') {
        return (
            <span 
                contentEditable={false}
                data-token-block="true"
                onClick={isImage ? handleImageClick : undefined}
                className={`inline align-baseline border-0 bg-transparent shadow-none p-0 h-auto ${isImage ? 'cursor-pointer hover:opacity-85 select-none' : 'select-text cursor-text'}`}
                style={{ color: styles.color || '#38BDF8' }}
            >
                <span className={`inline-flex items-center justify-center align-[-0.12em] mr-1 shrink-0 ${isImage ? '' : 'select-none pointer-events-none'}`}>
                    {renderIcon()}
                </span>
                <span className="font-sans font-medium text-[13px] leading-[inherit]">
                    {displayLabel}
                </span>
            </span>
        );
    }

    return (
        <span 
            onClick={isImage ? handleImageClick : onClick}
            contentEditable={false}
            data-token-block="true"
            className={`
                group relative inline-flex items-center gap-1 px-1 py-0.5 h-[26px]
                bg-transparent text-[#E2E8F0]
                select-none ${(onClick || isImage) ? 'cursor-pointer hover:opacity-85' : 'cursor-default'}
                transition-all duration-150
                shrink-0 border-0 shadow-none align-middle
            `}
        >
            {/* 1. Icon (Modern/Branded) */}
            <span className="inline-flex items-center justify-center shrink-0">
                {renderIcon()}
            </span>

            {/* 2. Text Content (Just name and icon, no bg card) */}
            <span 
                className={`text-[13px] font-sans font-medium tracking-normal truncate px-0.5 normal-case ${
                    isShoppee ? 'max-w-[260px]' : 'max-w-[320px]'
                }`}
                style={{ color: styles.color || '#38BDF8' }}
            >
                {displayLabel}
            </span>

            {/* 3. Close Trigger */}
            {onRemove && (
                <button 
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        onRemove();
                    }}
                    className="flex items-center justify-center w-3.5 h-3.5 rounded-full hover:bg-bg-hover text-icon-muted hover:text-text-primary transition-colors ml-0.5 border-0 bg-transparent cursor-pointer shrink-0"
                    title="Remove"
                >
                    <svg viewBox="0 0 24 24" className="w-2.5 h-2.5 fill-none stroke-current stroke-[3px]">
                        <path d="M18 6L6 18M6 6l12 12" />
                    </svg>
                </button>
            )}
        </span>
    );
};

export default InputToken;
