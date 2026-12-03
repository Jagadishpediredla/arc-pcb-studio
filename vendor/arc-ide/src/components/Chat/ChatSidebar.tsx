import React, { useState, useRef, useEffect, useMemo } from 'react';
import { ChatInputArea } from './ChatInputArea';
import { ChatMessage, ControlPanelState, UIState } from '../../types';
import arcIdeLogo from '../../assets/arc-ide-dark.png';
import arcWordmark from '../../assets/arc_wordmark.png';
import '../../services/tools/definitions/fileTools';
import { ContentBlock } from '../../utils/tokenization';
import { ChatEmptySuggestions } from './interactive/ChatEmptySuggestions';
import { ChatHeaderToolbar } from './header/ChatHeaderToolbar';
import { ChatMessageListViewport } from './viewport/ChatMessageListViewport';
import { ChatFloatingInputContainer } from './input/ChatFloatingInputContainer';
import { ChatSidebarOverlays } from './ChatSidebarOverlays';
import { useChatAutonomy } from './hooks/useChatAutonomy';
import { useChatDynamicContext } from './hooks/useChatDynamicContext';
import { useChatSidebarFullscreen } from './hooks/useChatSidebarFullscreen';
import { useChatSidebarSessionSetup } from './hooks/useChatSidebarSessionSetup';
import { useChatSidebarTurns } from './hooks/useChatSidebarTurns';
import { useStreamBuffer } from '../../hooks/useTokenBuffer';
import { useLogs } from '../../store/LogStore';
import { useAuth } from '../../contexts/AuthContext';
import { removeStorageKeys } from '../../services/storage/workspaceStorage';
import { ModePillarId, SpecialistAgentId } from './constants/cloudTools';

export { ArcAgentIcon } from '../Common/ArcAgentIcon';

interface ChatSidebarProps {
    isOpen?: boolean;
    onStartLive: () => void;
    width: number;
    onUpdateFile: (name: string, content: string) => void;
    onCreateFile: (name?: string, content?: string) => Promise<string | undefined>;
    controlPanelConfig: ControlPanelState;
    onUpdateControlPanel: (config: ControlPanelState) => void;
    history: ChatMessage[];
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
    uiState?: UIState;
    isResizing?: boolean;
    isCentered?: boolean;
    isCommandPanelOpen?: boolean;
    isTransitioningMode?: boolean;
    projectId?: string;
    projectPath?: string;
    showToast: (message: string, type?: 'error' | 'warning' | 'success' | 'info') => void;
    openedFiles?: string[];
    lockedmodePillar?: ModePillarId;
    specialistAgentId?: SpecialistAgentId;
    sidebarId?: string;
    isActive?: boolean;
}

export const ChatSidebar: React.FC<ChatSidebarProps> = React.memo(({
    isOpen = true,
    onStartLive,
    onUpdateFile,
    controlPanelConfig,
    history,
    onUpdateHistory,
    uiState,
    isResizing = false,
    sidebarId = 'arc-agent',
    projectId: propProjectId,
    projectPath,
    showToast,
    lockedmodePillar,
    isCentered = false,
    isCommandPanelOpen = true,
    specialistAgentId,
    isActive = true,
}) => {
    const { user, setLoginModalOpen } = useAuth();
    const rawLogs = useLogs('terminal');
    const terminalLogs = useMemo(() => rawLogs.map((l) => l.message), [rawLogs]);
    const isDataCore = specialistAgentId === 'DATACORE' || specialistAgentId === 'KNOWLEDGE';

    const [isHistoryLoading, setIsHistoryLoading] = useState(false);
    const [lastHistoryHash, setLastHistoryHash] = useState<string | null>(null);
    const autoHealCountRef = useRef(0);
    const [historyMismatch, setHistoryMismatch] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [reasoningText, setReasoningText] = useState('');
    const [cloudRunStatus, setCloudRunStatus] = useState<string>('idle');
    const [showSessionHistory, setShowSessionHistory] = useState(false);

    const prevCommandPanelOpen = useRef(isCommandPanelOpen);
    useEffect(() => {
        prevCommandPanelOpen.current = isCommandPanelOpen;
    }, [isCommandPanelOpen]);

    const { pendingDynamicSkillsRef, pendingDynamicMCPRef } = useChatDynamicContext({ history });
    const {
        autonomyMode,
        setAutonomyMode,
        restrictedTools,
        hilWhitelist,
        handleToggleRestrictedTool,
        handleRemoveWhitelistedTool,
    } = useChatAutonomy();

    const streamBuffer = useStreamBuffer();
    const setup = useChatSidebarSessionSetup({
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
    });

    const messagesEndRef = useRef<HTMLDivElement>(null);
    const handleSendRef = useRef<((text: string, blocks?: ContentBlock[], options?: { fromQueue?: boolean; remainingQueueCount?: number }) => Promise<void> | void) | null>(null);

    const turns = useChatSidebarTurns({
        isActive,
        isLoading,
        setIsLoading,
        activeSessionId: setup.activeSessionId,
        sessionIdRef: setup.sessionIdRef,
        adkSessionIdRef: setup.adkSessionIdRef,
        streamingMsgIdRef: setup.streamingMsgIdRef,
        history,
        historyRef: setup.historyRef,
        onUpdateHistory,
        persistDisplayedHistory: setup.persistDisplayedHistory,
        localChatProjectId: setup.localChatProjectId,
        localSnapshotKey: setup.localSnapshotKey,
        projectPath,
        sidebarId,
        isDataCore,
        isCommandPanelOpen,
        specialistAgentId,
        modePillar: setup.modePillar,
        applymodePillar: setup.applymodePillar,
        uiState,
        chatIdentity: setup.chatIdentity,
        pendingDynamicSkillsRef,
        pendingDynamicMCPRef,
        selectedModel: setup.selectedModel,
        availableModels: setup.availableModels,
        streamBuffer,
        displayStatus: setup.displayStatus,
        restoreInProgressRef: setup.restoreInProgressRef,
        autoHealCountRef,
        user,
        setLoginModalOpen,
        ensureActiveSessionId: setup.sessionManager.ensureActiveSessionId,
        fileMetadata: setup.fileMetadata,
        onUpdateFile,
        deleteSessionDescriptor: setup.sessionManager.deleteSessionDescriptor,
        setActiveSession: setup.setActiveSession,
        setSessionDescriptors: setup.sessionManager.setSessionDescriptors,
        setIsHistoryLoading,
        setShowSessionHistory,
        showConfirm: setup.modals.showConfirm,
        showToast,
        setReasoningText,
        setLiveTurnUsage: setup.setLiveTurnUsage,
        setCloudRunStatus,
        lastHistoryHash,
        setLastHistoryHash,
        historyMismatch,
        setHistoryMismatch,
        refreshUsageSummary: setup.refreshUsageSummary,
        onMobileConnectedChange: setup.setIsMobileConnected,
        handleSendRef,
    });

    const { showFullscreenChatOverlay, fullscreenAgentLabel } = useChatSidebarFullscreen({
        isActive,
        isLoading,
        setIsLoading,
        isDataCore,
        specialistAgentId,
        activeSessionId: setup.activeSessionId,
        adkSessionIdRef: setup.adkSessionIdRef,
        sessionIdRef: setup.sessionIdRef,
        handleSendRef,
        handleAddToQueue: turns.handleAddToQueue,
        onUpdateHistory,
    });

    const hasVisibleStreamingMessage = useMemo(() => history.some((msg) => msg.isStreaming), [history]);
    const isHeroEmptyState = (!history || history.length === 0) && !isCommandPanelOpen && isCentered;
    const isAnyEmptyState = !history || history.length === 0;

    const renderEmptyStateSuggestions = () => (
        <ChatEmptySuggestions
            specialistAgentId={specialistAgentId}
            modePillar={setup.modePillar}
            lockedmodePillar={lockedmodePillar}
            onSend={turns.handleSend}
            onOpenYouTubeModal={() => setup.modals.setShowYouTubeModal(true)}
        />
    );

    const renderChatInputArea = (isHero: boolean = false) => (
        <ChatInputArea
            variant={
                isDataCore
                    ? 'datacore'
                    : setup.modePillar === 'SHOPPEE' || specialistAgentId === 'SHOPPEE'
                    ? 'shoppee'
                    : 'default'
            }
            isActive={isActive}
            isHeroState={isHero}
            specialistAgentId={
                specialistAgentId ||
                (setup.modePillar === 'SHOPPEE'
                    ? 'SHOPPEE'
                    : setup.modePillar === 'PICO'
                    ? 'PICO'
                    : setup.modePillar === 'OFFICE'
                    ? 'OFFICE'
                    : setup.modePillar === 'DATACORE' || setup.modePillar === 'KNOWLEDGE'
                    ? 'KNOWLEDGE'
                    : undefined)
            }
            sessionId={setup.activeSessionId}
            projectId={setup.chatIdentity.projectId || propProjectId}
            chatHistory={history}
            sidebarId={sidebarId}
            onSend={turns.handleSend}
            onStop={turns.stopGeneration}
            onStartLive={async () => {
                await setup.sessionManager.ensureSessionForVoice();
                onStartLive();
            }}
            isLoading={isLoading}
            fileMetadata={setup.fileMetadata}
            terminalLogs={terminalLogs}
            queuedComments={turns.queuedComments}
            onDeleteComment={turns.handleDeleteComment}
            onEditComment={turns.handleEditComment}
            onSendImmediateComment={turns.handleSendImmediateComment}
            onAddToQueue={turns.handleAddToQueue}
            queueMode={turns.queueMode}
            onReorderComments={turns.handleReorderComments}
            selectedModel={setup.selectedModel}
            availableModels={setup.availableModels}
            onModelChange={setup.setSelectedModel}
        />
    );

    return (
        <aside
            className={`flex flex-col relative z-20 h-full overflow-hidden smooth-panel-gradient rounded-2xl border-0 ${
                isAnyEmptyState
                    ? 'shadow-panel-floating'
                    : isCentered
                    ? 'shadow-panel-floating'
                    : 'shadow-panel'
            }`}
            style={{
                width: '100%',
                maxWidth: '100%',
                minWidth: 0,
                pointerEvents: isOpen ? 'auto' : 'none',
                overflow: 'hidden',
                contain: 'layout',
                willChange: isResizing ? 'auto' : 'max-width',
                transition: isResizing ? 'none' : 'max-width 0.14s cubic-bezier(0.16, 1, 0.3, 1)',
            }}
        >
            <ChatHeaderToolbar
                specialistAgentId={specialistAgentId}
                modePillar={setup.modePillar}
                isDataCore={isDataCore}
                isMobileConnected={setup.isMobileConnected}
                activeSessionId={setup.activeSessionId}
                showSettings={setup.settings.showSettings}
                onToggleSettings={() => setup.settings.setShowSettings(!setup.settings.showSettings)}
                onClearHistory={turns.clearHistory}
                onOpenMemoryVault={() => {
                    setup.modals.setShowMemoryVaultModal(true);
                    setup.modals.setHasNewVaultItem(false);
                    removeStorageKeys('arc_new_vault_item');
                }}
                hasNewVaultItem={setup.modals.hasNewVaultItem}
                isCentered={isCentered}
                lockedmodePillar={lockedmodePillar}
                onOpenSessionHistory={() => setShowSessionHistory(true)}
            />

            <div className="flex-1 relative overflow-hidden">
                {!isCentered && !isAnyEmptyState && (
                    <div
                        className="absolute top-0 left-0 right-0 h-6 pointer-events-none z-20"
                        style={{ background: 'var(--gradient-fade-top)' }}
                    />
                )}
                <div
                    ref={setup.chatContainerRef}
                    onScroll={setup.handleScroll}
                    className={`absolute inset-0 flex flex-col overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] custom-scrollbar px-4 pt-4 text-text-primary chat-scroll-container vignette-chat ${
                        isHeroEmptyState ? 'pb-6' : isAnyEmptyState ? 'pb-24' : 'pb-28'
                    }`}
                    style={{ scrollBehavior: 'auto', overflowAnchor: isAnyEmptyState ? 'none' : 'auto' }}
                >
                    <ChatMessageListViewport
                        sidebarId={sidebarId}
                        history={history}
                        visibleWindowCount={setup.visibleWindowCount}
                        activeSessionId={setup.activeSessionId}
                        streamBuffer={streamBuffer}
                        streamingMsgId={setup.streamingMsgIdRef.current}
                        isHeroEmptyState={isHeroEmptyState}
                        arcIdeLogo={arcIdeLogo}
                        arcWordmark={arcWordmark}
                        renderEmptyStateSuggestions={renderEmptyStateSuggestions}
                        renderChatInputArea={showFullscreenChatOverlay ? undefined : renderChatInputArea}
                        isLoading={isLoading}
                        cloudRunStatus={cloudRunStatus}
                        displayStatus={setup.displayStatus}
                        hasVisibleStreamingMessage={hasVisibleStreamingMessage}
                        onDeleteMessage={turns.handleDeleteMessage}
                        onEditLastMessage={turns.handleEditLastMessage}
                        onApplyCode={turns.handleApplyCode}
                        onRetry={turns.handleRetryMessage}
                        onContinue={turns.handleContinue}
                        onRestore={turns.handleRestore}
                        onUpdateMessage={turns.handleUpdateMessage}
                        onSendMessage={turns.handleSend}
                        enableUpcomingSuggestions={setup.settings.enableIntentSuggestions}
                        messagesEndRef={messagesEndRef}
                    />
                </div>
                {!showFullscreenChatOverlay && (
                    <ChatFloatingInputContainer
                        isHeroEmptyState={isHeroEmptyState}
                        isScrolledUp={setup.isScrolledUp}
                        onScrollToBottom={() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })}
                        renderChatInputArea={renderChatInputArea}
                        isAnyEmptyState={isAnyEmptyState}
                    />
                )}
            </div>

            <ChatSidebarOverlays
                showSessionHistory={showSessionHistory}
                setShowSessionHistory={setShowSessionHistory}
                isDataCore={isDataCore}
                currentSessionId={setup.activeSessionId}
                groupedSessions={setup.sessionManager.groupedSessions}
                createNewSession={setup.sessionManager.createNewSession}
                switchToSession={setup.sessionManager.switchToSession}
                handleRenameSession={setup.sessionManager.handleRenameSession}
                deleteSessionDescriptor={setup.sessionManager.deleteSessionDescriptor}
                showConfirm={setup.modals.showConfirm}
                showSettings={setup.settings.showSettings}
                setShowSettings={setup.settings.setShowSettings}
                activeSessionId={setup.activeSessionId}
                availableModels={setup.availableModels}
                selectedModel={setup.selectedModel}
                setSelectedModel={setup.setSelectedModel}
                contextPercentage={setup.contextPercentage}
                currentSessionUsage={setup.currentSessionUsage}
                autonomyMode={autonomyMode}
                setAutonomyMode={setAutonomyMode}
                restrictedTools={restrictedTools}
                handleToggleRestrictedTool={handleToggleRestrictedTool}
                hilWhitelist={hilWhitelist}
                handleRemoveWhitelistedTool={handleRemoveWhitelistedTool}
                contextPruning={setup.settings.contextPruning}
                setContextPruning={setup.settings.setContextPruning}
                isCompacting={setup.settings.isCompacting}
                handleCompactNow={setup.settings.handleCompactNow}
                enableIntentSuggestions={setup.settings.enableIntentSuggestions}
                setEnableIntentSuggestions={setup.settings.setEnableIntentSuggestions}
                showToast={showToast}
                showFullscreenChatOverlay={showFullscreenChatOverlay}
                isLoading={isLoading}
                cloudRunStatus={cloudRunStatus}
                displayStatus={setup.displayStatus}
                reasoningText={reasoningText}
                history={history}
                streamBuffer={streamBuffer}
                streamingMsgId={setup.streamingMsgIdRef.current}
                queuedCount={turns.queuedComments.length}
                fullscreenAgentLabel={fullscreenAgentLabel}
                sidebarId={sidebarId}
                visibleWindowCount={setup.visibleWindowCount}
                hasVisibleStreamingMessage={hasVisibleStreamingMessage}
                renderEmptyStateSuggestions={renderEmptyStateSuggestions}
                renderChatInputArea={renderChatInputArea}
                handleDeleteMessage={turns.handleDeleteMessage}
                handleEditLastMessage={turns.handleEditLastMessage}
                stableApplyCode={turns.handleApplyCode}
                handleRetryMessage={turns.handleRetryMessage}
                handleContinue={turns.handleContinue}
                handleRestore={turns.handleRestore}
                handleUpdateMessage={turns.handleUpdateMessage}
                handleSendMessage={turns.handleSend}
                showYouTubeModal={setup.modals.showYouTubeModal}
                setShowYouTubeModal={setup.modals.setShowYouTubeModal}
                youtubeModalUrl={setup.modals.youtubeModalUrl}
                setYoutubeModalUrl={setup.modals.setYoutubeModalUrl}
                handleAddYouTubeContext={setup.handleAddYouTubeContext}
                showMemoryVaultModal={setup.modals.showMemoryVaultModal}
                setShowMemoryVaultModal={setup.modals.setShowMemoryVaultModal}
                confirmDialog={setup.modals.confirmDialog}
                dismissConfirm={setup.modals.dismissConfirm}
            />
        </aside>
    );
});
