import React, { useState } from 'react';
import { ContentBlock } from '../../../utils/tokenization';

interface ChatQueuedCommentsBarProps {
    queuedComments: Array<{ id: string; text: string; blocks?: ContentBlock[] }>;
    queueMode?: 'queue' | 'immediate';
    onDeleteComment: (id: string) => void;
    onEditComment: (id: string, newText: string) => void;
    onSendImmediateComment: (id: string) => void;
    onReorderComments?: (newOrder: Array<{ id: string; text: string; blocks?: ContentBlock[] }>) => void;
}

export const ChatQueuedCommentsBar: React.FC<ChatQueuedCommentsBarProps> = ({
    queuedComments,
    queueMode = 'queue',
    onDeleteComment,
    onEditComment,
    onSendImmediateComment,
    onReorderComments,
}) => {
    const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
    const [editingCommentText, setEditingCommentText] = useState<string>('');
    const [isQueueCollapsed, setIsQueueCollapsed] = useState<boolean>(() => {
        if (typeof localStorage === 'undefined') return false;
        return localStorage.getItem('arc_queue_collapsed') === 'true';
    });
    const [draggedCommentIdx, setDraggedCommentIdx] = useState<number | null>(null);

    const toggleQueueCollapse = () => {
        setIsQueueCollapsed(prev => {
            const next = !prev;
            try {
                localStorage.setItem('arc_queue_collapsed', String(next));
            } catch {}
            return next;
        });
    };

    const handleCommentDragStart = (e: React.DragEvent, idx: number) => {
        setDraggedCommentIdx(idx);
        e.dataTransfer.effectAllowed = 'move';
    };

    const handleCommentDragOver = (e: React.DragEvent, _idx: number) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
    };

    const handleCommentDrop = (e: React.DragEvent, targetIdx: number) => {
        e.preventDefault();
        if (draggedCommentIdx === null || draggedCommentIdx === targetIdx) return;
        const updated = [...queuedComments];
        const [moved] = updated.splice(draggedCommentIdx, 1);
        updated.splice(targetIdx, 0, moved);
        onReorderComments?.(updated);
        setDraggedCommentIdx(null);
    };

    if (queuedComments.length === 0) return null;

    return (
        <div className="w-full mb-2 z-[60] animate-in fade-in slide-in-from-bottom-2 duration-200">
            <div className="bg-card rounded-2xl shadow-2xl border-0 overflow-hidden flex flex-col">
                {/* Header */}
                <div 
                    onClick={toggleQueueCollapse}
                    className="px-4 py-2.5 flex items-center justify-between cursor-pointer select-none hover:bg-white/[0.02] transition-colors"
                >
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[13px] font-semibold text-white tracking-tight shrink-0">
                            Queued Messages
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-elevated text-text-secondary font-sans text-[11px] font-bold shrink-0">
                            {queuedComments.length}
                        </span>
                        <span className="text-[12px] text-slate-400 truncate">
                            {queueMode === 'immediate' ? 'Sends immediately on next step' : 'Sends after agent finishes working'}
                        </span>
                    </div>
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            toggleQueueCollapse();
                        }}
                        title={isQueueCollapsed ? "Expand queue" : "Collapse queue"}
                        className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-white transition-colors rounded-md border-0 bg-transparent cursor-pointer"
                    >
                        <span className="material-symbols-outlined text-[18px]">
                            {isQueueCollapsed ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
                        </span>
                    </button>
                </div>

                {/* List */}
                {!isQueueCollapsed && (
                    <div className="px-3 pb-3 pt-0.5 space-y-1.5 max-h-56 overflow-y-auto custom-scrollbar">
                        {queuedComments.map((comment, idx) => (
                            <div
                                key={comment.id}
                                draggable
                                onDragStart={(e) => handleCommentDragStart(e, idx)}
                                onDragOver={(e) => handleCommentDragOver(e, idx)}
                                onDrop={(e) => handleCommentDrop(e, idx)}
                                className={`group/item flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-panel hover:bg-card-hover transition-all border-0 ${
                                    draggedCommentIdx === idx ? 'opacity-40 scale-[0.98]' : 'opacity-100'
                                }`}
                            >
                                {/* Drag Handle */}
                                <div 
                                    title="Drag to rearrange" 
                                    className="cursor-grab active:cursor-grabbing text-slate-500 hover:text-slate-300 shrink-0 flex items-center select-none"
                                >
                                    <span className="material-symbols-outlined text-[16px]">drag_indicator</span>
                                </div>

                                {/* Text / Inline Editor */}
                                <div className="flex-1 min-w-0 flex items-center gap-2 overflow-hidden">
                                    {editingCommentId === comment.id ? (
                                        <div className="flex items-center gap-1.5 flex-1 min-w-0">
                                            <input
                                                autoFocus
                                                className="flex-1 min-w-0 bg-app text-text-primary text-[12.5px] px-2.5 py-1 rounded-lg border-0 outline-none focus:ring-1 focus:ring-primary/50"
                                                value={editingCommentText}
                                                onChange={(e) => setEditingCommentText(e.target.value)}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') {
                                                        if (e.isComposing || (e as any).keyCode === 229) return;
                                                        onEditComment(comment.id, editingCommentText);
                                                        setEditingCommentId(null);
                                                    } else if (e.key === 'Escape') {
                                                        setEditingCommentId(null);
                                                    }
                                                }}
                                            />
                                            <button
                                                onClick={() => {
                                                    onEditComment(comment.id, editingCommentText);
                                                    setEditingCommentId(null);
                                                }}
                                                title="Save edit"
                                                className="w-7 h-7 flex items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30 transition-colors border-0 cursor-pointer"
                                            >
                                                <span className="material-symbols-outlined text-[15px]">check</span>
                                            </button>
                                            <button
                                                onClick={() => setEditingCommentId(null)}
                                                title="Cancel"
                                                className="w-7 h-7 flex items-center justify-center rounded-lg bg-white/5 text-slate-400 hover:text-white transition-colors border-0 cursor-pointer"
                                            >
                                                <span className="material-symbols-outlined text-[15px]">close</span>
                                            </button>
                                        </div>
                                    ) : (
                                        <span 
                                            className="text-[12.5px] text-slate-200 truncate flex-1 min-w-0 leading-relaxed font-sans select-none"
                                            title={comment.text}
                                        >
                                            {comment.text}
                                        </span>
                                    )}

                                    {/* Context chips if any */}
                                    {comment.blocks && comment.blocks.length > 0 && editingCommentId !== comment.id && (
                                        <div className="flex items-center shrink-0 gap-1">
                                            {comment.blocks.map((block, bIdx) => (
                                                <div key={bIdx} className="flex items-center gap-0.5 px-1.5 py-0.5 bg-elevated rounded text-[9px] text-text-secondary">
                                                    <span className="material-symbols-outlined text-[10px]">
                                                        {block.type === 'file' ? 'description' : block.type === 'youtube' ? 'play_circle' : 'token'}
                                                    </span>
                                                    <span className="max-w-[60px] truncate">{block.label || block.metadata?.fileName || 'Context'}</span>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                {/* Action buttons on the right */}
                                {editingCommentId !== comment.id && (
                                    <div className="flex items-center gap-1 shrink-0">
                                        <button
                                            onClick={() => onSendImmediateComment(comment.id)}
                                            title="Send Immediately"
                                            className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors border-0 bg-transparent cursor-pointer"
                                        >
                                            <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                                        </button>
                                        <button
                                            onClick={() => {
                                                setEditingCommentId(comment.id);
                                                setEditingCommentText(comment.text);
                                            }}
                                            title="Edit"
                                            className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors border-0 bg-transparent cursor-pointer"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">edit</span>
                                        </button>
                                        <button
                                            onClick={() => onDeleteComment(comment.id)}
                                            title="Delete"
                                            className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors border-0 bg-transparent cursor-pointer"
                                        >
                                            <span className="material-symbols-outlined text-[16px]">delete</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};
