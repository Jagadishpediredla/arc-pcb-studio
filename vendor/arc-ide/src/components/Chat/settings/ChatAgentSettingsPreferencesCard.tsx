import React, { useState } from 'react';
import { LiquidSwitch } from '../../ui/LiquidSwitch';

interface ChatAgentSettingsPreferencesCardProps {
    contextPruning: boolean;
    onChangeContextPruning: (pruning: boolean) => void;
    isCompacting: boolean;
    onCompactNow: () => void;
    enableIntentSuggestions: boolean;
    onChangeEnableIntentSuggestions: (enabled: boolean) => void;
    queueMode: 'queue' | 'immediate';
    onSelectQueueMode: (mode: 'queue' | 'immediate') => void;
    subAgentShiftMode: 'auto_shift' | 'keep_main_agent';
    onSelectShiftMode: (mode: 'auto_shift' | 'keep_main_agent') => void;
}

export const ChatAgentSettingsPreferencesCard: React.FC<ChatAgentSettingsPreferencesCardProps> = ({
    contextPruning,
    onChangeContextPruning,
    isCompacting,
    onCompactNow,
    enableIntentSuggestions,
    onChangeEnableIntentSuggestions,
    queueMode,
    onSelectQueueMode,
    subAgentShiftMode,
    onSelectShiftMode,
}) => {
    const [isQueueDropdownOpen, setIsQueueDropdownOpen] = useState(false);
    const [isShiftDropdownOpen, setIsShiftDropdownOpen] = useState(false);

    return (
        <div className="bg-card rounded-xl p-3.5 space-y-2.5 shadow-card border-0">
            <div className="text-[10px] font-semibold text-text-secondary uppercase tracking-wider">
                Preferences
            </div>

            <div className="space-y-1">
                {/* Auto Compact */}
                <div className="flex items-center justify-between h-9 px-1">
                    <span className="text-[12px] font-medium text-text-primary">Auto Compact</span>
                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={onCompactNow}
                            disabled={isCompacting}
                            className="h-6 px-2 rounded-md text-[10px] font-medium bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary transition-colors flex items-center gap-1 border-0 cursor-pointer"
                            title="Compact conversation context immediately"
                        >
                            <span className={`material-symbols-outlined text-[12px] ${isCompacting ? 'animate-spin text-primary-bright' : ''}`}>compress</span>
                            <span>Compact</span>
                        </button>
                        <LiquidSwitch
                            size="sm"
                            checked={contextPruning}
                            onCheckedChange={onChangeContextPruning}
                            aria-label="Auto Compact"
                        />
                    </div>
                </div>

                {/* Next-Step Suggestions */}
                <div className="flex items-center justify-between py-2 px-1 border-t border-border-dim">
                    <div className="flex flex-col pr-2">
                        <span className="text-[12px] font-medium text-text-primary">Next-Step Suggestions</span>
                        <span className="text-[10.5px] text-text-secondary">Show 3 AI next-build action cards</span>
                    </div>
                    <LiquidSwitch
                        size="sm"
                        checked={enableIntentSuggestions}
                        onCheckedChange={onChangeEnableIntentSuggestions}
                        aria-label="Next-Step Suggestions"
                    />
                </div>

                {/* Message Queue */}
                <div className="flex items-center justify-between h-10 px-1 border-t border-border-dim">
                    <span className="text-[12px] font-medium text-text-primary">Message Queue</span>
                    <div className="relative">
                        <button
                            type="button"
                            onClick={() => {
                                setIsQueueDropdownOpen(!isQueueDropdownOpen);
                                setIsShiftDropdownOpen(false);
                            }}
                            className="h-8 px-3 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-medium shadow-card transition-all flex items-center gap-2 cursor-pointer border-0"
                        >
                            <span>{queueMode === 'queue' ? 'Queue' : 'Immediate'}</span>
                            <span className="material-symbols-outlined text-[15px] text-icon-muted">expand_more</span>
                        </button>

                        {isQueueDropdownOpen && (
                            <>
                                <div className="fixed inset-0 z-40" onClick={() => setIsQueueDropdownOpen(false)} />
                                <div className="absolute right-0 top-full mt-1.5 min-w-[140px] rounded-xl bg-elevated p-1 shadow-popup z-[100] animate-in fade-in zoom-in-95 border-0">
                                    {[
                                        { value: 'queue', label: 'Queue' },
                                        { value: 'immediate', label: 'Immediate' }
                                    ].map((opt) => (
                                        <button
                                            key={opt.value}
                                            type="button"
                                            onClick={() => {
                                                onSelectQueueMode(opt.value as 'queue' | 'immediate');
                                                setIsQueueDropdownOpen(false);
                                            }}
                                            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium border-0 text-left cursor-pointer transition-colors ${
                                                queueMode === opt.value
                                                    ? 'bg-primary text-on-primary'
                                                    : 'bg-transparent text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                                            }`}
                                        >
                                            <span>{opt.label}</span>
                                            {queueMode === opt.value && (
                                                <span className="material-symbols-outlined text-[14px]">check</span>
                                            )}
                                        </button>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                </div>

                {/* Pane Chat Mode */}
                <div className="flex items-center justify-between h-10 px-1 border-t border-border-dim">
                    <span className="text-[12px] font-medium text-text-primary">Pane Chat Mode</span>
                    <div className="relative">
                        <button
                            type="button"
                            onClick={() => {
                                setIsShiftDropdownOpen(!isShiftDropdownOpen);
                                setIsQueueDropdownOpen(false);
                            }}
                            className="h-8 px-3 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-medium shadow-card transition-all flex items-center gap-2 cursor-pointer border-0"
                        >
                            <span>{subAgentShiftMode === 'keep_main_agent' ? 'Keep Arc Agent' : 'Shift to Sub-Agent'}</span>
                            <span className="material-symbols-outlined text-[15px] text-icon-muted">expand_more</span>
                        </button>

                        {isShiftDropdownOpen && (
                            <>
                                <div className="fixed inset-0 z-40" onClick={() => setIsShiftDropdownOpen(false)} />
                                <div className="absolute right-0 top-full mt-1.5 min-w-[170px] rounded-xl bg-elevated p-1 shadow-popup z-[100] animate-in fade-in zoom-in-95 border-0">
                                    {[
                                        { value: 'auto_shift', label: 'Shift to Sub-Agent' },
                                        { value: 'keep_main_agent', label: 'Keep Arc Agent' }
                                    ].map((opt) => (
                                        <button
                                            key={opt.value}
                                            type="button"
                                            onClick={() => {
                                                onSelectShiftMode(opt.value as 'auto_shift' | 'keep_main_agent');
                                                setIsShiftDropdownOpen(false);
                                            }}
                                            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium border-0 text-left cursor-pointer transition-colors ${
                                                subAgentShiftMode === opt.value
                                                    ? 'bg-primary text-on-primary'
                                                    : 'bg-transparent text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                                            }`}
                                        >
                                            <span>{opt.label}</span>
                                            {subAgentShiftMode === opt.value && (
                                                <span className="material-symbols-outlined text-[14px]">check</span>
                                            )}
                                        </button>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};
