import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ContentBlock } from '../../utils/tokenization';
import { MermaidDiagram } from '../Markdown/MermaidDiagram';
import { summarizeContentForTag } from '../../utils/tagSummarizer';
import { resolveImageBlockSrc, resolveLocalSrc } from './structured/resolveLocalSrc';

const isImageBlock = (b: ContentBlock): boolean => {
    if (!b) return false;
    if (b.type === 'image') return true;
    if (b.metadata?.mimeType?.startsWith('image/')) return true;
    const name = (b.metadata?.path || b.metadata?.fileName || b.label || '').toLowerCase();
    return /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(name);
};

interface TokenModalProps {
    block: ContentBlock;
    isOpen: boolean;
    onClose: () => void;
    onSave: (newContent: string) => void;
}

export const TokenModal: React.FC<TokenModalProps> = ({ block, isOpen, onClose, onSave }) => {
    const isImage = isImageBlock(block);
    const rawText = block.metadata?.fullContent || block.content || '';
    const [content, setContent] = useState(() => (isImage ? '' : rawText));

    // Auto-detect Mermaid for preview (guarded against massive strings and image blocks)
    const isMermaid = !isImage && rawText.length < 50000 && /^(graph|flowchart|sequenceDiagram|stateDiagram|classDiagram|pie|gantt|erDiagram|journey|c4Context|mindmap|timeline)/i.test((rawText || '').trim());

    useEffect(() => {
        if (!isImage) {
            setContent(block.metadata?.fullContent || block.content || '');
        }
    }, [block.content, block.type, block.label, block.metadata, isOpen, isImage]);

    if (!isOpen) return null;

    const getModalMeta = () => {
        const type = block.type;
        const label = (block.label || '').toUpperCase();
        if (isImage || type === 'image') return { title: 'Image Preview', icon: 'image', color: 'text-emerald-400' };
        if (type === 'ui-error') return { title: 'UI Healing Diagnostics', icon: 'healing', color: 'text-rose-400' };
        if (type === 'html' || type === 'ui-element' || (type as string) === 'arc-ui' || label.includes('ARC-UI') || label.includes('UI DEMO') || label.includes('UI COMPONENT')) {
            return { title: 'Generative UI Component', icon: 'widgets', color: 'text-[#38BDF8]' };
        }
        if (type === 'table' || label.includes('TABLE')) return { title: 'Data Table', icon: 'table_chart', color: 'text-sky-400' };
        if (type === 'mermaid' || label.includes('MERMAID') || label.includes('DIAGRAM')) return { title: 'Architecture Diagram', icon: 'account_tree', color: 'text-violet-400' };
        if (type === 'viz' || label.includes('VIZ') || label.includes('TELEMETRY')) return { title: 'Signal Telemetry', icon: 'timeline', color: 'text-amber-400' };
        if (type === 'chart' || label.includes('CHART')) return { title: 'Quantitative Metric Chart', icon: 'bar_chart', color: 'text-emerald-400' };
        if (type === 'katex' || label.includes('FORMULA') || label.includes('MATH')) return { title: 'Formula / Math Expression', icon: 'functions', color: 'text-indigo-400' };
        if (type === 'circuit-component') return { title: 'Circuit Component', icon: 'developer_board', color: 'text-blue-400' };
        if (type === 'circuit-connection') return { title: 'Circuit Connection', icon: 'cable', color: 'text-emerald-400' };
        if (type === 'mcad-part') return { title: 'CAD Part', icon: 'view_in_ar', color: 'text-sky-400' };
        if (type === 'youtube') return { title: 'YouTube Video Link', icon: 'smart_display', color: 'text-red-500' };
        if (type === 'link') return { title: 'Website Link', icon: 'public', color: 'text-sky-400' };
        if (type === 'image') return { title: 'Image Preview', icon: 'image', color: 'text-emerald-400' };
        if (type === 'code' || label.includes('SNIPPET')) return { title: 'Code Snippet', icon: 'code', color: 'text-blue-400' };
        if (type === 'selection') return { title: 'Selection Excerpt', icon: 'select_all', color: 'text-indigo-400' };
        return { title: 'Text Content', icon: 'article', color: 'text-text-secondary' };
    };

    const metaInfo = getModalMeta();

    return createPortal(
        <div className="fixed inset-0 z-[100060] flex items-center justify-center p-4 sm:p-6 lg:p-10 animate-in fade-in duration-200">
            {/* Backdrop: Solid dark overlay with soft blur */}
            <div className="absolute inset-0 bg-black/75 backdrop-blur-sm" onClick={onClose} />
            
            {/* Modal Container: 100% Solid Opaque Dark Surface, Borderless, Floating Elevation */}
            <div 
                className="relative z-10 w-full max-w-3xl max-h-[80vh] h-[60vh] flex flex-col rounded-2xl border-0 shadow-2xl shadow-black/90 bg-card overflow-hidden animate-in zoom-in-95 duration-200 select-none"
                onKeyDown={(e) => e.stopPropagation()}
            >
                {/* Header: 100% Solid Opaque #181D26 Surface (Never transparent) */}
                <div className="flex items-center justify-between px-6 py-4 border-b border-border-dim bg-card shrink-0">
                    <div className="flex items-center gap-3 min-w-0">
                        <span className={`material-symbols-outlined text-[22px] shrink-0 ${metaInfo.color}`}>
                            {metaInfo.icon}
                        </span>
                        <div className="flex flex-col min-w-0">
                            <h3 className="text-xs font-semibold text-text-primary tracking-tight truncate max-w-[440px]">{block.label || metaInfo.title}</h3>
                            <div className="flex items-center gap-2 mt-0.5 text-[11px] font-medium text-slate-400">
                                {block.metadata?.source && (
                                    <span className="uppercase font-sans">SRC: {block.metadata.source}</span>
                                )}
                                {block.metadata?.page !== undefined && (
                                    <span className="font-sans">
                                        {block.metadata?.source ? '• ' : ''}PAGE {block.metadata.page}
                                    </span>
                                )}
                                {block.metadata?.startLine !== undefined && block.metadata?.endLine !== undefined && (
                                    <span className="font-sans">
                                        {block.metadata?.source ? '• ' : ''}L{block.metadata.startLine}-{block.metadata.endLine}
                                    </span>
                                )}
                                {block.type === 'code' && block.metadata?.language && (
                                    <span className="uppercase font-sans">
                                        {(block.metadata?.source || block.metadata?.startLine) ? '• ' : ''}{block.metadata.language}
                                    </span>
                                )}
                            </div>
                        </div>
                    </div>
                    <button
                        onClick={onClose}
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-text-secondary hover:text-text-primary bg-elevated hover:bg-elevated-hover transition-colors shrink-0"
                        title="Close (Esc)"
                    >
                        <span className="material-symbols-outlined text-[16px]">close</span>
                    </button>
                </div>

                {/* Content Area: Solid Opaque #12151D Surface */}
                {isImage ? (
                    <div className="flex-1 overflow-auto flex items-center justify-center bg-panel p-6">
                        {(() => {
                            const modalSrc = resolveImageBlockSrc(block) || resolveLocalSrc(block.metadata?.path || block.content || '');
                            return modalSrc ? (
                                <img 
                                    src={modalSrc}
                                    alt={block.label || 'Image Preview'} 
                                    className="max-w-full max-h-full object-contain rounded-xl shadow-2xl border-0"
                                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0.2'; }}
                                />
                            ) : (
                                <span className="material-symbols-outlined text-[42px] text-slate-500">image</span>
                            );
                        })()}
                    </div>
                ) : (
                    <div className="flex-1 overflow-hidden flex bg-panel select-text">
                        {/* 1. Editor / View Pane */}
                        <div className="flex-1 overflow-hidden p-6">
                            <textarea
                                value={content.length > 500000 ? content.slice(0, 500000) + '\n\n[Display truncated: content exceeds 500,000 characters]' : content}
                                onChange={(e) => {
                                    const newVal = e.target.value;
                                    setContent(newVal);
                                    onSave(newVal); // Real-time update
                                }}
                                className="w-full h-full bg-transparent border-0 p-0 font-mono text-xs leading-relaxed text-text-primary focus:outline-none resize-none custom-scrollbar"
                                placeholder="Paste or type your content here..."
                                spellCheck={false}
                                autoFocus
                            />
                        </div>

                        {/* 2. Live Preview Pane (Conditional for Mermaid) */}
                        {isMermaid && (
                            <div className="flex-1 overflow-hidden bg-panel flex flex-col border-l border-border-dim">
                                <div className="px-6 py-3 bg-card flex items-center gap-2 border-b border-white/5">
                                    <span className="material-symbols-outlined text-[14px] text-purple-400">visibility</span>
                                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Live Diagram Preview</span>
                                </div>
                                <div className="flex-1 overflow-auto p-4 flex items-center justify-center">
                                    <MermaidDiagram 
                                        chart={content} 
                                        className="!bg-transparent !border-none !shadow-none !m-0 !w-full"
                                    />
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>,
        document.body
    );
};
export default TokenModal;
