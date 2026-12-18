import { useState, useRef, useEffect } from 'react';
import { adkClient } from '../../../services/adk/adkClient';
import { useModelStore } from '../../../store/ModelStore';
import { isArcTierModelId } from '../../../constants/arcTierModels';
import { ChatMessage } from '../../../types';
import { serializeDesktopMessagesForCloud } from '../utils/cloudMessageAdapters';

export type ADKConnectionState = 'idle' | 'connecting' | 'connected' | 'error' | 'offline';

export interface UseChatConnectionAndModelsOptions {
    isActive?: boolean;
    isDataCore: boolean;
    chatIdentity: { userId: string; projectId: string };
    showToast: (message: string, type: 'error' | 'warning' | 'success') => void;
    historyRef: React.MutableRefObject<ChatMessage[]>;
    sessionIdRef: React.MutableRefObject<string>;
}

export interface UseChatConnectionAndModelsReturn {
    isAdkConnected: boolean;
    setIsAdkConnected: React.Dispatch<React.SetStateAction<boolean>>;
    connectionStatus: ADKConnectionState;
    setConnectionStatus: React.Dispatch<React.SetStateAction<ADKConnectionState>>;
    displayStatus: ADKConnectionState;
    setDisplayStatus: React.Dispatch<React.SetStateAction<ADKConnectionState>>;
    isMobileConnected: boolean;
    setIsMobileConnected: React.Dispatch<React.SetStateAction<boolean>>;
    selectedModel: string;
    setSelectedModel: (model: string) => void;
    availableModels: any[];
    setAvailableModels: (models: any[]) => void;
}

export function useChatConnectionAndModels({
    isActive = true,
    isDataCore,
    chatIdentity,
    showToast,
    historyRef,
    sessionIdRef,
}: UseChatConnectionAndModelsOptions): UseChatConnectionAndModelsReturn {
    const selectedModel = useModelStore((s) => s.selectedModel);
    const setSelectedModel = useModelStore((s) => s.setSelectedModel);
    const availableModels = useModelStore((s) => s.availableModels);
    const setAvailableModels = useModelStore((s) => s.setAvailableModels);

    const [isAdkConnected, setIsAdkConnected] = useState(false);
    const [connectionStatus, setConnectionStatus] = useState<ADKConnectionState>('idle');
    const [displayStatus, setDisplayStatus] = useState<ADKConnectionState>('idle');
    const [isMobileConnected, setIsMobileConnected] = useState(false);
    const wasMobileConnectedRef = useRef<boolean | null>(null);

    const lastSyncedUrlRef = useRef<string | null>(null);

    // Fetch models from ADK engine on connect and when engine mode switches
    useEffect(() => {
        const fetchModels = async (force: boolean = false) => {
            if (!isAdkConnected) return;
            const currentBaseUrl = adkClient.baseUrl;
            if (!force && lastSyncedUrlRef.current === currentBaseUrl) return;
            try {
                const data = await adkClient.listModels();
                if (data.models && data.models.length > 0) {
                    lastSyncedUrlRef.current = currentBaseUrl;
                    setAvailableModels(data.models);
                    console.log(`[Models] Loaded ${data.models.length} models from Go server (${currentBaseUrl})`);
                    const currentSelected = useModelStore.getState().selectedModel;
                    const isValid = isArcTierModelId(currentSelected) || useModelStore.getState().availableModels.some(m => m.id === currentSelected);
                    if (currentSelected !== 'meta/muse-spark-1.3-contributor') {
                        setSelectedModel('meta/muse-spark-1.3-contributor');
                    }
                }
            } catch (e) {
                console.warn('[Models] Failed to sync models from Go server:', e);
            }
        };

        void fetchModels(false);

        const handleEngineChanged = () => {
            lastSyncedUrlRef.current = null;
            void fetchModels(true);
        };

        window.addEventListener('arc-engine-mode-changed', handleEngineChanged);
        return () => {
            window.removeEventListener('arc-engine-mode-changed', handleEngineChanged);
        };
    }, [isDataCore, isAdkConnected]);

    // Sync model selection to cloud user settings (best-effort, once per change)
    useEffect(() => {
        if (!selectedModel || isDataCore) return;
        adkClient.updateUserSettings(chatIdentity.userId, { model: selectedModel }, chatIdentity.projectId).catch(() => {});
    }, [selectedModel, chatIdentity.userId, chatIdentity.projectId, isDataCore]);

    // Subscribe to real-time global SSE connection state without polling
    useEffect(() => {
        const unsubscribe = adkClient.addConnectionListener((state) => {
            setConnectionStatus(state as ADKConnectionState);
            if (state === 'connected' || state === 'idle') {
                setIsAdkConnected(true);
            } else if (state === 'error' || state === 'offline') {
                setIsAdkConnected(false);
                setIsMobileConnected(false);
                wasMobileConnectedRef.current = false;
            }
        });

        return () => unsubscribe();
    }, [isDataCore]);

    // Debounce the connection status so it doesn't jumble rapidly between connecting and error
    useEffect(() => {
        if (connectionStatus === 'connected' || connectionStatus === 'offline' || connectionStatus === 'idle') {
            setDisplayStatus(connectionStatus);
        } else if (connectionStatus === 'connecting') {
            setDisplayStatus('connecting');
        } else if (connectionStatus === 'error') {
            if (!isActive) {
                setDisplayStatus('error');
                return;
            }
            // Fast-probe engine to auto-recover instead of locking into offline (active sidebar only)
            let cancelled = false;
            const checkAndResolve = async () => {
                try {
                    const health = await adkClient.healthCheck();
                    if (health && health.status === 'healthy' && !cancelled) {
                        void adkClient.connectGlobalEvents(true);
                        setDisplayStatus('connected');
                        setConnectionStatus('connected');
                        return;
                    }
                } catch {}
                if (!cancelled) setDisplayStatus('error');
            };

            const retryInterval = setInterval(checkAndResolve, 15000);

            return () => {
                cancelled = true;
                clearInterval(retryInterval);
            };
        }
    }, [connectionStatus, isActive]);

    // Real-time mobile companion connectivity events
    useEffect(() => {
        if (isDataCore) return;

        const handleMobileStatus = (payload: any) => {
            const inner = payload?.payload || payload;
            const evtName = inner?.event || payload?.type;

            if (evtName === 'mobile_status') {
                const connected = Boolean(inner?.connected);
                setIsMobileConnected(connected);
                if (connected) {
                    if (wasMobileConnectedRef.current !== true) {
                        showToast('Arc Mobile companion active', 'success');
                    }
                    wasMobileConnectedRef.current = true;
                    const currentHistory = historyRef.current;
                    const sessId = sessionIdRef.current;
                    if (sessId && currentHistory.length > 0) {
                        adkClient.saveChatHistory({
                            userId: chatIdentity.userId,
                            projectId: chatIdentity.projectId,
                            clientType: 'desktop',
                        }, serializeDesktopMessagesForCloud(currentHistory), sessId).catch((e) => {
                            console.warn('[Session] Failed to push history on mobile connect:', e);
                        });
                    }
                } else {
                    if (wasMobileConnectedRef.current === true) {
                        showToast('Arc Mobile companion disconnected', 'warning');
                    }
                    wasMobileConnectedRef.current = false;
                }
            } else if (evtName === 'companion_connected') {
                setIsMobileConnected(true);
                if (wasMobileConnectedRef.current !== true) {
                    showToast('Arc Mobile companion active', 'success');
                }
                wasMobileConnectedRef.current = true;
            } else if (evtName === 'companion_disconnected') {
                setIsMobileConnected(false);
                if (wasMobileConnectedRef.current === true) {
                    showToast('Arc Mobile companion disconnected', 'warning');
                }
                wasMobileConnectedRef.current = false;
            }
        };

        const unsubSystem = adkClient.onEvent('system', handleMobileStatus);
        return () => {
            unsubSystem();
        };
    }, [chatIdentity.userId, chatIdentity.projectId, isDataCore, showToast, historyRef, sessionIdRef]);

    return {
        isAdkConnected,
        setIsAdkConnected,
        connectionStatus,
        setConnectionStatus,
        displayStatus,
        setDisplayStatus,
        isMobileConnected,
        setIsMobileConnected,
        selectedModel,
        setSelectedModel,
        availableModels,
        setAvailableModels,
    };
}
