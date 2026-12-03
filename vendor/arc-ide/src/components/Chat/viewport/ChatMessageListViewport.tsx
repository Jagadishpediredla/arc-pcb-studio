import React from 'react';
import { ChatMessage } from '../../../types';
import { ChatNode } from '../ChatNode';
import { StreamingActivityBar } from '../node/StreamingActivityBar';
import { deriveChatActivityLabel } from '../node/chatActivityLabel';
import { subAgentDraftManager, SubAgentDraft } from '../../../services/agents/orchestration/SubAgentDraftManager';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { StreamBuffer } from '../../../hooks/useTokenBuffer';
import { UpcomingNextSteps } from '../structured/UpcomingNextSteps';
import { extractUpcomingSuggestions, pickLastEffectiveModelMessage } from '../../../utils/upcomingSuggestions';

export interface ChatMessageListViewportProps {
    sidebarId?: string;
    history: ChatMessage[];
    visibleWindowCount: number;
    activeSessionId?: string;
    streamBuffer: StreamBuffer;
    streamingMsgId?: string | null;
    isHeroEmptyState: boolean;
    arcIdeLogo: string;
    arcWordmark?: string;
    renderEmptyStateSuggestions: () => React.ReactNode;
    renderChatInputArea?: (isHero?: boolean) => React.ReactNode;
    isLoading: boolean;
    cloudRunStatus: string;
    displayStatus: string;
    hasVisibleStreamingMessage: boolean;
    onDeleteMessage: (id: any) => void | Promise<void>;
    onEditLastMessage: (id: string, text: string) => void;
    onApplyCode: (code: string, language?: any) => void;
    onRetry: (msg: ChatMessage) => void;
    onContinue: (msgId: string) => void;
    onRestore: (targetMessageId: any, commitId?: string) => void | Promise<void>;
    onUpdateMessage: (id: string, newText: string) => void;
    onSendMessage?: (text: string) => void | Promise<void>;
    enableUpcomingSuggestions?: boolean;
    messagesEndRef: React.RefObject<HTMLDivElement | null>;
}

export const ChatMessageListViewport: React.FC<ChatMessageListViewportProps> = React.memo(({
    sidebarId,
    history,
    visibleWindowCount,
    activeSessionId,
    streamBuffer,
    streamingMsgId,
    isHeroEmptyState,
    arcIdeLogo,
    arcWordmark,
    renderEmptyStateSuggestions,
    renderChatInputArea,
    isLoading,
    cloudRunStatus,
    displayStatus,
    hasVisibleStreamingMessage,
    onDeleteMessage,
    onEditLastMessage,
    onApplyCode,
    onRetry,
    onContinue,
    onRestore,
    onUpdateMessage,
    onSendMessage,
    enableUpcomingSuggestions = true,
    messagesEndRef
}) => {
    const total = history.length;
    const startIdx = total > visibleWindowCount ? Math.max(0, total - visibleWindowCount) : 0;
    const windowedSlice = startIdx > 0 ? history.slice(startIdx) : history;

    const activeStreamingId =
        (activeSessionId && chatSessionCache.getStreamingMsgId(activeSessionId)) ||
        streamingMsgId;

    const upcomingSuggestions = React.useMemo(() => {
        if (!enableUpcomingSuggestions || !onSendMessage) return [];
        if (isLoading || hasVisibleStreamingMessage) return [];
        const lastModelMsg = pickLastEffectiveModelMessage(history);
        return extractUpcomingSuggestions(lastModelMsg);
    }, [enableUpcomingSuggestions, onSendMessage, isLoading, hasVisibleStreamingMessage, history]);

    const activeSessionBuffer =
        (activeSessionId && chatSessionCache.getStreamBuffer(activeSessionId)) ||
        streamBuffer;

    const [activeSubAgentDraft, setActiveSubAgentDraft] = React.useState<SubAgentDraft | undefined>(undefined);
    React.useEffect(() => {
        if (!isLoading) {
            setActiveSubAgentDraft(undefined);
            return;
        }
        setActiveSubAgentDraft(subAgentDraftManager.getActiveRunningDraft());
        return subAgentDraftManager.subscribe(() => {
            setActiveSubAgentDraft(subAgentDraftManager.getActiveRunningDraft());
        });
    }, [isLoading]);

    const fallbackActivityLabel = React.useMemo(() => {
        if (!isLoading) return 'Thinking';
        const lastMsg = history.length > 0 ? history[history.length - 1] : undefined;
        const lastModel = lastMsg?.role === 'model' ? lastMsg : undefined;
        const derived = deriveChatActivityLabel({
            isActivelyStreaming: true,
            messageSteps: lastModel?.steps,
            messageParts: lastModel?.parts,
            activeSubAgentDraft,
        });
        return derived || 'Thinking';
    }, [isLoading, history, activeSubAgentDraft]);

    return (
        <>
            {total === 0 && isHeroEmptyState && (
                <div className="flex flex-col items-center justify-center text-center flex-1 w-full max-w-[840px] m-auto px-4 py-4 animate-in fade-in duration-300 relative z-10 shrink-0">
                    {arcWordmark && (
                        <div className="flex flex-col items-center justify-center mb-6 select-none relative">
                            <img 
                                src={arcWordmark} 
                                alt="ARC" 
                                className="w-[280px] sm:w-[330px] md:w-[380px] h-auto object-contain select-none pointer-events-none drop-shadow-[0_10px_30px_rgba(0,0,0,0.65)] relative z-10" 
                            />
                        </div>
                    )}
                    <div className="w-full mb-6 relative text-left" style={{ textAlign: 'left' }}>
                        {renderChatInputArea && renderChatInputArea(true)}
                    </div>
                    {renderEmptyStateSuggestions()}
                </div>
            )}

            {total === 0 && !isHeroEmptyState && (
                <div className="flex flex-col items-center justify-center text-center flex-1 min-h-[300px] m-auto px-4 py-4 shrink-0">
                    <div className="relative mb-6 flex flex-col items-center select-none">
                        <img 
                            src={arcIdeLogo} 
                            alt="Arc IDE" 
                            className="w-36 h-36 sm:w-40 sm:h-40 object-contain select-none transition-transform hover:scale-105 duration-300 drop-shadow-[0_16px_40px_rgba(0,0,0,0.75)]" 
                        />
                    </div>
                    {renderEmptyStateSuggestions()}
                </div>
            )}

            {total > 0 && (
                <div className="flex flex-col gap-0 w-full max-w-[840px] mx-auto pt-4">
                    {windowedSlice.map((msg, localIdx) => {
                        const idx = startIdx + localIdx;
                        const isLast = idx === total - 1;
                        const isEffectivelyLast = isLast || (
                            idx === total - 2 && 
                            history[total - 1]?.role === 'model' && 
                            !history[total - 1]?.text && 
                            !history[total - 1]?.isStreaming &&
                            (!history[total - 1]?.parts || history[total - 1]?.parts!.length === 0)
                        );

                        return (
                            <div
                                key={msg.id || `fallback-${idx}`}
                                className={(msg.isError || (idx < total - 1 && history[idx + 1]?.isError)) ? 'mb-0' : 'mb-2'}
                                style={
                                    !isEffectivelyLast && !msg.isStreaming
                                        ? { contentVisibility: 'auto', containIntrinsicSize: '0 96px' }
                                        : undefined
                                }
                            >
                                <ChatNode
                                    sidebarId={sidebarId}
                                    message={msg}
                                    isLast={isEffectivelyLast}
                                    isTurnActive={isLoading && (activeStreamingId ? msg.id === activeStreamingId : isEffectivelyLast)}
                                    streamBuffer={!msg.parts && (msg.id === activeStreamingId || msg.isStreaming) ? activeSessionBuffer : undefined}
                                    onDelete={onDeleteMessage}
                                    onEdit={onEditLastMessage}
                                    onApplyCode={onApplyCode}
                                    onRetry={isEffectivelyLast ? () => onRetry(msg) : undefined}
                                    onContinue={msg.id === history[total - 1]?.id ? () => onContinue(msg.id) : undefined}
                                    onRestore={onRestore}
                                    onUpdateMessage={onUpdateMessage}
                                />
                            </div>
                        );
                    })}

                    {isLoading && (displayStatus === 'connected' || displayStatus === 'connecting' || displayStatus === 'idle') && !hasVisibleStreamingMessage && (
                        <div className="pl-1">
                            <StreamingActivityBar
                                mode="active"
                                label={fallbackActivityLabel}
                            />
                        </div>
                    )}
                </div>
            )}

            {upcomingSuggestions.length > 0 && onSendMessage && (
                <UpcomingNextSteps
                    items={upcomingSuggestions}
                    onSend={(promptText) => onSendMessage(promptText)}
                    disabled={isLoading}
                />
            )}

            <div ref={messagesEndRef} className="h-4 w-full shrink-0" style={{ overflowAnchor: 'auto' }} />
        </>
    );
});

ChatMessageListViewport.displayName = 'ChatMessageListViewport';
