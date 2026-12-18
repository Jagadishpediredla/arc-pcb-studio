import { MemoryMorphIcon } from '../Common/MemoryMorphIcon';
/**
 * ChatNode.tsx - High-End Modular Rendering for Agentic Chat
 */

import React, { useState, useRef, useEffect, useMemo, memo, useSyncExternalStore, useCallback } from 'react';
import { ChatMessage, AgentStep } from '../../types';
import { AttachmentChip } from './AttachmentChip';
import { copyToClipboard } from '../../utils/clipboard';
import { TOOL_STYLES } from './ProgressStepList';
import { UsageStats } from './UsageStats';
import { StreamBuffer } from '../../hooks/useTokenBuffer';
import { parseStreamedText } from '../../utils/streamParser';
import { ContentBlock } from '../../utils/tokenization';
import { TokenModal } from './TokenModal';
import { SpecialistIntercom } from './SpecialistIntercom';

// Sub-modules
import { ChatNodeProps, TurnModifiedFile } from './node/ChatNodeTypes';
import { parseHardwareStep } from './node/ChatHardwareHelpers';
import { ChatUserMessage } from './node/ChatUserMessage';
import { ChatTurnModifiedFiles } from './node/ChatTurnModifiedFiles';
import { useTurnModifiedFiles } from './node/useTurnModifiedFiles';
import { ChatModelContent } from './node/ChatModelContent';
import { AskArcPopup } from './node/AskArcPopup';
import { useChatSelection } from './node/useChatSelection';
import { isSystemNotificationMessage, SystemNotificationNotice } from './node/SystemNotificationNotice';
import { isCompactionCheckpoint, CompactionCheckpointNotice } from './node/CompactionCheckpointNotice';
import { deriveChatActivityLabel } from './node/chatActivityLabel';
import { StreamingActivityBar } from './node/StreamingActivityBar';
import { subAgentDraftManager, SubAgentDraft } from '../../services/agents/orchestration/SubAgentDraftManager';

// Re-exports for consumers
export * from './node/ChatNodeTypes';
export * from './node/ChatHardwareHelpers';
export * from './node/TurnDiffBlock';
export * from './node/ChatToolExecutionNodes';

const EMPTY_STREAM_PARTS: any[] = [];

export const ChatNode: React.FC<ChatNodeProps> = memo(({
    message,
    isLast,
    isTurnActive,
    streamBuffer,
    onApplyCode,
    onRetry,
    onContinue,
    onDelete,
    onRestore,
    onUpdateMessage,
    onEdit,
    onRemoveAttachment,
    isEditable,
    sidebarId
}) => {
    const isSystemNotification = isSystemNotificationMessage(message);
    const isUser = message.role === 'user' && !isSystemNotification;
    const isTool = message.role === 'function';
    const isModel = message.role === 'model';
    const isActivelyStreaming = Boolean(isTurnActive && message.isStreaming && !message.isInterrupted && !message.isError);
    const isActivelyRunning = isTurnActive && (isActivelyStreaming || message.steps?.some(step => step.status === 'running'));

    const [isUsageExpanded, setIsUsageExpanded] = useState(false);
    const [activeBlock, setActiveBlock] = useState<{ block: ContentBlock; index: number } | null>(null);
    const [copied, setCopied] = useState(false);
    const isFirstRender = useRef(true);

    const { selection, handleMouseUp, handleAskArc, handleCopySelection } = useChatSelection(
        message.id,
        message.role,
        sidebarId
    );

    useEffect(() => {
        isFirstRender.current = false;
        ensureChatNodeStylesInjected();
    }, []);

    const isSystemMessage = (message.role as string) === 'system' || (message.role === 'model' && message.text?.startsWith('⏹️'));

    const specialistDelegations = useMemo(() => {
        const delegations: { id: string; name: string }[] = [];
        const allSteps: AgentStep[] = [...(message.steps || [])];
        if (message.parts) {
            message.parts.forEach((part: any) => {
                if (part.type === 'tool_group' && part.steps) {
                    allSteps.push(...part.steps);
                }
            });
        }
        allSteps.forEach(step => {
            const toolName = (step.tool || step.title || '').trim().toLowerCase();
            if (['call_specialist_agent', 'cloud_knowledge_agent', 'data_agent', 'shoppee_search', 'shoppee_process_bom'].includes(toolName)) {
                const id = step.details?.invocation_id || step.id || `del-${step.timestamp || Math.random()}`;
                let specialistName = 'SPECIALIST';
                if (toolName === 'call_specialist_agent') {
                    specialistName = step.details?.args?.specialist || 'AGENT';
                } else if (toolName === 'cloud_knowledge_agent') {
                    specialistName = 'DATACORE';
                } else if (toolName.startsWith('shoppee')) {
                    specialistName = 'SHOPPEE';
                }
                if (!delegations.some(d => d.id === id)) {
                    delegations.push({ id, name: specialistName });
                }
            }
        });
        return delegations;
    }, [message.id, message.steps, message.parts]);

    const subscribeStreamBuffer = useCallback(
        (callback: () => void) => {
            if (!isActivelyStreaming || !streamBuffer) return () => {};
            return streamBuffer.subscribe(callback);
        },
        [isActivelyStreaming, streamBuffer]
    );
    const getStreamSnapshot = useCallback(
        () => (isActivelyStreaming && streamBuffer ? streamBuffer.getSnapshot() : EMPTY_STREAM_PARTS),
        [isActivelyStreaming, streamBuffer]
    );
    const getServerStreamSnapshot = useCallback(() => EMPTY_STREAM_PARTS, []);

    const streamedParts = useSyncExternalStore(
        subscribeStreamBuffer,
        getStreamSnapshot,
        getServerStreamSnapshot
    );

    const [elapsedSec, setElapsedSec] = useState<number>(0);
    useEffect(() => {
        if (!isActivelyStreaming) {
            setElapsedSec(0);
            return;
        }
        const start = Date.now();
        const interval = setInterval(() => {
            setElapsedSec(Math.floor((Date.now() - start) / 1000));
        }, 1000);
        return () => clearInterval(interval);
    }, [isActivelyStreaming]);

    const workedForText = useMemo(() => {
        const durMs = message.durationMs || (message.usage as any)?.totalLatencyMs;
        if (!durMs || durMs <= 0) return '';
        const totalSec = Math.max(1, Math.round(durMs / 1000));
        if (totalSec >= 60) {
            const mins = Math.floor(totalSec / 60);
            const secs = totalSec % 60;
            return secs > 0 ? `Worked for ${mins}m ${secs}s` : `Worked for ${mins}m`;
        }
        return `Worked for ${totalSec}s`;
    }, [message.durationMs, message.usage]);

    const [activeSubAgentDraft, setActiveSubAgentDraft] = useState<SubAgentDraft | undefined>(() =>
        isActivelyStreaming ? subAgentDraftManager.getActiveRunningDraft() : undefined
    );
    useEffect(() => {
        if (!isActivelyStreaming) {
            setActiveSubAgentDraft(undefined);
            return;
        }
        setActiveSubAgentDraft(subAgentDraftManager.getActiveRunningDraft());
        return subAgentDraftManager.subscribe(() => {
            setActiveSubAgentDraft(subAgentDraftManager.getActiveRunningDraft());
        });
    }, [isActivelyStreaming]);

    const activeActionTitle = useMemo(
        () =>
            deriveChatActivityLabel({
                isActivelyStreaming,
                messageSteps: message.steps,
                messageParts: message.parts,
                activeSubAgentDraft,
            }),
        [isActivelyStreaming, message.steps, message.parts, activeSubAgentDraft]
    );

    const streamedText = useMemo(
        () => streamedParts.map(part => part.content).join(''),
        [streamedParts]
    );

    const partsText = useMemo(() => {
        if (!message.parts || message.parts.length === 0) return '';
        return message.parts
            .filter((p: any) => p.type === 'text' && p.content)
            .map((p: any) => p.content)
            .join('\n\n');
    }, [message.parts]);

    const partsThought = useMemo(() => {
        if (!message.parts || message.parts.length === 0) return '';
        return message.parts
            .filter((p: any) => p.type === 'thought' && p.content)
            .map((p: any) => p.content)
            .join('\n\n');
    }, [message.parts]);

    const rawText = (isActivelyStreaming && streamBuffer && streamedText) ? streamedText : (message.text || partsText || '');
    const useDirectStreamingSegments = isActivelyStreaming && !!streamBuffer && streamedParts.length > 0;

    const streamingSegments = useMemo(() => {
        if (!isActivelyStreaming || !streamBuffer || streamedParts.length === 0) return [];
        return streamedParts.map((part) => {
            if (part.type === 'phase') {
                return { type: 'phase' as const, name: part.content, isFinished: false };
            }
            return { type: part.type as 'text' | 'thought', content: part.content, isFinished: false };
        });
    }, [isActivelyStreaming, streamBuffer, streamedParts]);

    const { segments, thought, content } = useMemo(() =>
        useDirectStreamingSegments
            ? { segments: [], thought: '', content: rawText }
            : isModel && rawText
            ? parseStreamedText(rawText)
            : { segments: [], thought: '', content: rawText }
        , [rawText, isModel, useDirectStreamingSegments]);

    const displayThought = isActivelyStreaming && streamedParts.some(p => p.type === 'thought')
        ? streamedParts.filter(p => p.type === 'thought').map(p => p.content).join('')
        : (thought || message.thought || partsThought || '');

    const modeChanges = useMemo(() => {
        if (!message.steps) return [];
        return message.steps.filter(s => s.type === 'mode_change');
    }, [message.steps]);

    const { modifiedFiles, totalAdded, totalRemoved } = useTurnModifiedFiles(message);

    const hardwareSummary = useMemo(() => {
        const allSteps: any[] = [];
        if (Array.isArray(message.steps)) allSteps.push(...message.steps);
        if (Array.isArray(message.parts)) {
            message.parts.forEach((part: any) => {
                if (part.type === 'tool_group' && Array.isArray(part.steps)) {
                    allSteps.push(...part.steps);
                }
            });
        }

        const hwSteps = allSteps.filter((s: any) => {
            const toolName = String(s.tool || s.title || '').toLowerCase();
            return s.type === 'build' || 
                   s.type === 'upload' || 
                   toolName.includes('compile') || 
                   toolName.includes('upload') || 
                   toolName.includes('arduino_sketch') ||
                   (s.type === 'tool' && (s.tool === 'compile_sketch' || s.tool === 'upload_sketch' || s.tool === 'compile_arduino_sketch' || s.tool === 'upload_arduino_sketch'));
        });

        if (hwSteps.length === 0) return null;
        const bestStep = hwSteps.slice().reverse().find(s => s.details?.result || s.details?.log) || hwSteps.slice().reverse()[0];
        return parseHardwareStep(bestStep);
    }, [message.steps, message.parts]);

    const handleTagBlock = (type: string, blockContent: string, label: string, metadata: any = {}) => {
        window.dispatchEvent(new CustomEvent('mention-to-ai', {
            detail: {
                type,
                content: blockContent.trim(),
                label,
                target: sidebarId,
                metadata: {
                    ...metadata,
                    messageId: message.id,
                    role: message.role,
                    source: 'chat'
                }
            }
        }));
    };

    const handleCopy = async () => {
        try {
            const parts: string[] = [];
            if (message.parts && message.parts.length > 0) {
                const sorted = [...message.parts].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
                for (const part of sorted) {
                    if (part.type === 'tool_group') {
                        for (const step of (part as any).steps || []) {
                            const toolName = step.tool || step.title || 'tool';
                            const args = step.details?.args ? ` ${JSON.stringify(step.details.args)}` : '';
                            parts.push(`[Tool: ${toolName}${args}]`);
                        }
                    } else if (part.type === 'text' && (part as any).content) {
                        parts.push((part as any).content);
                    }
                }
            }

            const hasText = parts.some(p => !p.startsWith('[Tool:'));
            if (!hasText && (content || message.text)) {
                parts.push(content || message.text || '');
            }

            await copyToClipboard(parts.join('\n\n'));
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch (err) {}
    };

    const handleSaveBlock = (newContent: string) => {
        if (activeBlock && onUpdateMessage) {
            onUpdateMessage(message.id, newContent);
        }
        setActiveBlock(null);
    };

    const [currentTimeTick, setCurrentTimeTick] = useState(() => Date.now());
    const needsRelativeTimeTick = Boolean(
        !isUser &&
        message.timestamp &&
        Date.now() - message.timestamp < 15 * 60000
    );
    useEffect(() => {
        if (!needsRelativeTimeTick) return;
        return subscribeSharedChatTimeTick(setCurrentTimeTick);
    }, [needsRelativeTimeTick]);

    const formattedUserTime = useMemo(() => {
        try {
            const ts = message.timestamp || Date.now();
            return formatChatTimestamp(ts, currentTimeTick);
        } catch {
            return '';
        }
    }, [message.timestamp, currentTimeTick]);

    const formattedModelTime = useMemo(() => {
        const ts = message.timestamp;
        if (!ts) return '';
        try {
            const diffMs = Math.max(0, currentTimeTick - ts);
            const diffMinutes = Math.floor(diffMs / 60000);

            if (diffMinutes < 1) {
                return 'Just now';
            } else if (diffMinutes < 15) {
                return diffMinutes === 1 ? '1 minute ago' : `${diffMinutes} minutes ago`;
            } else {
                return formatChatTimestamp(ts, currentTimeTick);
            }
        } catch {
            return '';
        }
    }, [message.timestamp, currentTimeTick]);

    const hasContent = !!(message.text || message.thought || (message.parts && message.parts.length > 0) || (message.attachments && message.attachments.length > 0));

    if (message.isError && !hasContent) {
        const errText = (message.text || '').replace(/^Request failed:\s*/i, '');
        return (
            <div className="flex items-center gap-1.5 ml-1 mt-px animate-in fade-in duration-300">
                <span className="text-amber-500/40 text-[10px] leading-tight italic truncate max-w-[150px]">{errText || 'Failed'}</span>
                {onRetry && (
                    <button
                        onClick={onRetry}
                        className="w-4 h-4 flex items-center justify-center rounded-md text-amber-500/50 hover:text-amber-400 hover:bg-amber-500/10 transition-colors active:scale-95"
                    >
                        <span className="material-symbols-outlined text-[12px]">refresh</span>
                    </button>
                )}
            </div>
        );
    }

    if (isCompactionCheckpoint(message)) {
        return <CompactionCheckpointNotice message={message} />;
    }

    if (isSystemNotification) {
        return <SystemNotificationNotice message={message} />;
    }

    if (isSystemMessage) {
        const text = message.text || '';
        let icon = 'info';
        let colorClass = 'text-gray-500';
        if (text.includes('stopped')) { icon = 'stop_circle'; colorClass = 'text-gray-500'; }
        else if (text.includes('Timed Out') || text.includes('did not respond')) { icon = 'schedule'; colorClass = 'text-amber-500/70'; }
        else if (text.includes('Offline')) { icon = 'wifi_off'; colorClass = 'text-gray-500'; }
        else if (text.includes('❌') || text.includes('error')) { icon = 'error_outline'; colorClass = 'text-red-400/70'; }

        const cleanText = text
            .replace(/\*\*/g, '')
            .replace(/[⏹️⚠️❌]/g, '')
            .replace(/^\s*/, '')
            .trim();

        return (
            <div className="flex items-center gap-2 px-4 py-1.5 mb-2 text-[11px] select-none opacity-60">
                <span className={`material-symbols-outlined text-sm ${colorClass}`}>{icon}</span>
                <span className={`${colorClass} leading-relaxed`}>{cleanText}</span>
            </div>
        );
    }

    return (
        <div 
            className={`group ${isFirstRender.current ? 'animate-in fade-in slide-in-from-bottom-2 duration-300' : ''} text-xs px-0 ${message.isError ? 'mb-0' : 'mb-2'} min-w-0 outline-none`} 
            onMouseUp={handleMouseUp}
        >

            {/* SEND TO ARC FLOATING BUTTON */}
            <AskArcPopup
                selection={selection}
                onAskArc={handleAskArc}
                onCopySelection={handleCopySelection}
            />

            {/* User Message Rendering */}
            {isUser && (
                <ChatUserMessage
                    message={message}
                    isLast={isLast}
                    formattedUserTime={formattedUserTime}
                    onRestore={onRestore}
                    onRetry={onRetry}
                    onTagBlock={handleTagBlock}
                    onSelectBlock={(block, index) => setActiveBlock({ block, index })}
                    sidebarId={sidebarId}
                />
            )}

            {/* Model / Tool Message Rendering */}
            {!isUser && (
                isTool ||
                content ||
                displayThought ||
                (isModel && isActivelyStreaming) ||
                (message.parts && message.parts.length > 0) ||
                (message.steps && message.steps.length > 0) ||
                (message.attachments && message.attachments.length > 0) ||
                message.isError
            ) && (
                <div className="w-full min-w-0">
                    <div className={`relative transition-colors duration-300 overflow-visible outline-none ${
                        message.isError
                            ? 'w-full min-w-0 bg-transparent border-none px-1 py-0 shadow-none rounded-lg'
                            : isTool
                            ? 'w-full min-w-0 px-4 py-1 select-text cursor-text bg-transparent border-0 rounded-lg'
                            : (isModel && isActivelyStreaming && !content && !displayThought && (!message.parts || message.parts.length === 0))
                            ? 'w-full min-w-0 px-2 py-1 bg-transparent border-0 rounded-lg'
                            : 'w-full min-w-0 px-2 py-1 bg-transparent border-0 shadow-none select-text cursor-text rounded-lg'
                    }`}>

                        {/* Mode Change Status Chips */}
                        {modeChanges.length > 0 && (
                            <div className="my-2 flex flex-col gap-1.5">
                                {modeChanges.map((mc, idx) => (
                                    <div key={mc.id} className={`flex items-center gap-2.5 px-3 py-1.5 rounded-lg bg-card border-0 shadow-sm relative overflow-hidden group/mode ${idx === modeChanges.length - 1 ? 'animate-slide-in-static' : ''}`}>
                                        <div className="flex items-center justify-center w-5 h-5 rounded-md bg-elevated text-violet-400 border-0 shrink-0">
                                            <span className="material-symbols-outlined text-[14px]">bolt</span>
                                        </div>
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span className="text-[10px] uppercase tracking-[0.1em] text-violet-300/80 font-bold whitespace-nowrap">Agent</span>
                                            <div className="h-3 w-px bg-white/10" />
                                            <span className="text-[11px] font-medium text-white/90 truncate">
                                                Mode upgraded to <span className="text-violet-400 font-bold">{mc.details?.newMode}</span>
                                            </span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* Specialist Intercoms */}
                        {specialistDelegations.map((del) => (
                            <SpecialistIntercom 
                                key={del.id} 
                                parentInvocationId={del.id} 
                                specialistName={del.name} 
                            />
                        ))}

                        {/* Main Model Content */}
                        <ChatModelContent
                            message={message}
                            streamBuffer={streamBuffer}
                            streamedText={streamedText}
                            streamedParts={streamedParts}
                            content={content}
                            displayThought={displayThought}
                            streamingSegments={streamingSegments}
                            segments={segments}
                            onApplyCode={onApplyCode}
                            onContinue={onContinue}
                            onRetry={onRetry}
                        />

                        {/* Working counter & completion duration - Positioned at BOTTOM */}
                        {isModel && (
                            isActivelyStreaming ? (
                                <StreamingActivityBar
                                    mode="active"
                                    label={activeActionTitle || 'Thinking'}
                                    elapsedSec={elapsedSec}
                                />
                            ) : workedForText ? (
                                <StreamingActivityBar
                                    mode="completed"
                                    durationLabel={workedForText.replace(/^Worked for\s+/i, '').trim() || workedForText}
                                />
                            ) : null
                        )}

                        {/* Turn Summary Card: Files + Hardware */}
                        {!isActivelyStreaming && !message.isError && (
                            <ChatTurnModifiedFiles
                                modifiedFiles={modifiedFiles}
                                totalAdded={totalAdded}
                                totalRemoved={totalRemoved}
                                hardwareSummary={null}
                                commitId={message.commitId}
                            />
                        )}

                        {/* Attachments Section */}
                        {message.attachments && message.attachments.length > 0 && (
                            <div className="flex flex-wrap gap-2 mt-2">
                                {message.attachments.map((att) => (
                                    <AttachmentChip 
                                        key={att.id} 
                                        attachment={att} 
                                        onRemove={isEditable ? (id) => onRemoveAttachment?.(message.id, id) : undefined}
                                    />
                                ))}
                            </div>
                        )}

                        {/* Message Footer (Tokens/Usage + Actions) */}
                        {!isActivelyRunning && (
                            <div className={`${(message.isError || !content) ? 'mt-0' : 'mt-2 pt-1'} flex items-center justify-between transition-opacity duration-300 ${(message.isError || message.isInterrupted) ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                                <div className="flex-1 min-w-0">
                                    {isModel && message.usage && !message.isError && content && (
                                        <UsageStats 
                                            usage={message.usage} 
                                            isExpanded={isUsageExpanded}
                                            onToggle={() => setIsUsageExpanded(prev => !prev)}
                                        />
                                    )}
                                </div>
                                
                                <div className="flex items-center gap-2.5 ml-4 select-none">
                                    {formattedModelTime && (
                                        <span className="text-[11px] font-sans text-slate-400 select-none whitespace-nowrap">
                                            {formattedModelTime}
                                        </span>
                                    )}

                                    {content && isModel && !message.isError && (
                                        <button
                                            onClick={handleCopy}
                                            className={`p-1 rounded-md transition-colors flex items-center justify-center hover:bg-white/10 border-none cursor-pointer ${copied ? 'text-green-400 bg-green-500/10' : 'text-slate-400 hover:text-white'}`}
                                            data-tooltip="Copy"
                                            aria-label="Copy"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">
                                                {copied ? 'check' : 'content_copy'}
                                            </span>
                                        </button>
                                    )}

                                    {message.isInterrupted && onContinue && (
                                        <button
                                            onClick={onContinue}
                                            className="p-1 rounded-md text-amber-500/70 hover:text-amber-400 hover:bg-amber-500/10 transition-colors flex items-center justify-center border-none cursor-pointer"
                                            data-tooltip="Continue"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
                                        </button>
                                    )}

                                    {message.isError && onRetry && (
                                        <button
                                            onClick={onRetry}
                                            className="p-1 rounded-md text-amber-500/70 hover:text-amber-400 hover:bg-amber-500/10 transition-colors flex items-center justify-center border-none cursor-pointer"
                                            data-tooltip="Retry"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">refresh</span>
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* TOKEN MODAL */}
            {activeBlock && (
                <TokenModal 
                    isOpen={!!activeBlock}
                    block={activeBlock.block}
                    onClose={() => setActiveBlock(null)}
                    onSave={handleSaveBlock}
                />
            )}
        </div>
    );
}, (prev, next) => {
    if (prev.streamBuffer !== next.streamBuffer || prev.isTurnActive !== next.isTurnActive) return false;
    if (prev.isLast !== next.isLast || prev.sidebarId !== next.sidebarId) return false;
    if (prev.message === next.message) return true;
    return (
        prev.message.id === next.message.id &&
        prev.message.text === next.message.text &&
        prev.message.thought === next.message.thought &&
        prev.message.reasoning === next.message.reasoning &&
        prev.message.isStreaming === next.message.isStreaming &&
        prev.message.isInterrupted === next.message.isInterrupted &&
        prev.message.isError === next.message.isError &&
        prev.message.steps === next.message.steps &&
        prev.message.parts === next.message.parts &&
        prev.message.commitId === next.message.commitId
    );
});

function formatChatTimestamp(ts: number, now: number = Date.now()): string {
    const date = new Date(ts);
    if (isNaN(date.getTime())) return '';
    const diffMs = Math.max(0, now - ts);
    const isOlderThan24h = diffMs >= 24 * 60 * 60 * 1000;

    const timeStr = date.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
    });

    if (isOlderThan24h) {
        const day = date.getDate();
        const month = date.toLocaleDateString('en-US', { month: 'short' });
        return `${day} ${month} ${timeStr}`;
    }

    return timeStr;
}

const sharedTickListeners = new Set<(now: number) => void>();
let sharedTickInterval: ReturnType<typeof setInterval> | null = null;

function subscribeSharedChatTimeTick(cb: (now: number) => void): () => void {
    sharedTickListeners.add(cb);
    if (!sharedTickInterval && typeof window !== 'undefined') {
        sharedTickInterval = setInterval(() => {
            const now = Date.now();
            sharedTickListeners.forEach(fn => fn(now));
        }, 30000);
    }
    return () => {
        sharedTickListeners.delete(cb);
        if (sharedTickListeners.size === 0 && sharedTickInterval) {
            clearInterval(sharedTickInterval);
            sharedTickInterval = null;
        }
    };
}

let chatNodeStylesInjected = false;
function ensureChatNodeStylesInjected(): void {
    if (chatNodeStylesInjected || typeof document === 'undefined') return;
    chatNodeStylesInjected = true;
    if (document.getElementById('arc-chat-node-shared-styles')) return;
    const styleEl = document.createElement('style');
    styleEl.id = 'arc-chat-node-shared-styles';
    styleEl.textContent = `
        ${TOOL_STYLES}
        @keyframes aura-spin {
            from { transform: rotate(0deg); }
            to { transform: rotate(360deg); }
        }
        .animate-aura-spin {
            animation: aura-spin 2s linear infinite;
        }
        @keyframes aura-spin-reverse {
            from { transform: rotate(360deg); }
            to { transform: rotate(0deg); }
        }
        .animate-aura-spin-reverse {
            animation: aura-spin-reverse 1.5s linear infinite;
        }
        @keyframes slide-in-static {
            from { transform: translateX(-10px); opacity: 0; }
            to { transform: translateX(0); opacity: 1; }
        }
        .animate-slide-in-static {
            animation: slide-in-static 0.5s ease-out forwards;
        }
        @keyframes gentle-pulse {
            0%, 100% { opacity: 0.8; }
            50% { opacity: 0.35; }
        }
        .animate-gentle-pulse {
            animation: gentle-pulse 1.8s ease-in-out infinite;
        }
    `;
    document.head.appendChild(styleEl);
}

