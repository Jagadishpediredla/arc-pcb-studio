import React, { MutableRefObject } from 'react';
import { ChatMessage, FileNode, UIState } from '../../../types';
import { ContentBlock } from '../../../utils/tokenization';
import { StreamBuffer } from '../../../hooks/useTokenBuffer';
import { ModePillarId, SpecialistAgentId } from '../constants/cloudTools';
import { useChatCommentQueue } from './useChatCommentQueue';
import { useVcsAutoCommit } from './useVcsAutoCommit';
import { useChatTurnController } from './useChatTurnController';
import { useRemoteChatSync } from './useRemoteChatSync';
import { useChatTurnProcessor } from './useChatTurnProcessor';
import { useChatSendHandler } from './useChatSendHandler';
import { useTurnCheckpointRestore } from './useTurnCheckpointRestore';
import { useChatMessageOperations } from './useChatMessageOperations';
import { useChatAutoHeal } from './useChatAutoHeal';
import { useCompanionBridge } from './useCompanionBridge';

export interface UseChatSidebarTurnsParams {
    isActive: boolean;
    isLoading: boolean;
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
    activeSessionId: string;
    sessionIdRef: MutableRefObject<string>;
    adkSessionIdRef: MutableRefObject<string>;
    streamingMsgIdRef: MutableRefObject<string | null>;
    history: ChatMessage[];
    historyRef: MutableRefObject<ChatMessage[]>;
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
    persistDisplayedHistory: (
        messages: ChatMessage[],
        sessionIdOverride?: string,
        options?: { syncCloud?: boolean; isFinal?: boolean; forceTruncate?: boolean }
    ) => Promise<void>;
    localChatProjectId: string;
    localSnapshotKey: string;
    projectPath?: string;
    sidebarId: string;
    isDataCore: boolean;
    isCommandPanelOpen: boolean;
    specialistAgentId?: SpecialistAgentId;
    modePillar: ModePillarId;
    applymodePillar: (mode: ModePillarId) => void;
    uiState?: UIState;
    chatIdentity: { userId: string; projectId: string; location: string };
    pendingDynamicSkillsRef: MutableRefObject<any[]>;
    pendingDynamicMCPRef: MutableRefObject<any[]>;
    selectedModel: string;
    availableModels: any[];
    streamBuffer: StreamBuffer;
    displayStatus: any;
    restoreInProgressRef: MutableRefObject<boolean>;
    autoHealCountRef: MutableRefObject<number>;
    user: any;
    setLoginModalOpen: (open: boolean) => void;
    ensureActiveSessionId: () => Promise<string>;
    fileMetadata: { path: string; name: string }[] | FileNode[];
    onUpdateFile: (name: string, content: string) => void;
    deleteSessionDescriptor: (sid: string) => Promise<void>;
    setActiveSession: (sid: string) => void;
    setSessionDescriptors: React.Dispatch<React.SetStateAction<any[]>>;
    setIsHistoryLoading: React.Dispatch<React.SetStateAction<boolean>>;
    setShowSessionHistory: React.Dispatch<React.SetStateAction<boolean>>;
    showConfirm: (
        title: string,
        message: string,
        onConfirm: () => void,
        variant?: 'danger' | 'warning' | 'primary',
        note?: string
    ) => void;
    showToast: (msg: string, type?: 'error' | 'warning' | 'success' | 'info') => void;
    setReasoningText: React.Dispatch<React.SetStateAction<string>>;
    setLiveTurnUsage: (u: any) => void;
    setCloudRunStatus: React.Dispatch<React.SetStateAction<string>>;
    lastHistoryHash: string | null;
    setLastHistoryHash: React.Dispatch<React.SetStateAction<string | null>>;
    historyMismatch: boolean;
    setHistoryMismatch: React.Dispatch<React.SetStateAction<boolean>>;
    refreshUsageSummary: () => Promise<void>;
    onMobileConnectedChange: (connected: boolean) => void;
    handleSendRef: MutableRefObject<((text: string, blocks?: ContentBlock[], options?: { fromQueue?: boolean; remainingQueueCount?: number }) => Promise<void> | void) | null>;
}

export function useChatSidebarTurns(p: UseChatSidebarTurnsParams) {
    const {
        queuedComments,
        pendingCommentsRef,
        queueMode,
        handleReorderComments,
        handleDeleteComment,
        handleEditComment,
        handleAddToQueue,
        handleSendImmediateComment,
        popNextQueuedComment,
    } = useChatCommentQueue({
        isLoading: p.isLoading,
        activeSessionId: p.activeSessionId,
        onUpdateHistory: p.onUpdateHistory,
        streamingMsgIdRef: p.streamingMsgIdRef,
        handleSendRef: p.handleSendRef,
        showToast: p.showToast,
    });

    const { autoCommitEnabled, autoCommitVCS } = useVcsAutoCommit({
        projectPath: p.projectPath,
        chatIdentity: p.chatIdentity,
        activeSessionId: p.activeSessionId,
        isDataCore: p.isDataCore,
        historyRef: p.historyRef,
        onUpdateHistory: p.onUpdateHistory,
        persistDisplayedHistory: p.persistDisplayedHistory,
    });

    const { abortControllerRef, isStoppingRef, isTimeoutRef, lastActivityAtRef, stopGeneration } =
        useChatTurnController({
            isLoading: p.isLoading,
            setIsLoading: p.setIsLoading,
            activeSessionId: p.activeSessionId,
            sessionIdRef: p.sessionIdRef,
            adkSessionIdRef: p.adkSessionIdRef,
            sidebarId: p.sidebarId,
            specialistAgentId: p.specialistAgentId,
            modePillar: p.modePillar,
            streamBuffer: p.streamBuffer,
            onUpdateHistory: p.onUpdateHistory,
        });

    useRemoteChatSync({
        isDataCore: p.isDataCore,
        activeSessionId: p.activeSessionId,
        chatIdentity: p.chatIdentity,
        selectedModel: p.selectedModel,
        onUpdateHistory: p.onUpdateHistory,
        setIsLoading: p.setIsLoading,
        setCloudRunStatus: p.setCloudRunStatus,
        setLiveTurnUsage: p.setLiveTurnUsage,
        historyRef: p.historyRef,
        restoreInProgressRef: p.restoreInProgressRef,
        displayStatus: p.displayStatus,
        isLoading: p.isLoading,
        stopGeneration,
    });

    const { processTurn } = useChatTurnProcessor({
        activeSessionId: p.activeSessionId,
        adkSessionIdRef: p.adkSessionIdRef,
        sessionIdRef: p.sessionIdRef,
        streamingMsgIdRef: p.streamingMsgIdRef,
        modePillar: p.modePillar,
        applymodePillar: p.applymodePillar,
        specialistAgentId: p.specialistAgentId,
        uiState: p.uiState,
        projectPath: p.projectPath,
        chatIdentity: p.chatIdentity,
        pendingDynamicSkillsRef: p.pendingDynamicSkillsRef,
        pendingDynamicMCPRef: p.pendingDynamicMCPRef,
        selectedModel: p.selectedModel,
        availableModels: p.availableModels,
        sidebarId: p.sidebarId,
        isDataCore: p.isDataCore,
        isCommandPanelOpen: p.isCommandPanelOpen,
        setIsLoading: p.setIsLoading,
        setReasoningText: p.setReasoningText,
        setLiveTurnUsage: p.setLiveTurnUsage,
        setCloudRunStatus: p.setCloudRunStatus,
        setLastHistoryHash: p.setLastHistoryHash,
        setHistoryMismatch: p.setHistoryMismatch,
        lastHistoryHash: p.lastHistoryHash,
        historyMismatch: p.historyMismatch,
        abortControllerRef,
        isStoppingRef,
        isTimeoutRef,
        lastActivityAtRef,
        refreshUsageSummary: p.refreshUsageSummary,
        persistDisplayedHistory: p.persistDisplayedHistory,
        onUpdateHistory: p.onUpdateHistory,
        pendingCommentsRef,
        popNextQueuedComment,
        autoCommitEnabled,
        autoCommitVCS: (prompt, userMessageId, streamingMsgId, preTurnCommitId) => {
            void autoCommitVCS(prompt, userMessageId, streamingMsgId ?? undefined, preTurnCommitId);
        },
        setLoginModalOpen: p.setLoginModalOpen,
        handleSendRef: p.handleSendRef,
    });

    const { handleSend } = useChatSendHandler({
        isLoading: p.isLoading,
        autoHealCountRef: p.autoHealCountRef,
        user: p.user,
        setLoginModalOpen: p.setLoginModalOpen,
        ensureActiveSessionId: p.ensureActiveSessionId,
        projectPath: p.projectPath,
        isSpecialist: Boolean(p.specialistAgentId || p.isDataCore),
        history: p.history,
        onUpdateHistory: p.onUpdateHistory,
        persistDisplayedHistory: p.persistDisplayedHistory,
        setIsLoading: p.setIsLoading,
        sidebarId: p.sidebarId,
        setReasoningText: p.setReasoningText,
        setCloudRunStatus: p.setCloudRunStatus,
        processTurn,
        handleSendRef: p.handleSendRef,
    });

    const { handleRestore } = useTurnCheckpointRestore({
        projectPath: p.projectPath,
        history: p.history,
        onUpdateHistory: p.onUpdateHistory,
        activeSessionId: p.activeSessionId,
        localSnapshotKey: p.localSnapshotKey,
        isDataCore: p.isDataCore,
        chatIdentity: p.chatIdentity,
        restoreInProgressRef: p.restoreInProgressRef,
        showConfirm: (title, message, onConfirm, type, note) =>
            p.showConfirm(
                title,
                message,
                () => {
                    void onConfirm();
                },
                type === 'info' ? 'primary' : type,
                note
            ),
        showToast: p.showToast,
    });

    const messageOps = useChatMessageOperations({
        history: p.history,
        specialistAgentId: p.specialistAgentId,
        modePillar: p.modePillar,
        onUpdateHistory: p.onUpdateHistory,
        isDataCore: p.isDataCore,
        localSnapshotKey: p.localSnapshotKey,
        activeSessionId: p.activeSessionId,
        localChatProjectId: p.localChatProjectId,
        chatIdentity: p.chatIdentity,
        adkSessionIdRef: p.adkSessionIdRef,
        fileMetadata: p.fileMetadata as FileNode[],
        onUpdateFile: p.onUpdateFile,
        deleteSessionDescriptor: p.deleteSessionDescriptor,
        setActiveSession: p.setActiveSession,
        setSessionDescriptors: p.setSessionDescriptors,
        setIsHistoryLoading: p.setIsHistoryLoading,
        showToast: p.showToast,
        persistDisplayedHistory: p.persistDisplayedHistory,
        processTurn,
        setIsLoading: p.setIsLoading,
        setReasoningText: p.setReasoningText,
        setCloudRunStatus: p.setCloudRunStatus,
        setShowSessionHistory: p.setShowSessionHistory,
    });

    useChatAutoHeal({
        isActive: p.isActive,
        handleSend,
        handleAddToQueue,
        isLoading: p.isLoading,
    });

    useCompanionBridge({
        isActive: p.isActive,
        isDataCore: p.isDataCore,
        specialistAgentId: p.specialistAgentId,
        activeSessionId: p.activeSessionId,
        sessionIdRef: p.sessionIdRef,
        history: p.history,
        historyRef: p.historyRef,
        chatIdentity: p.chatIdentity,
        isLoading: p.isLoading,
        selectedModel: p.selectedModel,
        stopGeneration,
        onMobileConnectedChange: p.onMobileConnectedChange,
    });

    return {
        queuedComments,
        queueMode,
        handleReorderComments,
        handleDeleteComment,
        handleEditComment,
        handleAddToQueue,
        handleSendImmediateComment,
        stopGeneration,
        handleSend,
        handleRestore,
        ...messageOps,
    };
}
