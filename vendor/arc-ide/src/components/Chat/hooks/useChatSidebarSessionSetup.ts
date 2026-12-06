import { useEffect, useMemo, useRef, useState } from 'react';
import { ChatMessage, ControlPanelState, FileNode } from '../../../types';
import { normalizePath } from '../../../utils/pathUtils';
import { useFileZustandStore } from '../../../store/FileStore';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { doesSessionBelongToAgent, getActiveSessionIdSync } from '../../../services/activeSessionConfig';
import { readStorageString, writeStorageJson } from '../../../services/storage/workspaceStorage';
import { ingestYouTubeContext } from '../../../services/youtubeContextService';
import { useChatAgentSettings } from './useChatAgentSettings';
import { useChatScrollManager } from './useChatScrollManager';
import { useChatSessionPersistence } from './useChatSessionPersistence';
import { useChatSessionLifecycle } from './useChatSessionLifecycle';
import { useChatSessionManager } from './useChatSessionManager';
import { useChatUsageMetrics } from './useChatUsageMetrics';
import { useChatModals } from './useChatModals';
import { useAgentModePillar } from './useAgentModePillar';
import { useChatConnectionAndModels } from './useChatConnectionAndModels';
import { useMemoryRAGSync } from './useMemoryRAGSync';
import { ModePillarId, SpecialistAgentId } from '../constants/cloudTools';

export interface UseChatSidebarSessionSetupParams {
    isActive: boolean;
    isDataCore: boolean;
    specialistAgentId?: SpecialistAgentId;
    lockedmodePillar?: ModePillarId;
    propProjectId?: string;
    projectPath?: string;
    sidebarId: string;
    history: ChatMessage[];
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
    controlPanelConfig: ControlPanelState;
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
    isHistoryLoading: boolean;
    setIsHistoryLoading: React.Dispatch<React.SetStateAction<boolean>>;
    setLastHistoryHash: React.Dispatch<React.SetStateAction<string | null>>;
    setHistoryMismatch: React.Dispatch<React.SetStateAction<boolean>>;
    showSessionHistory: boolean;
    setShowSessionHistory: React.Dispatch<React.SetStateAction<boolean>>;
    showToast: (message: string, type?: 'error' | 'warning' | 'success' | 'info') => void;
}

export function useChatSidebarSessionSetup({
    isActive,
    isDataCore,
    specialistAgentId,
    lockedmodePillar,
    propProjectId,
    projectPath,
    sidebarId,
    history,
    onUpdateHistory,
    controlPanelConfig,
    setIsLoading,
    isHistoryLoading,
    setIsHistoryLoading,
    setLastHistoryHash,
    setHistoryMismatch,
    showSessionHistory,
    setShowSessionHistory,
    showToast,
}: UseChatSidebarSessionSetupParams) {
    const fileTree = useFileZustandStore((state) => state.fileTree);
    const fileMetadata = useMemo(() => {
        const flatten = (nodes: FileNode[]): { path: string; name: string }[] =>
            nodes.flatMap((node) => {
                if (node.type === 'file') return [{ path: node.path || node.name, name: node.name }];
                if (node.children) return flatten(node.children);
                return [];
            });
        return flatten(fileTree);
    }, [fileTree]);

    const [chatIdentity, setChatIdentity] = useState<{ userId: string; projectId: string; location: string }>({
        userId: 'default',
        projectId: 'root',
        location: '',
    });

    const localChatProjectId = useMemo(() => {
        let baseId = propProjectId || chatIdentity.projectId;
        if (!baseId || baseId === 'root') {
            const pathToCheck =
                projectPath ||
                chatIdentity.location ||
                readStorageString('arc-project-path') ||
                readStorageString('projectPath');
            if (pathToCheck) {
                const norm = normalizePath(pathToCheck);
                const folder = norm.split('/').filter(Boolean).pop();
                if (folder && folder !== '.arc' && folder !== 'projects') {
                    baseId = folder;
                }
            }
        }
        if (isDataCore) return 'global::__knowledge__';
        if (specialistAgentId) return `global::__${specialistAgentId.toLowerCase()}__`;
        return baseId || 'root';
    }, [isDataCore, specialistAgentId, chatIdentity.projectId, chatIdentity.location, propProjectId, projectPath]);

    const initialBootSessionId = useMemo(() => {
        const sid =
            getActiveSessionIdSync(localChatProjectId) ||
            chatSessionCache.getBootActiveSessionId(localChatProjectId) ||
            '';
        return doesSessionBelongToAgent(sid, specialistAgentId, isDataCore) ? sid : '';
    }, [localChatProjectId, specialistAgentId, isDataCore]);

    const streamingMsgIdRef = useRef<string | null>(null);
    const adkSessionIdRef = useRef<string>(initialBootSessionId);
    const restoreInProgressRef = useRef(false);
    const [activeSessionId, setActiveSessionId] = useState<string>(initialBootSessionId);
    const historyRef = useRef(history);
    historyRef.current = history;
    const sessionIdRef = useRef(activeSessionId);
    sessionIdRef.current = activeSessionId;

    const localSnapshotKey = useMemo(
        () => `${localChatProjectId}::${activeSessionId || ''}`,
        [localChatProjectId, activeSessionId]
    );

    const { setLiveTurnUsage, currentSessionUsage, contextPercentage } = useChatUsageMetrics({
        activeSessionId,
        history,
    });

    const { persistDisplayedHistory, refreshUsageSummary } = useChatSessionPersistence({
        activeSessionId,
        localChatProjectId,
        localSnapshotKey,
        projectPath,
        isDataCore,
        chatIdentity,
        history,
        isActive,
        isHistoryLoading,
        sessionIdRef,
        historyRef,
    });

    const settings = useChatAgentSettings({
        activeSessionId,
        projectPath,
        projectId: localChatProjectId,
        isDataCore,
        history,
        onUpdateHistory,
        persistDisplayedHistory,
        showToast,
    });

    const { chatContainerRef, isScrolledUp, visibleWindowCount, setVisibleWindowCount, handleScroll } =
        useChatScrollManager({
            history,
            activeSessionId,
            sessionIdRef,
            historyRef,
        });

    const { setActiveSession } = useChatSessionLifecycle({
        activeSessionId,
        setActiveSessionId,
        adkSessionIdRef,
        history,
        historyRef,
        onUpdateHistory,
        localChatProjectId,
        localSnapshotKey,
        projectPath,
        propProjectId,
        specialistAgentId,
        isDataCore,
        isActive,
        setIsLoading,
        setIsHistoryLoading,
        setVisibleWindowCount,
        chatIdentity,
        setChatIdentity,
        persistDisplayedHistory,
    });

    const modals = useChatModals({ isActive });
    const sessionManager = useChatSessionManager({
        isActive,
        isDataCore,
        specialistAgentId,
        projectPath,
        localChatProjectId,
        chatIdentity,
        activeSessionId,
        setActiveSession,
        history,
        historyRef,
        sessionIdRef,
        adkSessionIdRef,
        onUpdateHistory,
        persistDisplayedHistory,
        showSessionHistory,
        setShowSessionHistory,
        setIsHistoryLoading,
        setLastHistoryHash,
        setHistoryMismatch,
        showToast,
    });

    const handleAddYouTubeContext = async (url: string, onProgress?: (status: string) => void) =>
        ingestYouTubeContext({
            url,
            projectPath: projectPath || undefined,
            sidebarId,
            onProgress,
            ensureSessionForContext: sessionManager.ensureSessionForContext,
            showToast,
        });

    const { modePillar, applymodePillar } = useAgentModePillar({
        isActive,
        isDataCore,
        lockedmodePillar,
        specialistAgentId,
        activeSessionId,
    });

    const { displayStatus, isMobileConnected, setIsMobileConnected, selectedModel, setSelectedModel, availableModels } =
        useChatConnectionAndModels({
            isActive,
            isDataCore,
            chatIdentity,
            showToast,
            historyRef,
            sessionIdRef,
        });

    useMemoryRAGSync({ isDataCore, activeSessionId, chatIdentity, restoreInProgressRef, history });

    useEffect(() => {
        writeStorageJson('arc-ide-control-panel-config', controlPanelConfig);
    }, [controlPanelConfig]);

    return {
        fileMetadata,
        chatIdentity,
        localChatProjectId,
        localSnapshotKey,
        activeSessionId,
        setActiveSession,
        streamingMsgIdRef,
        adkSessionIdRef,
        restoreInProgressRef,
        historyRef,
        sessionIdRef,
        settings,
        setLiveTurnUsage,
        currentSessionUsage,
        contextPercentage,
        persistDisplayedHistory,
        refreshUsageSummary,
        chatContainerRef,
        isScrolledUp,
        visibleWindowCount,
        handleScroll,
        modals,
        sessionManager,
        handleAddYouTubeContext,
        modePillar,
        applymodePillar,
        displayStatus,
        isMobileConnected,
        setIsMobileConnected,
        selectedModel,
        setSelectedModel,
        availableModels,
    };
}
