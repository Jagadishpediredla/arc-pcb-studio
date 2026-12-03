import React from 'react';
import { ChatMessage } from '../../types';
import { chatSessionCache } from '../../store/chatSessionCache';
import { StreamBuffer } from '../../hooks/useTokenBuffer';
import { writeStorageString } from '../../services/storage/workspaceStorage';
import { arcConfigManager } from '../../services/config/arcConfigManager';
import { ChatModalsContainer } from './modals/ChatModalsContainer';
import { ChatSessionHistoryPanel } from './history/ChatSessionHistoryPanel';
import { ChatAgentSettingsPanel } from './settings/ChatAgentSettingsPanel';
import { FullscreenFloatingChatOverlay } from './input/FullscreenFloatingChatOverlay';
import { ChatMessageListViewport } from './viewport/ChatMessageListViewport';
import arcIdeLogo from '../../assets/arc-ide-dark.png';

interface ChatSidebarOverlaysProps {
    showSessionHistory: boolean;
    setShowSessionHistory: (open: boolean) => void;
    isDataCore: boolean;
    currentSessionId: string;
    groupedSessions: any;
    createNewSession: () => void;
    switchToSession: (sid: string) => void;
    handleRenameSession: (sid: string, name: string) => void;
    deleteSessionDescriptor: (sid: string) => void;
    showConfirm: (
        title: string,
        message: string,
        onConfirm: () => void,
        variant?: 'danger' | 'warning' | 'primary',
        note?: string
    ) => void;
    showSettings: boolean;
    setShowSettings: (open: boolean) => void;
    activeSessionId: string;
    availableModels: any[];
    selectedModel: string;
    setSelectedModel: (model: string) => void;
    contextPercentage: number;
    currentSessionUsage: any;
    autonomyMode: any;
    setAutonomyMode: (mode: any) => void;
    restrictedTools: any;
    handleToggleRestrictedTool: (tool: string) => void;
    hilWhitelist: any;
    handleRemoveWhitelistedTool: (tool: string) => void;
    contextPruning: any;
    setContextPruning: (val: any) => void;
    isCompacting: boolean;
    handleCompactNow: () => void;
    enableIntentSuggestions: boolean;
    setEnableIntentSuggestions: (val: boolean) => void;
    showToast: (message: string, type?: 'error' | 'warning' | 'success' | 'info') => void;
    showFullscreenChatOverlay: boolean;
    isLoading: boolean;
    cloudRunStatus: string;
    displayStatus: any;
    reasoningText: string;
    history: ChatMessage[];
    streamBuffer: StreamBuffer;
    streamingMsgId: string | null;
    queuedCount: number;
    fullscreenAgentLabel: string;
    sidebarId: string;
    visibleWindowCount: number;
    hasVisibleStreamingMessage: boolean;
    renderEmptyStateSuggestions: () => React.ReactNode;
    renderChatInputArea: (isHero?: boolean) => React.ReactNode;
    handleDeleteMessage: (id: any) => void | Promise<void>;
    handleEditLastMessage: (id: string, text: string) => void;
    stableApplyCode: (code: string, language?: any) => void;
    handleRetryMessage: (msg: ChatMessage) => void;
    handleContinue: (msgId: string) => void;
    handleSendMessage?: (text: string) => void | Promise<void>;
    handleRestore: (targetMessageId: any, commitId?: string) => void | Promise<void>;
    handleUpdateMessage: (id: string, newText: string) => void;
    showYouTubeModal: boolean;
    setShowYouTubeModal: (open: boolean) => void;
    youtubeModalUrl: string;
    setYoutubeModalUrl: (url: string) => void;
    handleAddYouTubeContext: (url: string, onProgress?: (status: string) => void) => Promise<any>;
    showMemoryVaultModal: boolean;
    setShowMemoryVaultModal: (open: boolean) => void;
    confirmDialog: any;
    dismissConfirm: () => void;
}

export const ChatSidebarOverlays: React.FC<ChatSidebarOverlaysProps> = ({
    showSessionHistory,
    setShowSessionHistory,
    isDataCore,
    currentSessionId,
    groupedSessions,
    createNewSession,
    switchToSession,
    handleRenameSession,
    deleteSessionDescriptor,
    showConfirm,
    showSettings,
    setShowSettings,
    activeSessionId,
    availableModels,
    selectedModel,
    setSelectedModel,
    contextPercentage,
    currentSessionUsage,
    autonomyMode,
    setAutonomyMode,
    restrictedTools,
    handleToggleRestrictedTool,
    hilWhitelist,
    handleRemoveWhitelistedTool,
    contextPruning,
    setContextPruning,
    isCompacting,
    handleCompactNow,
    enableIntentSuggestions,
    setEnableIntentSuggestions,
    showToast,
    showFullscreenChatOverlay,
    isLoading,
    cloudRunStatus,
    displayStatus,
    reasoningText,
    history,
    streamBuffer,
    streamingMsgId,
    queuedCount,
    fullscreenAgentLabel,
    sidebarId,
    visibleWindowCount,
    hasVisibleStreamingMessage,
    renderEmptyStateSuggestions,
    renderChatInputArea,
    handleDeleteMessage,
    handleEditLastMessage,
    stableApplyCode,
    handleRetryMessage,
    handleContinue,
    handleSendMessage,
    handleRestore,
    handleUpdateMessage,
    showYouTubeModal,
    setShowYouTubeModal,
    youtubeModalUrl,
    setYoutubeModalUrl,
    handleAddYouTubeContext,
    showMemoryVaultModal,
    setShowMemoryVaultModal,
    confirmDialog,
    dismissConfirm,
}) => (
    <>
        <ChatSessionHistoryPanel
            isOpen={showSessionHistory}
            isDataCore={isDataCore}
            currentSessionId={currentSessionId}
            groupedSessions={groupedSessions}
            onClose={() => setShowSessionHistory(false)}
            onCreateSession={() => createNewSession()}
            onSwitchSession={(sid) => switchToSession(sid)}
            onRenameSession={(sid, name) => handleRenameSession(sid, name)}
            onDeleteSession={(sid, name) => {
                showConfirm(
                    'Delete Session',
                    `Permanently delete "${name}"?`,
                    () => deleteSessionDescriptor(sid),
                    'danger'
                );
            }}
        />

        <ChatAgentSettingsPanel
            isOpen={showSettings}
            onClose={() => setShowSettings(false)}
            activeSessionId={activeSessionId}
            availableModels={availableModels}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            contextPercentage={contextPercentage}
            currentSessionUsage={currentSessionUsage}
            autonomyMode={autonomyMode}
            onSelectAutonomyMode={(optId) => {
                writeStorageString('arc-agent-autonomy', optId);
                arcConfigManager.set('agent', 'autonomy_mode', optId);
                setAutonomyMode(optId);
                window.dispatchEvent(new CustomEvent('arc-hil-state-change'));
            }}
            restrictedTools={restrictedTools}
            onToggleRestrictedTool={handleToggleRestrictedTool}
            hilWhitelist={hilWhitelist}
            onRemoveWhitelistedTool={handleRemoveWhitelistedTool}
            contextPruning={contextPruning}
            onChangeContextPruning={(next) => {
                setContextPruning(next);
                writeStorageString('arc-context-pruning', String(next));
            }}
            isCompacting={isCompacting}
            onCompactNow={handleCompactNow}
            enableIntentSuggestions={enableIntentSuggestions}
            onChangeEnableIntentSuggestions={setEnableIntentSuggestions}
            showToast={(message, type) => showToast(message, type)}
        />

        {showFullscreenChatOverlay && (
            <FullscreenFloatingChatOverlay
                isVisible={showFullscreenChatOverlay}
                isLoading={isLoading}
                cloudRunStatus={cloudRunStatus}
                displayStatus={displayStatus}
                reasoningText={reasoningText}
                history={history}
                streamBuffer={(activeSessionId && chatSessionCache.getStreamBuffer(activeSessionId)) || streamBuffer}
                streamingMsgId={streamingMsgId}
                queuedCount={queuedCount}
                agentLabel={fullscreenAgentLabel}
                renderExpandedThread={(overlayEndRef) => (
                    <ChatMessageListViewport
                        sidebarId={sidebarId}
                        history={history}
                        visibleWindowCount={visibleWindowCount}
                        activeSessionId={activeSessionId}
                        streamBuffer={streamBuffer}
                        streamingMsgId={streamingMsgId}
                        isHeroEmptyState={false}
                        arcIdeLogo={arcIdeLogo}
                        renderEmptyStateSuggestions={renderEmptyStateSuggestions}
                        isLoading={isLoading}
                        cloudRunStatus={cloudRunStatus}
                        displayStatus={displayStatus}
                        hasVisibleStreamingMessage={hasVisibleStreamingMessage}
                        onDeleteMessage={handleDeleteMessage}
                        onEditLastMessage={handleEditLastMessage}
                        onApplyCode={stableApplyCode}
                        onRetry={handleRetryMessage}
                        onContinue={handleContinue}
                        onRestore={handleRestore}
                        onUpdateMessage={handleUpdateMessage}
                        onSendMessage={handleSendMessage}
                        enableUpcomingSuggestions={enableIntentSuggestions}
                        messagesEndRef={overlayEndRef}
                    />
                )}
            >
                {renderChatInputArea(false)}
            </FullscreenFloatingChatOverlay>
        )}

        <ChatModalsContainer
            showYouTubeModal={showYouTubeModal}
            setShowYouTubeModal={setShowYouTubeModal}
            youtubeModalUrl={youtubeModalUrl}
            setYoutubeModalUrl={setYoutubeModalUrl}
            onAddYouTubeContext={handleAddYouTubeContext}
            showMemoryVaultModal={showMemoryVaultModal}
            setShowMemoryVaultModal={setShowMemoryVaultModal}
            confirmDialog={confirmDialog}
            dismissConfirm={dismissConfirm}
        />
    </>
);
