import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ChatMessage } from '../../../types';

const processedMemories = new Set<string>();

export interface UseMemoryRAGSyncProps {
    isDataCore: boolean;
    activeSessionId?: string;
    chatIdentity: { projectId: string };
    restoreInProgressRef: React.MutableRefObject<boolean>;
    history: ChatMessage[];
}

export function useMemoryRAGSync({
    isDataCore,
    activeSessionId,
    chatIdentity,
    restoreInProgressRef,
    history,
}: UseMemoryRAGSyncProps) {
    useEffect(() => {
        if (isDataCore || !chatIdentity.projectId || !activeSessionId) return;
        if (restoreInProgressRef.current) return;
        if (history.some((m) => m.isStreaming)) return;

        // Intercept remember_fact calls from history blocks
        history.forEach((msg: any) => {
            if (msg.role === 'function' && msg.name === 'remember_fact' && msg.text && !processedMemories.has(msg.id)) {
                processedMemories.add(msg.id);
                try {
                    const memData = JSON.parse(msg.text);
                    if (memData && memData.content) {
                        invoke('da_save_memory_vector', {
                            vector: memData.vector || [],
                            content: memData.content,
                            metadata: memData.metadata || { source: 'remember_fact_tool' },
                            scope: memData.scope || 'project'
                        }).then(() => {
                            console.log('[RAG] Background sync saved memory vector to local SQLite index');
                            window.dispatchEvent(new CustomEvent('arc-session-context-changed'));
                        }).catch(e => console.error('[RAG] History intercept save failed:', e));
                    }
                } catch { /* ignore parse error */ }
            } else if (msg.parts && Array.isArray(msg.parts)) {
                msg.parts.forEach((part: any, idx: number) => {
                    const uid = `${msg.id}-p${idx}`;
                    if (part.functionCall?.name === 'remember_fact' && part.result && !processedMemories.has(uid)) {
                        processedMemories.add(uid);
                        try {
                            const memData = typeof part.result === 'string' ? JSON.parse(part.result) : part.result;
                            if (memData && memData.vector && memData.content) {
                                invoke('da_save_memory_vector', {
                                    vector: memData.vector,
                                    content: memData.content,
                                    metadata: memData.metadata || { source: 'remember_fact_tool' },
                                    scope: memData.scope || 'project'
                                }).then(() => {
                                    console.log('[RAG] Background sync saved memory vector to local SQLite index (Parts Sync)');
                                    window.dispatchEvent(new CustomEvent('arc-session-context-changed'));
                                }).catch(e => console.error('[RAG] Parts intercept save failed:', e));
                            }
                        } catch { /* ignore parse error */ }
                    } else if (part.toolName === 'remember_fact' && part.result && !processedMemories.has(uid)) {
                        processedMemories.add(uid);
                        try {
                            const memData = typeof part.result === 'string' ? JSON.parse(part.result) : part.result;
                            if (memData && memData.vector && memData.content) {
                                invoke('da_save_memory_vector', {
                                    vector: memData.vector,
                                    content: memData.content,
                                    metadata: memData.metadata || { source: 'remember_fact_tool' },
                                    scope: memData.scope || 'project'
                                }).then(() => {
                                    console.log('[RAG] Background sync saved memory vector to local SQLite index (ToolName)');
                                    window.dispatchEvent(new CustomEvent('arc-session-context-changed'));
                                }).catch(e => console.error('[RAG] Parts ToolName intercept save failed:', e));
                            }
                        } catch { /* ignore parse error */ }
                    } else if (part.type === 'tool_group' && Array.isArray(part.steps)) {
                        part.steps.forEach((step: any, stepIdx: number) => {
                            const stepUid = `${uid}-s${stepIdx}`;
                            if (step.tool === 'remember_fact' && step.details?.result && !processedMemories.has(stepUid)) {
                                processedMemories.add(stepUid);
                                try {
                                    const memData = typeof step.details.result === 'string' ? JSON.parse(step.details.result) : step.details.result;
                                    if (memData && memData.vector && memData.content) {
                                        invoke('da_save_memory_vector', {
                                            vector: memData.vector,
                                            content: memData.content,
                                            metadata: memData.metadata || { source: 'remember_fact_tool' },
                                            scope: memData.scope || 'project'
                                        }).then(() => {
                                            console.log('[RAG] Background sync saved memory vector to local SQLite index (ToolGroup)');
                                            window.dispatchEvent(new CustomEvent('arc-session-context-changed'));
                                        }).catch(e => console.error('[RAG] ToolGroup intercept save failed:', e));
                                    }
                                } catch { /* ignore parse error */ }
                            }
                        });
                    }
                });
            }
        });
    }, [history, chatIdentity.projectId, activeSessionId, isDataCore, restoreInProgressRef]);
}
