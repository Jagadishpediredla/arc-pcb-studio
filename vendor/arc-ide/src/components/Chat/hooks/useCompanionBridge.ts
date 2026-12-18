import { useEffect, useRef } from 'react';
import { ChatMessage } from '../../../types';
import { adkClient } from '../../../services/adk/adkClient';
import { companionMirror } from '../../../services/adk/client/companionMirror';
import { getCompatStorage } from '../../../utils/arcStorage';
import { arcBleClient } from '../../../services/ble/arc-ble-client';

interface CompanionWakeSignal {
    event?: string;
    stream_id?: string;
    text?: string;
    session_id?: string;
    project_id?: string;
    request_id?: string;
    reason?: string;
    device_id?: string;
    scope?: string;
    attachments?: unknown;
}

export interface UseCompanionBridgeOptions {
    isActive: boolean;
    isDataCore: boolean;
    specialistAgentId?: string;
    activeSessionId: string;
    sessionIdRef: React.MutableRefObject<string>;
    history: ChatMessage[];
    historyRef: React.MutableRefObject<ChatMessage[]>;
    chatIdentity: { userId: string; projectId: string; location?: string };
    isLoading: boolean;
    selectedModel?: string;
    stopGeneration: (silent?: boolean, targetSessionId?: string) => void;
    onMobileConnectedChange?: (connected: boolean) => void;
}

export function useCompanionBridge({
    isActive,
    isDataCore,
    specialistAgentId,
    activeSessionId,
    sessionIdRef,
    history,
    historyRef,
    chatIdentity,
    isLoading,
    selectedModel,
    stopGeneration,
    onMobileConnectedChange,
}: UseCompanionBridgeOptions): void {
    const recentRequestIdsRef = useRef<Set<string>>(new Set());
    const wasLoadingRef = useRef(false);
    const isLoadingRef = useRef(isLoading);
    isLoadingRef.current = isLoading;
    const companionOpenRef = useRef(false);
    const modelRef = useRef(selectedModel);
    modelRef.current = selectedModel;

    useEffect(() => {
        if (!isActive || isDataCore || specialistAgentId) return;

        const pushActiveStateAndHistory = () => {
            const activeProj = chatIdentity.projectId || getCompatStorage('projectId') || '';
            const activeSess = sessionIdRef.current || activeSessionId || getCompatStorage('activeSessionId') || '';
            const activeLoc = chatIdentity.location || getCompatStorage('location') || '';
            const projectLabel = activeLoc
                ? activeLoc.split('/').filter(Boolean).pop() || activeProj
                : activeProj;

            adkClient.sendSystemEvent('desktop_active_state', {
                is_online: true,
                protocol_version: 2,
                scope: 'companion_only',
                project_id: activeProj,
                session_id: activeSess,
                project_name: projectLabel,
                model: modelRef.current,
            });

            if (activeSess) {
                companionMirror.pushHistorySnapshot(activeSess, activeProj, historyRef.current || []);
            }
        };

        const handleWakeSignal = async (signal: CompanionWakeSignal) => {
            if (signal.scope && signal.scope !== 'companion_only') return;
            const evt = signal.event;
            const streamId = signal.stream_id || `sync_${Date.now()}`;

            if (evt === 'companion_close') {
                companionOpenRef.current = false;
                onMobileConnectedChange?.(false);
                companionMirror.clearPendingSnapshot();
                adkClient.closeCompanionStream(signal.stream_id, signal.reason || 'companion_close');
                return;
            }

            if (evt === 'controller_handoff') {
                // Gracefully release BLE controller so Arc Mobile can connect immediately
                if (arcBleClient.getIsConnected()) {
                    await arcBleClient.sendSerial('HANDOFF\n').catch(() => {});
                    arcBleClient.disconnect();
                }
                return;
            }

            if (evt === 'stop') {
                const targetSession = signal.session_id || sessionIdRef.current;
                stopGeneration(false, targetSession);
                companionMirror.emitStreamEvent('error', targetSession || activeSessionId, {
                    error: 'Stopped by user from Arc Mobile',
                    stopped: true,
                });
                adkClient.closeCompanionStream(signal.stream_id, 'stopped');
                return;
            }

            if (evt === 'wake_history') {
                companionOpenRef.current = true;
                onMobileConnectedChange?.(true);
                const ok = await adkClient.connectCompanionStream(streamId);
                if (!ok) return;
                pushActiveStateAndHistory();
                // If no turn is currently streaming, close the Go relay socket immediately after syncing history
                if (!isLoadingRef.current) {
                    adkClient.closeCompanionStream(streamId, 'history_synced');
                }
                return;
            }

            if (evt === 'prompt') {
                const text = typeof signal.text === 'string' ? signal.text : '';
                if (!text.trim()) return;
                if (signal.request_id) {
                    if (recentRequestIdsRef.current.has(signal.request_id)) return;
                    recentRequestIdsRef.current.add(signal.request_id);
                    if (recentRequestIdsRef.current.size > 40) {
                        const first = recentRequestIdsRef.current.values().next().value;
                        if (first) recentRequestIdsRef.current.delete(first);
                    }
                }
                companionOpenRef.current = true;
                onMobileConnectedChange?.(true);
                await adkClient.connectCompanionStream(streamId);
                pushActiveStateAndHistory();
                window.dispatchEvent(new CustomEvent('remote-chat-request', {
                    detail: {
                        text,
                        source: 'companion',
                        sessionId: signal.session_id || sessionIdRef.current,
                        attachments: signal.attachments,
                    }
                }));
            }
        };

        const unsubPrompt = adkClient.onEvent('companion_prompt', (frame: any) => {
            const p = frame?.payload || frame || {};
            void handleWakeSignal({
                event: 'prompt',
                stream_id: p.stream_id || `turn_${Date.now()}`,
                text: p.text,
                session_id: p.session_id,
                project_id: p.project_id,
                request_id: p.request_id,
                attachments: p.attachments,
            });
        });

        const unsubStop = adkClient.onEvent('companion_stop', (frame: any) => {
            const p = frame?.payload || frame || {};
            void handleWakeSignal({
                event: 'stop',
                stream_id: p.stream_id,
                session_id: p.session_id,
                scope: p.scope,
            });
        });

        const unsubSystem = adkClient.onEvent('system', (frame: any) => {
            const p = frame?.payload || frame || {};
            const sysEvent = typeof p.event === 'string' ? p.event : '';
            if (sysEvent === 'controller_handoff' || sysEvent === 'wake_history' || sysEvent === 'companion_close') {
                void handleWakeSignal({
                    event: sysEvent,
                    stream_id: p.stream_id,
                    session_id: p.session_id,
                    project_id: p.project_id,
                    reason: p.reason,
                    device_id: p.device_id,
                    scope: p.scope,
                });
            }
        });

        const handleBeforeUnload = () => {
            adkClient.sendSystemEvent('desktop_disconnected', { reason: 'desktop_closed' });
            adkClient.closeCompanionStream(undefined, 'desktop_closed');
        };
        window.addEventListener('beforeunload', handleBeforeUnload);

        return () => {
            unsubPrompt();
            unsubStop();
            unsubSystem();
            window.removeEventListener('beforeunload', handleBeforeUnload);
        };
    }, [
        isActive,
        isDataCore,
        specialistAgentId,
        activeSessionId,
        chatIdentity.projectId,
        chatIdentity.location,
        stopGeneration,
        onMobileConnectedChange,
        historyRef,
        sessionIdRef,
    ]);

    // Open ephemeral WS only when a turn streams (while Companion panel is open), then close on completion
    useEffect(() => {
        if (!isActive || isDataCore || specialistAgentId) return;
        const justStartedTurn = !wasLoadingRef.current && isLoading;
        const justFinishedTurn = wasLoadingRef.current && !isLoading;
        wasLoadingRef.current = isLoading;

        const activeSess = sessionIdRef.current || activeSessionId;
        const activeProj = chatIdentity.projectId || '';

        if (justStartedTurn && companionOpenRef.current && !adkClient.isCompanionActive() && activeSess) {
            const deskStreamId = `desk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            void (async () => {
                const connected = await adkClient.connectCompanionStream(deskStreamId);
                if (!connected) return;
                await adkClient.notifyDesktopCompanionStream(deskStreamId, activeProj, activeSess);
                companionMirror.pushHistorySnapshot(activeSess, activeProj, historyRef.current || []);
            })();
            return;
        }

        if (justFinishedTurn && adkClient.isCompanionActive()) {
            if (activeSess) {
                companionMirror.pushHistorySnapshot(activeSess, activeProj, history || []);
            }
            adkClient.closeCompanionStream(undefined, 'turn_completed');
        }
    }, [isActive, isDataCore, specialistAgentId, activeSessionId, isLoading, history, chatIdentity.projectId, historyRef, sessionIdRef]);
}
