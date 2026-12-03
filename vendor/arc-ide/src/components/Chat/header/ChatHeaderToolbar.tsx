import React, { useState, useEffect, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadChoreographyStore } from '../../../stores/ecad/ecadChoreographyStore';
import { VaultIcon } from '../../Modals/MemoryVaultModal';
import { adkClient } from '../../../services/adk/adkClient';
import { arcToast } from '../../../utils/toast';
import { subAgentDraftManager, SubAgentDraft } from '../../../services/agents/orchestration/SubAgentDraftManager';
import { getCanonicalAgentMeta, MAIN_AGENT_META } from '../../../services/agents/canonicalAgentNames';

export interface ChatHeaderToolbarProps {
    specialistAgentId?: string;
    modePillar?: string;
    isDataCore?: boolean;
    isMobileConnected?: boolean;
    activeSessionId?: string;
    showSettings: boolean;
    onToggleSettings: () => void;
    onClearHistory: () => void;
    onOpenMemoryVault: () => void;
    hasNewVaultItem: boolean;
    isCentered?: boolean;
    lockedmodePillar?: string;
    onOpenSessionHistory: () => void;
}

export const ChatHeaderToolbar: React.FC<ChatHeaderToolbarProps> = React.memo(({
    specialistAgentId,
    modePillar,
    isDataCore,
    isMobileConnected,
    activeSessionId,
    showSettings,
    onToggleSettings,
    onClearHistory,
    onOpenMemoryVault,
    hasNewVaultItem,
    isCentered,
    lockedmodePillar,
    onOpenSessionHistory
}) => {
    const [showMobilePopover, setShowMobilePopover] = useState(false);

    const {
        choreoEnabled,
        activeToolRunCount,
        hasActiveChoreo,
        avoidedSessionIds,
        sessionHasEcadActivity,
        setChoreoSessionId,
        toggleAvoidSession,
    } = useEcadChoreographyStore(
        useShallow((state) => ({
            choreoEnabled: state.enabled,
            activeToolRunCount: state.activeToolRunCount,
            hasActiveChoreo: Boolean(
                state.pcbPlacement?.active ||
                state.pcbRouting?.active ||
                state.layerShift?.active
            ),
            avoidedSessionIds: state.avoidedSessionIds,
            sessionHasEcadActivity: state.sessionHasEcadActivity,
            setChoreoSessionId: state.setActiveSessionId,
            toggleAvoidSession: state.toggleAvoidSession,
        }))
    );

    useEffect(() => {
        setChoreoSessionId(activeSessionId ?? null);
    }, [activeSessionId, setChoreoSessionId]);

    const choreoSessionKey = activeSessionId && activeSessionId.trim() ? activeSessionId.trim() : '__default_session__';
    const isSessionMotionAvoided = !choreoEnabled || Boolean(avoidedSessionIds[choreoSessionKey]);
    const hasSessionEcad = Boolean(sessionHasEcadActivity[choreoSessionKey]);
    const showAvoidMotionButton = activeToolRunCount > 0 || hasActiveChoreo || (hasSessionEcad && isSessionMotionAvoided);

    const activeSpecialistMeta = getCanonicalAgentMeta(specialistAgentId) || getCanonicalAgentMeta(modePillar);
    const isCustomSpecialist = Boolean(activeSpecialistMeta);
    const specialistIcon = activeSpecialistMeta?.icon || MAIN_AGENT_META.icon;
    const specialistIconColor = activeSpecialistMeta?.color || MAIN_AGENT_META.color;
    const specialistLabel = activeSpecialistMeta?.displayName || MAIN_AGENT_META.displayName;

    // Track active sub-agent delegation for live header status
    const [activeSubAgentDraft, setActiveSubAgentDraft] = useState<SubAgentDraft | undefined>(() => {
        return subAgentDraftManager.getActiveRunningDraft();
    });

    useEffect(() => {
        const sync = () => {
            setActiveSubAgentDraft(subAgentDraftManager.getActiveRunningDraft());
        };
        sync();
        const unsub = subAgentDraftManager.subscribe(() => {
            sync();
        });
        const handleCustomEvent = (e: any) => {
            if (e.detail?.status === 'running') {
                setActiveSubAgentDraft(e.detail);
            } else {
                sync();
            }
        };
        window.addEventListener('arc-subagent-draft-update', handleCustomEvent);
        return () => {
            unsub();
            window.removeEventListener('arc-subagent-draft-update', handleCustomEvent);
        };
    }, []);

    const subAgentInfo = useMemo(() => {
        if (!activeSubAgentDraft || activeSubAgentDraft.status !== 'running') return null;
        const meta = getCanonicalAgentMeta(activeSubAgentDraft.specialist);
        if (meta) return { name: meta.displayName, icon: meta.icon, color: meta.color };
        const spec = (activeSubAgentDraft.specialist || '').toUpperCase();
        return { name: spec || 'Sub-Agent', icon: 'account_tree', color: 'text-violet-400' };
    }, [activeSubAgentDraft]);

    return (
        <div className="h-14 shrink-0 flex items-center justify-between px-5 z-[80] bg-transparent">
            {/* Left Section: Agent Mode & Sub-Agent Orchestration Indicator */}
            <div className="flex items-center gap-3">
                <div className="flex items-center gap-1.5 select-none">
                    {isCustomSpecialist && (
                        <span className={`material-symbols-outlined text-[16px] ${specialistIconColor}`}>
                            {specialistIcon}
                        </span>
                    )}
                    <span className={`text-text-primary ${
                        !(specialistAgentId || modePillar === 'OFFICE' || modePillar === 'SHOPPEE' || modePillar === 'PICO')
                            ? 'font-sans text-[13px] font-bold tracking-tight'
                            : 'text-xs font-semibold'
                    }`}>
                        {specialistLabel}
                    </span>
                </div>

                {/* Sub-Agent Live Communication Indicator */}
                {subAgentInfo && (
                    <div className="flex items-center gap-2 px-2.5 py-1 bg-card rounded-lg shadow-card animate-in fade-in slide-in-from-left-2 duration-200 select-none">
                        {/* Main Agent Icon */}
                        <div className="w-5 h-5 rounded-md bg-elevated flex items-center justify-center text-icon-secondary">
                            <span className="material-symbols-outlined text-[13px]">auto_awesome</span>
                        </div>

                        {/* Animated Communication Link */}
                        <div className="flex items-center gap-0.5 text-primary-bright">
                            <span className="material-symbols-outlined text-[13px] animate-pulse">sync_alt</span>
                        </div>

                        {/* Sub-Agent Icon & Label */}
                        <div className="flex items-center gap-1.5">
                            <div className={`w-5 h-5 rounded-md bg-elevated flex items-center justify-center ${subAgentInfo.color}`}>
                                <span className="material-symbols-outlined text-[13px]">{subAgentInfo.icon}</span>
                            </div>
                            <span className="text-[11px] font-semibold text-text-primary">
                                {subAgentInfo.name}
                            </span>
                            <span className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-medium bg-elevated text-primary-bright">
                                <span className="w-1.5 h-1.5 rounded-full bg-primary-bright animate-pulse" />
                                Active
                            </span>
                        </div>
                    </div>
                )}
            </div>

            {/* Right Controls */}
            <div className="flex items-center gap-1.5 shrink-0">
                {isMobileConnected && (
                    <div className="relative">
                        <button
                            onClick={() => setShowMobilePopover(!showMobilePopover)}
                            className="p-1.5 hover:bg-activity rounded text-emerald-400 animate-pulse relative border-0"
                            data-tooltip-below="Mobile Companion Connected"
                        >
                            <span className="material-symbols-outlined text-lg">smartphone</span>
                            <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 bg-emerald-500 rounded-full border border-panel animate-ping" />
                        </button>

                        {showMobilePopover && (
                            <>
                                <div className="fixed inset-0 z-40" onClick={() => setShowMobilePopover(false)} />
                                <div className="absolute right-0 top-full mt-1.5 w-44 bg-elevated border-0 rounded-xl shadow-popup z-50 p-2.5 animate-in fade-in slide-in-from-top-1">
                                    <div className="text-[10px] font-bold text-text-tertiary uppercase tracking-widest mb-2 px-1">Companion Mode</div>
                                    <button
                                        onClick={() => {
                                            setShowMobilePopover(false);
                                            const ok = adkClient.sendSystemEvent('takeover', { session_id: activeSessionId });
                                            if (ok) {
                                                arcToast.show('Desktop session takeover sent', 'success');
                                            } else {
                                                arcToast.show('Failed to send takeover event', 'error');
                                            }
                                        }}
                                        className="w-full flex items-center gap-2 px-3 py-2 bg-primary hover:bg-primary-hover text-on-primary rounded-lg text-xs font-semibold shadow-card transition-all border-0"
                                    >
                                        <span className="material-symbols-outlined text-sm">vpn_key</span>
                                        Take Control
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                )}

                {specialistAgentId === 'SHOPPEE' || specialistAgentId === 'OFFICE' || specialistAgentId === 'PICO' || modePillar === 'OFFICE' || modePillar === 'PICO' || modePillar === 'SHOPPEE' ? (
                    <>
                        {showAvoidMotionButton && (
                            <button
                                type="button"
                                onClick={() => toggleAvoidSession(activeSessionId)}
                                className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer border-0 outline-none shrink-0 ${
                                    isSessionMotionAvoided
                                        ? 'bg-elevated text-amber-400 hover:bg-elevated-hover'
                                        : 'text-icon-secondary hover:text-text-primary hover:bg-bg-hover active:bg-bg-active'
                                }`}
                                data-tooltip-below={isSessionMotionAvoided ? 'Motion Avoided (Session) — Click to Resume' : 'Avoid Motion (This Session)'}
                                aria-label={isSessionMotionAvoided ? 'Resume visual motion for this session' : 'Avoid visual motion for this session'}
                            >
                                <span className="material-symbols-outlined text-[18px] leading-none">
                                    {isSessionMotionAvoided ? 'motion_photos_off' : 'motion_photos_auto'}
                                </span>
                            </button>
                        )}
                        <button 
                            onClick={onClearHistory} 
                            className="w-8 h-8 rounded-lg flex items-center justify-center text-icon-secondary hover:text-accent-rose hover:bg-status-error-bg transition-colors cursor-pointer border-0 outline-none shrink-0"
                            data-tooltip-below="Clear Chat"
                        >
                            <span className="material-symbols-outlined text-[18px] leading-none">delete</span>
                        </button>
                        <button 
                            onClick={onToggleSettings} 
                            className="w-8 h-8 rounded-lg flex items-center justify-center text-icon-secondary hover:text-text-primary hover:bg-bg-hover active:bg-bg-active transition-colors cursor-pointer border-0 outline-none shrink-0"
                            data-tooltip-below="Agent Settings"
                        >
                            <span className="material-symbols-outlined text-[18px] leading-none">settings</span>
                        </button>
                    </>
                ) : (
                    <>
                        {/* Memory Vault Trigger */}
                        <button
                            onClick={onOpenMemoryVault}
                            className="w-8 h-8 rounded-lg flex items-center justify-center text-secondary-accent hover:opacity-90 hover:bg-bg-hover active:bg-bg-active transition-colors cursor-pointer border-0 outline-none shrink-0 relative"
                            data-tooltip-below="Agent Vault"
                        >
                            <VaultIcon size={18} className="text-secondary-accent transition-colors" />
                            {hasNewVaultItem && (
                                <span 
                                    className="absolute top-1 right-1 w-2 h-2 rounded-full bg-accent-emerald shadow-[0_0_8px_var(--accent-emerald)] ring-2 ring-panel animate-pulse"
                                    title="New item in Agent Vault"
                                />
                            )}
                        </button>

                        {!isCentered && !lockedmodePillar && (
                            <button 
                                onClick={onOpenSessionHistory} 
                                className="w-8 h-8 rounded-lg flex items-center justify-center text-icon-secondary hover:text-text-primary hover:bg-bg-hover active:bg-bg-active transition-colors cursor-pointer border-0 outline-none shrink-0"
                                data-tooltip-below="Chat History"
                            >
                                <span className="material-symbols-outlined text-[18px] leading-none">history</span>
                            </button>
                        )}

                        {showAvoidMotionButton && (
                            <button
                                type="button"
                                onClick={() => toggleAvoidSession(activeSessionId)}
                                className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer border-0 outline-none shrink-0 ${
                                    isSessionMotionAvoided
                                        ? 'bg-elevated text-amber-400 hover:bg-elevated-hover'
                                        : 'text-icon-secondary hover:text-text-primary hover:bg-bg-hover active:bg-bg-active'
                                }`}
                                data-tooltip-below={isSessionMotionAvoided ? 'Motion Avoided (Session) — Click to Resume' : 'Avoid Motion (This Session)'}
                                aria-label={isSessionMotionAvoided ? 'Resume visual motion for this session' : 'Avoid visual motion for this session'}
                            >
                                <span className="material-symbols-outlined text-[18px] leading-none">
                                    {isSessionMotionAvoided ? 'motion_photos_off' : 'motion_photos_auto'}
                                </span>
                            </button>
                        )}
                        <button 
                            onClick={onToggleSettings} 
                            className="w-8 h-8 rounded-lg flex items-center justify-center text-icon-secondary hover:text-text-primary hover:bg-bg-hover active:bg-bg-active transition-colors cursor-pointer border-0 outline-none shrink-0"
                            data-tooltip-below="Agent Settings"
                        >
                            <span className="material-symbols-outlined text-[18px] leading-none">settings</span>
                        </button>
                    </>
                )}
            </div>
        </div>
    );
});

ChatHeaderToolbar.displayName = 'ChatHeaderToolbar';
