import { useEffect } from 'react';
import { ChatMessage } from '../../../types';
import { adkClient } from '../../../services/adk/adkClient';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { reconcileWithAPI } from '../../../services/contextWindowStore';
import { recordTurnUsage } from '../../../services/tokenUsageStore';
import { createMessageId } from '../utils/cloudMessageAdapters';
import { getNextMessageSequence, mergeChatHistories } from '../../../utils/chatHistoryUtils';

export interface UseRemoteChatSyncProps {
    isDataCore: boolean;
    activeSessionId?: string;
    chatIdentity: { userId: string; projectId: string };
    selectedModel?: string;
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
    setIsLoading: (loading: boolean) => void;
    setCloudRunStatus: (status: string) => void;
    setLiveTurnUsage: React.Dispatch<React.SetStateAction<{ normal_input: number; cached_input: number; output_tokens: number } | null>>;
    historyRef: React.MutableRefObject<ChatMessage[]>;
    restoreInProgressRef: React.MutableRefObject<boolean>;
    displayStatus: string;
    isLoading: boolean;
    stopGeneration: (silent?: boolean, targetSessionId?: string) => void;
}

export function useRemoteChatSync({
    isDataCore,
    activeSessionId,
    chatIdentity,
    selectedModel,
    onUpdateHistory,
    setIsLoading,
    setCloudRunStatus,
    setLiveTurnUsage,
    historyRef,
    restoreInProgressRef,
    displayStatus,
    isLoading,
    stopGeneration,
}: UseRemoteChatSyncProps) {
    // 1. Cross-device chat:stream mirroring
    useEffect(() => {
        if (isDataCore || !activeSessionId) return;

        const unsubscribeStream = adkClient.onEvent('chat:stream', (msg: any) => {
            const payload = msg?.payload;
            if (!payload) return;

            const { event, data, session_id, device_id } = payload;

            // Ignore if initiated by this desktop device or not for current active session
            if (device_id === adkClient.deviceId || session_id !== activeSessionId) return;

            const modelMsgId = session_id + '-resp';

            if (event === 'start') {
                setIsLoading(true);
                setCloudRunStatus('thinking');

                const userMsgText = data?.message;
                if (userMsgText) {
                    onUpdateHistory(prev => {
                        const userMsgId = session_id + '-user-remote';
                        const alreadyExists = prev.some(m => m.role === 'user' && m.text === userMsgText);
                        if (alreadyExists) return prev;

                        const newUserMsg: ChatMessage = {
                            id: userMsgId,
                            role: 'user',
                            text: userMsgText,
                            timestamp: Date.now(),
                            parts: [{ type: 'text', content: userMsgText, order: 0 }]
                        };
                        return [...prev, newUserMsg];
                    });
                }
                return;
            }

            if (event === 'thinking') {
                setCloudRunStatus('thinking');
                return;
            }

            if (event === 'text') {
                const token = data?.token;
                if (!token) return;
                setCloudRunStatus('running');

                onUpdateHistory(prev => {
                    const last = prev[prev.length - 1];
                    if (last && last.id === modelMsgId) {
                        const updatedParts = [...(last.parts || [])];
                        let lastTextPart = updatedParts[updatedParts.length - 1];
                        if (lastTextPart && lastTextPart.type === 'text') {
                            lastTextPart.content += token;
                        } else {
                            updatedParts.push({ type: 'text', content: token, order: updatedParts.length } as any);
                        }

                        return prev.map(m => m.id === modelMsgId ? {
                            ...m,
                            text: m.text + token,
                            parts: updatedParts,
                            isStreaming: true
                        } : m);
                    } else {
                        const newMsg: ChatMessage = {
                            id: modelMsgId,
                            role: 'model',
                            text: token,
                            timestamp: Date.now(),
                            isStreaming: true,
                            parts: [{ type: 'text', content: token, order: 0 }]
                        };
                        return [...prev, newMsg];
                    }
                });
                return;
            }

            if (event === 'tool_call') {
                setCloudRunStatus('executing_tools');
                const toolCallId = data?.invocation_id || `tool_${Date.now()}`;
                const name = data?.name || 'tool';
                const args = data?.args;

                onUpdateHistory(prev => {
                    const last = prev[prev.length - 1];
                    if (last && last.id === modelMsgId) {
                        const updatedParts = [...(last.parts || [])];
                        updatedParts.push({
                            id: toolCallId,
                            type: 'tool',
                            tool: name,
                            status: 'running',
                            details: { args, invocationId: toolCallId },
                            timestamp: Date.now(),
                            title: args?.title || args?.toolAction || args?.toolSummary || name.replace(/_/g, ' '),
                            order: updatedParts.length
                        } as any);
                        return prev.map(m => m.id === modelMsgId ? { ...m, parts: updatedParts, isStreaming: true } : m);
                    }
                    return prev;
                });
                return;
            }

            if (event === 'tool_result') {
                setCloudRunStatus('executing_tools');
                const toolCallId = data?.invocation_id;
                const result = data?.result;

                onUpdateHistory(prev => {
                    const last = prev[prev.length - 1];
                    if (last && last.id === modelMsgId) {
                        const updatedParts = (last.parts || []).map((p: any) => {
                            if (p.type === 'tool' && p.id === toolCallId) {
                                return {
                                    ...p,
                                    status: 'success',
                                    result: typeof result === 'string' ? result : JSON.stringify(result ?? '')
                                };
                            }
                            return p;
                        });
                        return prev.map(m => m.id === modelMsgId ? { ...m, parts: updatedParts, isStreaming: true } : m);
                    }
                    return prev;
                });
                return;
            }

            if (event === 'usage') {
                reconcileWithAPI?.(data as any);
                const model = data?.model || selectedModel || 'unknown';
                const cached = data?.cached_input ?? data?.cached_tokens ?? 0;
                const prompt = data?.prompt_tokens ?? data?.normal_input ?? 0;
                const normal = data?.normal_input ?? Math.max(0, prompt - cached);
                const output = data?.output_tokens ?? data?.completion_tokens ?? 0;
                const total = (normal + cached + output) || data?.total_tokens || 0;
                if (activeSessionId && total > 0) {
                    chatSessionCache.setSessionUsage(activeSessionId, { normal_input: normal, cached_input: cached, output_tokens: output, total_tokens: total });
                }
                setLiveTurnUsage({ normal_input: normal, cached_input: cached, output_tokens: output });
                // Final turn usage is committed once on "complete" event below to prevent double-counting
                return;
            }

            if (event === 'complete') {
                setIsLoading(false);
                setCloudRunStatus('idle');
                const finalResponse = data?.response || '';
                const compJob = data?.job_usage || data?.usage;
                const compMeta = data?.usageMetadata;
                const cached = data?.cached_input ?? compJob?.cached_input ?? compJob?.cached_tokens ?? compMeta?.cachedTokenCount ?? 0;
                const prompt = data?.normal_input ?? compJob?.normal_input ?? compJob?.prompt_tokens ?? compMeta?.promptTokenCount ?? 0;
                const normal = Math.max(0, prompt - cached) || prompt;
                const output = data?.output_tokens ?? compJob?.output_tokens ?? compJob?.completion_tokens ?? compMeta?.candidatesTokenCount ?? 0;
                const total = (normal + cached + output) || (compJob?.total_tokens ?? compMeta?.totalTokenCount ?? (prompt + output));
                const compModel = compJob?.model || selectedModel || 'default';
                const compProvider = compJob?.provider || 'openrouter';
                if (total > 0 && activeSessionId) {
                    chatSessionCache.setSessionUsage(activeSessionId, { normal_input: normal, cached_input: cached, output_tokens: output, total_tokens: total });
                    setLiveTurnUsage({ normal_input: normal, cached_input: cached, output_tokens: output });
                    recordTurnUsage?.(compModel, cached, normal, output);
                }
                onUpdateHistory(prev => {
                    const last = prev[prev.length - 1];
                    if (last && last.id === modelMsgId) {
                        const updatedParts = (last.parts || []).map((p: any) => {
                            if (p.type === 'tool' && p.status === 'running') {
                                return { ...p, status: 'success' };
                            }
                            return p;
                        });
                        return prev.map(m => m.id === modelMsgId ? {
                            ...m,
                            text: finalResponse,
                            parts: updatedParts,
                            isStreaming: false,
                            usage: total > 0 ? {
                                promptTokens: prompt,
                                completionTokens: output,
                                totalTokens: total,
                                cachedTokens: cached,
                                normal_input: normal,
                                cached_input: cached,
                                output_tokens: output,
                                model: compModel,
                                provider: compProvider,
                            } : m.usage
                        } : m);
                    }
                    return prev;
                });

                // Re-hydrate full conversation from backend database (skip local-first specialist single-sessions)
                const isLocalSpecialist = Boolean(session_id?.startsWith('spec_') || chatIdentity.projectId?.includes('::__'));
                if (!isLocalSpecialist) setTimeout(() => {
                    adkClient.loadChatHistory({
                        userId: chatIdentity.userId,
                        projectId: chatIdentity.projectId,
                        clientType: 'desktop',
                    }, session_id).then(result => {
                        if (result.messages && result.messages.length > 0) {
                            onUpdateHistory(result.messages);
                        }
                    }).catch(e => console.warn('[Sync] Post-mirror history pull failed:', e));
                }, 1000);
                return;
            }

            if (event === 'error') {
                setIsLoading(false);
                setCloudRunStatus('idle');
                const errorMsg = data?.message || 'Error occurred';
                onUpdateHistory(prev => {
                    const last = prev[prev.length - 1];
                    if (last && last.id === modelMsgId) {
                        return prev.map(m => m.id === modelMsgId ? {
                            ...m,
                            text: m.text + `\n\nError: ${errorMsg}`,
                            isStreaming: false
                        } : m);
                    }
                    return prev;
                });
            }
        });

        return () => {
            unsubscribeStream();
        };
    }, [activeSessionId, chatIdentity.userId, chatIdentity.projectId, isDataCore, selectedModel, onUpdateHistory, setIsLoading, setCloudRunStatus, setLiveTurnUsage]);

    // 2. Disconnect watchdog
    useEffect(() => {
        if (!isLoading || (displayStatus !== 'error' && displayStatus !== 'offline')) return;

        const timer = setTimeout(() => {
            if (!isLoading) return;

            console.warn('[Chat] Stopping request after connection loss');
            stopGeneration(true);
            onUpdateHistory((prev: ChatMessage[]) => [...prev, {
                id: createMessageId('error'),
                role: 'model',
                text: 'Connection lost\nThe cloud connection dropped before the response completed. Please try again.',
                timestamp: Date.now(),
                sequence: getNextMessageSequence(prev)
            }]);
        }, 5000);

        return () => clearTimeout(timer);
    }, [displayStatus, isLoading, onUpdateHistory, stopGeneration]);

    // 3. Cross-device chat:update reconciliation
    useEffect(() => {
        if (isDataCore || !chatIdentity.projectId) return;

        const unsubscribe = adkClient.onEvent('chat:update', async (message: any) => {
            if (restoreInProgressRef.current) return;

            const projectFromPayload =
                message?.payload?.project_id ||
                message?.project_id ||
                message?.payload?.projectId ||
                message?.projectId;
            const sessionFromPayload =
                message?.payload?.session_id ||
                message?.session_id ||
                message?.payload?.sessionId ||
                message?.sessionId ||
                '';

            if (projectFromPayload !== chatIdentity.projectId) return;
            if (!activeSessionId || !sessionFromPayload || sessionFromPayload !== activeSessionId) return;
            if (activeSessionId.startsWith('spec_') || chatIdentity.projectId.includes('::__')) return;

            try {
                console.log(`[Sync] Remote update detected for session ${activeSessionId}. Reconciling...`);
                const result = await adkClient.loadChatHistory({
                    userId: chatIdentity.userId,
                    projectId: chatIdentity.projectId,
                    clientType: 'desktop',
                }, activeSessionId);

                if (result.messages && result.messages.length > 0) {
                    const merged = mergeChatHistories(historyRef.current, result.messages);
                    if (merged.length > historyRef.current.length) {
                        onUpdateHistory(merged);
                        console.log(`[Sync] Applied remote updates. History grew from ${historyRef.current.length} to ${merged.length}`);
                    }
                }
            } catch (err) {
                console.warn('[Sync] Failed to reconcile remote chat update:', err);
            }
        });

        return () => unsubscribe();
    }, [chatIdentity.userId, chatIdentity.projectId, activeSessionId, onUpdateHistory, isDataCore, historyRef, restoreInProgressRef]);
}
