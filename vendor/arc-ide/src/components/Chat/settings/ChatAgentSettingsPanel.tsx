import React, { useState, useEffect, useCallback } from 'react';
import { AgentAutonomyMode, adkClient } from '../../../services/adk/adkClient';
import { AgentIntelligenceIcon } from '../../Common/AgentIntelligenceIcon';
import { ContextWindowPill } from '../ContextWindowPill';
import { copyToClipboard } from '../../../utils/clipboard';
import { arcToast } from '../../../utils/toast';
import { getCompatStorage, setCompatStorage } from '../../../utils/arcStorage';
import { EchoVoiceSettingsControls } from '../../Settings/EchoVoiceSettingsControls';
import { ChatAgentSettingsPreferencesCard } from './ChatAgentSettingsPreferencesCard';
import { ARC_TIER_MODELS, resolveModelDisplayName } from '../../../constants/arcTierModels';
import { ArcTierEmblem } from '../input/ArcTierEmblem';
import { arcConfigManager } from '../../../services/config/arcConfigManager';
import { FiveHourWindowSnapshot, formatCredits, formatResetCountdown, loadCachedFiveHourWindow, openSettingsCreditsTab, resolveLiveFiveHourWindow, saveCachedFiveHourWindow } from '../../../utils/creditsFormatter';

export interface ChatAgentSettingsPanelProps {
    isOpen: boolean;
    onClose: () => void;
    activeSessionId?: string;
    availableModels: Array<{ id: string; name: string }>;
    selectedModel: string;
    onSelectModel: (modelId: string) => void;
    contextPercentage: number;
    currentSessionUsage: {
        normal: number;
        cached: number;
        output: number;
        total: number;
    };
    autonomyMode: AgentAutonomyMode;
    onSelectAutonomyMode: (mode: AgentAutonomyMode) => void;
    restrictedTools: string[];
    onToggleRestrictedTool: (toolName: string) => void;
    hilWhitelist: string[];
    onRemoveWhitelistedTool: (toolName: string) => void;
    contextPruning: boolean;
    onChangeContextPruning: (pruning: boolean) => void;
    isCompacting: boolean;
    onCompactNow: () => void;
    enableIntentSuggestions: boolean;
    onChangeEnableIntentSuggestions: (enabled: boolean) => void;
    showToast?: (message: string, type: 'error' | 'warning' | 'success') => void;
}

export const ChatAgentSettingsPanel: React.FC<ChatAgentSettingsPanelProps> = React.memo(({
    isOpen,
    onClose,
    activeSessionId,
    availableModels,
    selectedModel,
    onSelectModel,
    contextPercentage,
    currentSessionUsage,
    autonomyMode,
    onSelectAutonomyMode,
    restrictedTools,
    onToggleRestrictedTool,
    hilWhitelist,
    onRemoveWhitelistedTool,
    contextPruning,
    onChangeContextPruning,
    isCompacting,
    onCompactNow,
    enableIntentSuggestions,
    onChangeEnableIntentSuggestions,
    showToast
}) => {
    const [showModelMenu, setShowModelMenu] = useState(false);
    const [showAutonomyMenu, setShowAutonomyMenu] = useState(false);
    const [showOtherModelsInSettings, setShowOtherModelsInSettings] = useState(false);
    const [queueMode, setQueueMode] = useState<'queue' | 'immediate'>(() => {
        return (localStorage.getItem('arc_agent_queue_mode') as 'queue' | 'immediate') || 'queue';
    });

    const [subAgentShiftMode, setSubAgentShiftMode] = useState<'auto_shift' | 'keep_main_agent'>(() => {
        try {
            return (localStorage.getItem('arc_subagent_shift_mode') as 'auto_shift' | 'keep_main_agent') || 'auto_shift';
        } catch {
            return 'auto_shift';
        }
    });

    useEffect(() => {
        const handleQueueModeChange = (e: any) => {
            if (e?.detail?.mode) {
                setQueueMode(e.detail.mode);
            }
        };
        const handleShiftModeChange = (e: any) => {
            if (e?.detail?.mode) {
                setSubAgentShiftMode(e.detail.mode);
            }
        };
        const unsubscribeConfig = arcConfigManager.subscribe((cfg) => {
            if (cfg.agent?.queue_mode === 'queue' || cfg.agent?.queue_mode === 'immediate') {
                setQueueMode(cfg.agent.queue_mode);
            }
            if (cfg.agent?.subagent_shift_mode === 'auto_shift' || cfg.agent?.subagent_shift_mode === 'keep_main_agent') {
                setSubAgentShiftMode(cfg.agent.subagent_shift_mode);
            }
        });
        window.addEventListener('arc-agent-queue-mode-change', handleQueueModeChange);
        window.addEventListener('arc-subagent-shift-mode-change', handleShiftModeChange);
        return () => {
            unsubscribeConfig();
            window.removeEventListener('arc-agent-queue-mode-change', handleQueueModeChange);
            window.removeEventListener('arc-subagent-shift-mode-change', handleShiftModeChange);
        };
    }, []);

    const handleSelectQueueMode = (mode: 'queue' | 'immediate') => {
        setQueueMode(mode);
        localStorage.setItem('arc_agent_queue_mode', mode);
        arcConfigManager.set('agent', 'queue_mode', mode);
        window.dispatchEvent(new CustomEvent('arc-agent-queue-mode-change', { detail: { mode } }));
    };

    const handleSelectShiftMode = (mode: 'auto_shift' | 'keep_main_agent') => {
        setSubAgentShiftMode(mode);
        try {
            localStorage.setItem('arc_subagent_shift_mode', mode);
        } catch {}
        arcConfigManager.set('agent', 'subagent_shift_mode', mode);
        window.dispatchEvent(new CustomEvent('arc-subagent-shift-mode-change', { detail: { mode } }));
    };

    // ── Real-time Cloud Credits mapping (identical to Settings page) ─────────
    const [userCredits, setUserCredits] = useState<number | null>(() => {
        const cached = getCompatStorage('arc_user_credits');
        return cached ? parseFloat(cached) : 0;
    });
    const [window5h, setWindow5h] = useState<FiveHourWindowSnapshot | null>(() => loadCachedFiveHourWindow());
    const [nowMs, setNowMs] = useState<number>(() => Date.now());
    const [isRefreshingCredits, setIsRefreshingCredits] = useState(false);

    const refreshUserCredits = useCallback(async (forceRefresh = false) => {
        const email = getCompatStorage('userEmail') || '';
        const uid = getCompatStorage('userId') || '';
        if (!email && !uid) return;
        setIsRefreshingCredits(true);
        try {
            const acc = await adkClient.getUserAccount({ userEmail: email, userId: uid, refresh: forceRefresh });
            if (acc && typeof acc.credits === 'number') {
                setUserCredits(acc.credits);
                setCompatStorage('arc_user_credits', String(acc.credits));
            } else {
                setUserCredits((prev) => prev ?? 0);
            }
            if (acc?.window_5h) {
                setWindow5h(acc.window_5h);
                saveCachedFiveHourWindow(acc.window_5h);
            }
        } catch (e) {
            console.warn('[ChatAgentSettings] Failed to refresh user credits:', e);
            setUserCredits((prev) => prev ?? 0);
        } finally {
            setIsRefreshingCredits(false);
        }
    }, []);

    useEffect(() => {
        const handleCreditsUpdated = (e: any) => {
            const rem = e?.detail?.remaining_credits ?? e?.detail?.balance_usd ?? e?.detail?.credits;
            if (typeof rem === 'number') {
                setUserCredits(rem);
                setCompatStorage('arc_user_credits', String(rem));
            }
            if (e?.detail?.window_5h) {
                setWindow5h(e.detail.window_5h);
                saveCachedFiveHourWindow(e.detail.window_5h);
            }
        };
        const tick = window.setInterval(() => setNowMs(Date.now()), 15_000);
        window.addEventListener('arc-credits-updated', handleCreditsUpdated);
        if (isOpen && (getCompatStorage('userEmail') || getCompatStorage('userId'))) {
            refreshUserCredits();
        }
        return () => {
            window.clearInterval(tick);
            window.removeEventListener('arc-credits-updated', handleCreditsUpdated);
        };
    }, [isOpen, refreshUserCredits]);

    if (!isOpen) return null;

    const liveWindow5h = resolveLiveFiveHourWindow(window5h, nowMs);
    const window5hCountdown = liveWindow5h?.resets_at ? formatResetCountdown(liveWindow5h.resets_at, nowMs) : null;
    const isCreditsOut = userCredits !== null && userCredits <= 0.00001;

    const notify = (msg: string, type: 'error' | 'warning' | 'success') => {
        if (showToast) showToast(msg, type);
        else arcToast.show(msg, type);
    };

    return (
        <div className="absolute inset-0 z-[100] bg-panel p-4 flex flex-col">
            {/* Header with back button + session ID */}
            <div className="flex items-center justify-between mb-3.5 shrink-0">
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => {
                            setShowModelMenu(false);
                            setShowAutonomyMenu(false);
                            onClose();
                        }}
                        className="w-7 h-7 flex items-center justify-center rounded-lg bg-card hover:bg-card-hover text-icon-secondary hover:text-text-primary transition-colors cursor-pointer border-0"
                        title="Back to Chat"
                    >
                        <span className="material-symbols-outlined text-[16px]">arrow_back</span>
                    </button>
                    <h3 className="text-[12px] font-semibold text-text-primary tracking-wider uppercase">Agent Settings</h3>
                </div>

                {activeSessionId && (
                    <button
                        type="button"
                        onClick={async () => {
                            await copyToClipboard(activeSessionId);
                            notify('Session ID copied to clipboard', 'success');
                        }}
                        className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-card hover:bg-card-hover text-[10px] font-mono text-text-secondary hover:text-text-primary cursor-pointer transition-colors border-0"
                        title="Copy Session ID"
                    >
                        <span className="truncate max-w-[120px]">{activeSessionId.slice(0, 8)}...</span>
                        <span className="material-symbols-outlined text-[12px]">content_copy</span>
                    </button>
                )}
            </div>

            <div className="space-y-3 flex-1 overflow-y-auto pr-0.5 custom-scrollbar pb-6">
                {/* Credits & 5-Hour Limit Card */}
                <div className="rounded-xl bg-card px-3.5 py-2.5 space-y-2 shadow-card border-0">
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <span className="text-[11px] font-medium text-text-secondary">Credits</span>
                            <span className="font-mono text-[14px] font-semibold text-text-primary tracking-tight">
                                {userCredits !== null ? formatCredits(userCredits) : (isRefreshingCredits ? '...' : '0')}
                            </span>
                            <span className="text-[10px] font-mono text-text-tertiary uppercase">Credits</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                            {isCreditsOut && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        onClose();
                                        openSettingsCreditsTab();
                                    }}
                                    className="h-7 px-2.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-semibold border-0 transition-colors cursor-pointer"
                                >
                                    Upgrade
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => void refreshUserCredits(true)}
                                disabled={isRefreshingCredits}
                                className="w-7 h-7 rounded-lg flex items-center justify-center bg-elevated hover:bg-elevated-hover text-icon-secondary hover:text-text-primary border-0 transition-colors disabled:opacity-50 cursor-pointer"
                                title="Refresh Credits"
                            >
                                <span className={`material-symbols-outlined text-[14px] ${isRefreshingCredits ? 'animate-spin' : ''}`}>sync</span>
                            </button>
                        </div>
                    </div>
                    {liveWindow5h && (
                        <div className="pt-1.5 border-t border-border-dim space-y-1.5">
                            <div className="flex items-center justify-between text-[11px]">
                                <span className="text-text-secondary font-medium">5-Hour Limit</span>
                                <div className="flex items-center gap-2">
                                    {window5hCountdown && liveWindow5h.remaining_percent < 100 && (
                                        <span className="text-[10px] text-text-tertiary">Resets in {window5hCountdown}</span>
                                    )}
                                    <span className={`font-mono font-semibold ${liveWindow5h.remaining_percent <= 0 ? 'text-accent-rose' : liveWindow5h.remaining_percent <= 20 ? 'text-accent-amber' : 'text-accent-emerald'}`}>
                                        {liveWindow5h.remaining_percent}%
                                    </span>
                                </div>
                            </div>
                            <div className="w-full h-1 rounded-full bg-panel overflow-hidden">
                                <div
                                    className={`h-full rounded-full transition-all duration-300 ${liveWindow5h.remaining_percent <= 0 ? 'bg-accent-rose' : liveWindow5h.remaining_percent <= 20 ? 'bg-accent-amber' : 'bg-accent-emerald'}`}
                                    style={{ width: `${Math.max(0, Math.min(100, liveWindow5h.remaining_percent))}%` }}
                                />
                            </div>
                        </div>
                    )}
                </div>
                {/* 1. Model & Autonomy */}
                <div className="bg-card rounded-xl p-3.5 space-y-3 shadow-card border-0">
                    <div className="text-[10px] font-semibold text-text-secondary uppercase tracking-wider">
                        Model & Autonomy
                    </div>

                    {/* Active Model */}
                    <div className="space-y-1">
                        <div className="relative">
                            <button
                                type="button"
                                onClick={() => {
                                    setShowModelMenu(!showModelMenu);
                                    setShowAutonomyMenu(false);
                                }}
                                className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-elevated hover:bg-elevated-hover text-[12px] text-text-primary transition-colors text-left border-0 cursor-pointer"
                            >
                                <span className="truncate font-medium">
                                    {resolveModelDisplayName(selectedModel, availableModels)}
                                </span>
                                <span className="material-symbols-outlined text-[16px] text-icon-muted ml-2 shrink-0">
                                    {showModelMenu ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
                                </span>
                            </button>

                            {showModelMenu && (
                                <div className="absolute top-full left-0 right-0 mt-1 max-h-72 overflow-y-auto custom-scrollbar rounded-xl bg-elevated shadow-popup z-50 p-1.5 space-y-1 border-0 ring-1 ring-white/[0.08]">
                                    {!showOtherModelsInSettings ? (
                                        <>
                                            {ARC_TIER_MODELS.map((tier, idx) => {
                                                const isSelected = selectedModel === tier.id;
                                                return (
                                                    <React.Fragment key={tier.id}>
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                onSelectModel(tier.id);
                                                                setShowModelMenu(false);
                                                            }}
                                                            className={`w-full flex items-center justify-between gap-2 p-1.5 rounded-lg text-left transition-colors border-0 cursor-pointer ${
                                                                isSelected ? 'bg-bg-active text-text-primary' : 'bg-transparent text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                                                            }`}
                                                        >
                                                            <div className="flex items-center gap-2 min-w-0">
                                                                <ArcTierEmblem kind={tier.kind} size="sm" />
                                                                <div className="flex flex-col min-w-0">
                                                                    <span className="text-[11.5px] font-semibold text-text-primary truncate">{tier.name}</span>
                                                                    <span className="text-[9px] font-bold uppercase tracking-wider text-text-tertiary">{tier.tag}</span>
                                                                </div>
                                                            </div>
                                                            {isSelected && <span className="material-symbols-outlined text-[13px] text-primary-bright shrink-0">check</span>}
                                                        </button>
                                                        {idx === 0 && <div className="h-px bg-white/[0.06] my-0.5" />}
                                                    </React.Fragment>
                                                );
                                            })}
                                            <button
                                                type="button"
                                                onClick={() => setShowOtherModelsInSettings(true)}
                                                className="w-full flex items-center justify-between px-2 py-1.5 mt-1 rounded-lg bg-white/[0.03] hover:bg-white/[0.07] text-[11px] font-medium text-text-secondary hover:text-text-primary border-0 cursor-pointer"
                                            >
                                                <span>Others ({availableModels.length})</span>
                                                <span className="material-symbols-outlined text-[14px]">chevron_right</span>
                                            </button>
                                        </>
                                    ) : (
                                        <>
                                            <button
                                                type="button"
                                                onClick={() => setShowOtherModelsInSettings(false)}
                                                className="w-full flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold text-text-secondary hover:text-text-primary bg-transparent border-0 cursor-pointer"
                                            >
                                                <span className="material-symbols-outlined text-[14px]">arrow_back</span>
                                                <span>Back to ARC Tiers</span>
                                            </button>
                                            {availableModels.map(m => {
                                                const isSelected = selectedModel === m.id;
                                                return (
                                                    <button
                                                        key={m.id}
                                                        type="button"
                                                        onClick={() => {
                                                            onSelectModel(m.id);
                                                            setShowModelMenu(false);
                                                            setShowOtherModelsInSettings(false);
                                                        }}
                                                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors border-0 cursor-pointer ${
                                                            isSelected ? 'bg-primary text-on-primary font-medium' : 'bg-transparent text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                                                        }`}
                                                    >
                                                        <span className="truncate">{m.name}</span>
                                                        {isSelected && (
                                                            <span className="material-symbols-outlined text-[13px] text-on-primary">check</span>
                                                        )}
                                                    </button>
                                                );
                                            })}
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Autonomy Selector */}
                    <div className="relative">
                        <button
                            type="button"
                            onClick={() => {
                                setShowAutonomyMenu(!showAutonomyMenu);
                                setShowModelMenu(false);
                            }}
                            className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-elevated hover:bg-elevated-hover text-[12px] text-text-primary transition-colors text-left border-0 cursor-pointer"
                        >
                            <span className="font-medium">
                                {autonomyMode === 'autonomous' ? 'Autonomous' : autonomyMode === 'restricted' ? 'Restricted' : 'Auto Choose'}
                            </span>
                            <span className="material-symbols-outlined text-[16px] text-icon-muted ml-2 shrink-0">
                                {showAutonomyMenu ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
                            </span>
                        </button>

                        {showAutonomyMenu && (
                            <div className="absolute top-full left-0 right-0 mt-1 rounded-xl bg-elevated shadow-popup z-50 p-1 space-y-0.5 border-0">
                                {[
                                    { id: 'autonomous' as AgentAutonomyMode, label: 'Autonomous' },
                                    { id: 'auto_choose' as AgentAutonomyMode, label: 'Auto Choose' },
                                    { id: 'restricted' as AgentAutonomyMode, label: 'Restricted' },
                                ].map(opt => {
                                    const isSelected = autonomyMode === opt.id;
                                    return (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            onClick={() => {
                                                onSelectAutonomyMode(opt.id);
                                                setShowAutonomyMenu(false);
                                            }}
                                            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors border-0 cursor-pointer ${
                                                isSelected ? 'bg-primary text-on-primary font-medium' : 'bg-transparent text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                                            }`}
                                        >
                                            <span className="font-medium">{opt.label}</span>
                                            {isSelected && (
                                                <span className="material-symbols-outlined text-[13px] text-on-primary shrink-0">check</span>
                                            )}
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* Conditional Restricted Tool Checklist */}
                    {autonomyMode === 'restricted' && (
                        <div className="bg-panel rounded-lg p-2.5 space-y-1 animate-in fade-in duration-150">
                            <div className="text-[9px] font-semibold text-text-secondary uppercase tracking-wider mb-1">
                                Restricted Tools
                            </div>
                            <div className="space-y-0.5 max-h-36 overflow-y-auto custom-scrollbar">
                                {[
                                    { id: 'manage_serial', label: 'Serial Port' },
                                    { id: 'edit_file', label: 'File Editing' },
                                    { id: 'write_file', label: 'File Creation' },
                                    { id: 'manage_arduino_sketch', label: 'Arduino Sketches' },
                                    { id: 'run_terminal_command', label: 'Terminal Commands' }
                                ].map((t) => {
                                    const isChecked = restrictedTools.includes(t.id);
                                    return (
                                        <div 
                                            key={t.id}
                                            onClick={() => onToggleRestrictedTool(t.id)}
                                            className="flex items-center justify-between py-1 px-1.5 hover:bg-bg-hover rounded cursor-pointer transition-colors"
                                        >
                                            <span className="text-[11px] text-text-primary">{t.label}</span>
                                            <div className={`w-3.5 h-3.5 rounded border-0 flex items-center justify-center transition-all ${isChecked ? 'bg-primary text-on-primary' : 'bg-elevated'}`}>
                                                {isChecked && <span className="material-symbols-outlined text-[10px] font-black">check</span>}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Whitelisted tools list */}
                    {hilWhitelist.length > 0 && (
                        <div className="space-y-1 pt-1">
                            <div className="text-[9px] font-semibold text-text-secondary uppercase tracking-wider">Approved</div>
                            <div className="flex flex-wrap gap-1">
                                {hilWhitelist.map((tool) => (
                                    <div key={tool} className="flex items-center gap-1 bg-elevated text-text-primary px-2 py-0.5 rounded font-mono text-[9px]">
                                        <span>{tool}</span>
                                        <button
                                            type="button"
                                            onClick={() => onRemoveWhitelistedTool(tool)}
                                            className="text-icon-muted hover:text-accent-rose text-[11px] font-bold transition-colors ml-0.5 border-0 bg-transparent cursor-pointer"
                                        >
                                            ×
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Context Window */}
                    <div className="pt-1 border-t border-border-dim">
                        <ContextWindowPill 
                            percentage={contextPercentage}
                            normalTokens={currentSessionUsage.normal}
                            cachedTokens={currentSessionUsage.cached}
                            outputTokens={currentSessionUsage.output}
                            totalTokens={currentSessionUsage.total}
                        />
                    </div>
                </div>

                {/* 2. Runtime Preferences */}
                <ChatAgentSettingsPreferencesCard
                    contextPruning={contextPruning}
                    onChangeContextPruning={onChangeContextPruning}
                    isCompacting={isCompacting}
                    onCompactNow={onCompactNow}
                    enableIntentSuggestions={enableIntentSuggestions}
                    onChangeEnableIntentSuggestions={onChangeEnableIntentSuggestions}
                    queueMode={queueMode}
                    onSelectQueueMode={handleSelectQueueMode}
                    subAgentShiftMode={subAgentShiftMode}
                    onSelectShiftMode={handleSelectShiftMode}
                />

                {/* 3. Echo Voice & Speech */}
                <div className="bg-card rounded-xl p-3.5 space-y-3 shadow-card border-0">
                    <div className="text-[10px] font-semibold text-text-secondary uppercase tracking-wider">
                        Voice & Speech
                    </div>
                    <EchoVoiceSettingsControls compact />
                </div>
            </div>
        </div>
    );
});

ChatAgentSettingsPanel.displayName = 'ChatAgentSettingsPanel';
