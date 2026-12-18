import { useState, useEffect, useCallback } from 'react';
import { safeLocalStorageSet } from '../../../utils/lifecycleDisposable';
import { arcConfigManager } from '../../../services/config/arcConfigManager';
import { ChatMessage } from '../../../types';
import { MemoryManager, RECENT_MESSAGES_PRESERVE } from '../../../services/agents/core/MemoryManager';
import { resolveActiveBYOKProvider } from '../../../services/agents/core/resolveActiveProvider';
import { chatSessionCache } from '../../../store/chatSessionCache';

export interface UseChatAgentSettingsOptions {
    activeSessionId?: string;
    projectPath?: string;
    projectId?: string;
    isDataCore?: boolean;
    history: ChatMessage[];
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
    persistDisplayedHistory?: (
        messagesToSave: ChatMessage[],
        explicitSessionId?: string,
        options?: { syncCloud?: boolean; forceTruncate?: boolean; isFinal?: boolean }
    ) => Promise<void>;
    showToast: (message: string, type: 'error' | 'warning' | 'success' | 'info') => void;
}

export interface UseChatAgentSettingsReturn {
    showSettings: boolean;
    setShowSettings: React.Dispatch<React.SetStateAction<boolean>>;
    openRouterApiKey: string;
    setOpenRouterApiKey: React.Dispatch<React.SetStateAction<string>>;
    showLiveTranscripts: boolean;
    setShowLiveTranscripts: React.Dispatch<React.SetStateAction<boolean>>;
    enableIntentSuggestions: boolean;
    setEnableIntentSuggestions: React.Dispatch<React.SetStateAction<boolean>>;
    contextPruning: boolean;
    setContextPruning: React.Dispatch<React.SetStateAction<boolean>>;
    responseStyle: 'creative' | 'balanced' | 'precise';
    setResponseStyle: React.Dispatch<React.SetStateAction<'creative' | 'balanced' | 'precise'>>;
    isCompacting: boolean;
    handleCompactNow: () => Promise<void>;
}

export function useChatAgentSettings({
    activeSessionId,
    projectPath,
    projectId,
    isDataCore,
    history,
    onUpdateHistory,
    persistDisplayedHistory,
    showToast,
}: UseChatAgentSettingsOptions): UseChatAgentSettingsReturn {
    const [showSettings, setShowSettings] = useState(false);

    const [openRouterApiKey, setOpenRouterApiKeyState] = useState<string>(() => {
        if (typeof localStorage === 'undefined') return '';
        return localStorage.getItem('openrouter_api_key') || '';
    });

    const [showLiveTranscripts, setShowLiveTranscriptsState] = useState<boolean>(() => {
        if (typeof localStorage === 'undefined') return true;
        return localStorage.getItem('arc_voice_show_transcripts') !== 'false';
    });

    const [enableIntentSuggestions, setEnableIntentSuggestionsState] = useState<boolean>(() => {
        if (typeof localStorage === 'undefined') return true;
        return localStorage.getItem('arc-enable_intent_suggestions') !== 'false';
    });

    const [contextPruning, setContextPruningState] = useState<boolean>(() => {
        if (typeof localStorage === 'undefined') return true;
        return localStorage.getItem('arc-context-pruning') !== 'false';
    });

    const [responseStyle, setResponseStyleState] = useState<'creative' | 'balanced' | 'precise'>(() => {
        if (typeof localStorage === 'undefined') return 'balanced';
        return (localStorage.getItem('arc-response-style') as any) || 'balanced';
    });

    useEffect(() => {
        const applyConfig = (cfg: ReturnType<typeof arcConfigManager.getConfig>) => {
            if (!cfg?.agent) return;
            setOpenRouterApiKeyState(cfg.agent.openrouter_api_key || '');
            setShowLiveTranscriptsState(Boolean(cfg.agent.show_transcripts));
            setEnableIntentSuggestionsState(Boolean(cfg.agent.enable_intent_suggestions));
            setContextPruningState(Boolean(cfg.agent.context_pruning));
            if (
                cfg.agent.response_style === 'creative' ||
                cfg.agent.response_style === 'balanced' ||
                cfg.agent.response_style === 'precise'
            ) {
                setResponseStyleState(cfg.agent.response_style);
            }
        };
        if (arcConfigManager.hasInitialized()) {
            applyConfig(arcConfigManager.getConfig());
        }
        return arcConfigManager.subscribe(applyConfig);
    }, []);

    const setOpenRouterApiKey: React.Dispatch<React.SetStateAction<string>> = useCallback((action) => {
        setOpenRouterApiKeyState((prev) => {
            const next = typeof action === 'function' ? action(prev) : action;
            if (typeof localStorage !== 'undefined') {
                safeLocalStorageSet('openrouter_api_key', next);
            }
            arcConfigManager.set('agent', 'openrouter_api_key', next, { debounceMs: 250 });
            return next;
        });
    }, []);

    const setShowLiveTranscripts: React.Dispatch<React.SetStateAction<boolean>> = useCallback((action) => {
        setShowLiveTranscriptsState((prev) => {
            const next = typeof action === 'function' ? action(prev) : action;
            if (typeof localStorage !== 'undefined') {
                safeLocalStorageSet('arc_voice_show_transcripts', String(next));
            }
            arcConfigManager.set('agent', 'show_transcripts', next);
            return next;
        });
    }, []);

    const setEnableIntentSuggestions: React.Dispatch<React.SetStateAction<boolean>> = useCallback((action) => {
        setEnableIntentSuggestionsState((prev) => {
            const next = typeof action === 'function' ? action(prev) : action;
            if (typeof localStorage !== 'undefined') {
                safeLocalStorageSet('arc-enable_intent_suggestions', String(next));
            }
            arcConfigManager.set('agent', 'enable_intent_suggestions', next);
            return next;
        });
    }, []);

    const setContextPruning: React.Dispatch<React.SetStateAction<boolean>> = useCallback((action) => {
        setContextPruningState((prev) => {
            const next = typeof action === 'function' ? action(prev) : action;
            if (typeof localStorage !== 'undefined') {
                safeLocalStorageSet('arc-context-pruning', String(next));
            }
            arcConfigManager.set('agent', 'context_pruning', next);
            return next;
        });
    }, []);

    const setResponseStyle: React.Dispatch<React.SetStateAction<'creative' | 'balanced' | 'precise'>> = useCallback((action) => {
        setResponseStyleState((prev) => {
            const next = typeof action === 'function' ? action(prev) : action;
            if (typeof localStorage !== 'undefined') {
                safeLocalStorageSet('arc-response-style', next);
            }
            arcConfigManager.set('agent', 'response_style', next);
            return next;
        });
    }, []);

    const [isCompacting, setIsCompacting] = useState(false);

    const handleCompactNow = async () => {
        if (isCompacting) return;
        setIsCompacting(true);
        try {
            if (history && history.length > RECENT_MESSAGES_PRESERVE + 2) {
                showToast('Archiving & compacting context...', 'info');
                const resolved = await resolveActiveBYOKProvider(activeSessionId || 'manual-compact').catch(() => null);
                const mm = new MemoryManager({
                    sessionNamespace: activeSessionId || 'default',
                    model: resolved?.model,
                    projectRoot: projectPath,
                    projectId,
                });
                const compResult = await mm.compactChatHistory(history, {
                    client: resolved?.provider,
                    model: resolved?.model,
                    projectRoot: projectPath,
                    projectId,
                    force: true,
                });
                if (compResult.didCompress) {
                    await onUpdateHistory(compResult.compressedHistory);
                    if (activeSessionId) {
                        chatSessionCache.set(activeSessionId, compResult.compressedHistory);
                        if (persistDisplayedHistory) {
                            await persistDisplayedHistory(compResult.compressedHistory, activeSessionId, {
                                syncCloud: !isDataCore,
                                forceTruncate: true,
                                isFinal: true,
                            });
                        }
                    }
                    const archiveNote = compResult.archivePath ? ` · ${compResult.archivedMessageCount} archived` : '';
                    showToast(`Context compacted (saved ~${compResult.tokensSaved} tokens${archiveNote})`, 'success');
                } else {
                    showToast('Context is already compact', 'info');
                }
            } else {
                showToast('Context is already compact', 'info');
            }
        } catch (err: any) {
            showToast(`Compaction failed: ${err?.message || 'Unknown error'}`, 'error');
        } finally {
            setIsCompacting(false);
        }
    };

    return {
        showSettings,
        setShowSettings,
        openRouterApiKey,
        setOpenRouterApiKey,
        showLiveTranscripts,
        setShowLiveTranscripts,
        enableIntentSuggestions,
        setEnableIntentSuggestions,
        contextPruning,
        setContextPruning,
        responseStyle,
        setResponseStyle,
        isCompacting,
        handleCompactNow,
    };
}
