import React, { useState } from 'react';
import { ChatMessage } from '../../../types';
import { isCompactionCheckpointMessage, SUMMARY_PREFIX } from '../../../services/agents/core/MemoryManager';

interface CompactionCheckpointNoticeProps {
    message: ChatMessage;
}

export const isCompactionCheckpoint = (message: ChatMessage): boolean =>
    isCompactionCheckpointMessage(message);

export const CompactionCheckpointNotice: React.FC<CompactionCheckpointNoticeProps> = ({ message }) => {
    const [expanded, setExpanded] = useState(false);
    const meta = message.compactionMeta;
    const archivedCount = meta?.archivedMessageCount ?? 0;
    const savedTokens =
        meta?.originalTokens && meta?.compressedTokens && meta.originalTokens > meta.compressedTokens
            ? meta.originalTokens - meta.compressedTokens
            : 0;

    const previewBody = (message.text || '')
        .replace(SUMMARY_PREFIX, '')
        .replace(/<\/?compressed_context>/gi, '')
        .trim();

    const labelParts = ['Context compacted'];
    if (archivedCount > 0) labelParts.push(`${archivedCount} archived`);
    if (savedTokens > 0) labelParts.push(`-${Math.round(savedTokens / 1000)}k tok`);

    return (
        <div className="my-2 px-1 select-none">
            <button
                type="button"
                onClick={() => setExpanded(v => !v)}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-card hover:bg-card-hover border-0 shadow-card transition-colors text-left"
            >
                <div className="flex items-center gap-2 min-w-0">
                    <span className="material-symbols-outlined text-[15px] text-icon-muted shrink-0">
                        inventory_2
                    </span>
                    <span className="text-[11px] font-medium text-text-secondary truncate">
                        {labelParts.join(' · ')}
                    </span>
                </div>
                <span className="material-symbols-outlined text-[15px] text-icon-muted shrink-0">
                    {expanded ? 'expand_less' : 'expand_more'}
                </span>
            </button>

            {expanded && (
                <div className="mt-1.5 px-3 py-2.5 rounded-xl bg-panel border-0 shadow-card text-[11px] font-mono text-text-secondary whitespace-pre-wrap break-words select-text leading-[1.55] max-h-64 overflow-y-auto custom-scrollbar">
                    {meta?.archivePath && (
                        <div className="mb-2 text-[10px] text-text-tertiary">
                            Archive: {meta.archivePath}
                        </div>
                    )}
                    {previewBody || 'Summary checkpoint active.'}
                </div>
            )}
        </div>
    );
};
