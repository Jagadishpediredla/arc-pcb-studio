import React, { RefObject, useEffect, useState } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { InlineTooltip } from '../../Common/InlineTooltip';
import { ModelItem } from '../../../store/ModelStore';
import {
    ARC_TIER_MODELS,
    ArcTierModelDef,
    isArcTierModelId,
    resolveModelDisplayName,
} from '../../../constants/arcTierModels';

export interface ModelSelectorDropdownProps {
    showModelMenu: boolean;
    setShowModelMenu: (val: boolean) => void;
    modelMenuRef: RefObject<HTMLDivElement | null>;
    selectedModel: string;
    availableModels: ModelItem[] | Array<{ id: string; name: string; category?: string; provider?: string; isCustom?: boolean }>;
    onModelChange: (model: string) => void;
    handleRefreshModels: () => void;
    isRefreshingModels: boolean;
}

const TIER_CAPTION: Record<string, string> = {
    pulsar: 'Flagship',
    stellar: 'Complex',
    cosmos: 'Daily',
    comet: 'Fast',
};

const TierIconSvg: React.FC<{ kind: string }> = ({ kind }) => {
    switch (kind) {
        case 'pulsar':
            return (
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="shrink-0 text-amber-400">
                    <circle cx="8" cy="8" r="2.1" fill="currentColor" />
                    <ellipse cx="8" cy="8" rx="6.2" ry="2.3" transform="rotate(-32 8 8)" stroke="currentColor" strokeWidth="1.3" />
                    <path d="M8 1.5V3.1M8 12.9V14.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                </svg>
            );
        case 'stellar':
            return (
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="shrink-0 text-purple-400">
                    <path
                        d="M8 1.6L9.55 6.45L14.4 8L9.55 9.55L8 14.4L6.45 9.55L1.6 8L6.45 6.45L8 1.6Z"
                        stroke="currentColor"
                        strokeWidth="1.35"
                        strokeLinejoin="round"
                    />
                    <circle cx="8" cy="8" r="1.4" fill="currentColor" />
                </svg>
            );
        case 'cosmos':
            return (
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="shrink-0 text-indigo-400">
                    <circle cx="8" cy="3.2" r="1.35" fill="currentColor" />
                    <circle cx="3.6" cy="11.4" r="1.35" fill="currentColor" />
                    <circle cx="12.4" cy="11.4" r="1.35" fill="currentColor" />
                    <path d="M8 4.4L4.2 10.3M8 4.4L11.8 10.3M5 11.4H11" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                </svg>
            );
        case 'comet':
            return (
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="shrink-0 text-sky-400">
                    <path d="M2.5 13.5L9.2 6.8M4.5 8.5L7.6 5.4M7.5 11.5L10.6 8.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                    <circle cx="11.5" cy="4.5" r="2.2" fill="currentColor" />
                </svg>
            );
        default:
            return (
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="shrink-0 text-[#94A3B8]">
                    <rect x="2.5" y="2.5" width="4.4" height="4.4" rx="1" stroke="currentColor" strokeWidth="1.3" />
                    <rect x="9.1" y="2.5" width="4.4" height="4.4" rx="1" stroke="currentColor" strokeWidth="1.3" />
                    <rect x="2.5" y="9.1" width="4.4" height="4.4" rx="1" stroke="currentColor" strokeWidth="1.3" />
                    <rect x="9.1" y="9.1" width="4.4" height="4.4" rx="1" stroke="currentColor" strokeWidth="1.3" />
                </svg>
            );
    }
};

export const ModelSelectorDropdown: React.FC<ModelSelectorDropdownProps> = ({
    showModelMenu,
    setShowModelMenu,
    modelMenuRef,
    selectedModel,
    availableModels,
    onModelChange,
    handleRefreshModels,
    isRefreshingModels,
}) => {
    const [showOthersSubmenu, setShowOthersSubmenu] = useState(false);
    const [otherFilter, setOtherFilter] = useState('');

    useEffect(() => {
        if (!showModelMenu) {
            setShowOthersSubmenu(false);
            setOtherFilter('');
        }
    }, [showModelMenu]);

    const seen = new Set<string>();
    const uniqueOtherModels = availableModels.filter((m) => {
        const key = `${m.provider || 'unknown'}::${m.id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });

    const filteredOtherModels = otherFilter.trim()
        ? uniqueOtherModels.filter((m) => {
            const q = otherFilter.trim().toLowerCase();
            return m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q);
        })
        : uniqueOtherModels;

    const isOtherSelected = Boolean(selectedModel) && !isArcTierModelId(selectedModel);
    const activeOtherName = isOtherSelected ? resolveModelDisplayName(selectedModel, availableModels) : '';

    const renderTierRow = (tier: ArcTierModelDef) => {
        const isSelected = selectedModel === tier.id;
        const caption = TIER_CAPTION[tier.kind] || 'Standard';
        return (
            <button
                key={tier.id}
                type="button"
                onMouseEnter={() => setShowOthersSubmenu(false)}
                onClick={(e) => {
                    e.stopPropagation();
                    onModelChange(tier.id);
                    setShowModelMenu(false);
                }}
                className={`w-full h-8 px-2.5 rounded-[6px] flex items-center justify-between gap-3 text-left transition-colors border-0 cursor-pointer ${
                    isSelected
                        ? 'bg-[#222834] text-white'
                        : 'bg-transparent hover:bg-[#1E2430] text-[#CBD5E1] hover:text-white'
                }`}
            >
                <div className="flex items-center gap-2.5 min-w-0">
                    <TierIconSvg kind={tier.kind} />
                    <span className="text-[12.5px] font-medium tracking-tight truncate">
                        {tier.name}
                    </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[11px] font-normal text-[#94A3B8]">
                        {caption}
                    </span>
                    {isSelected && (
                        <span className="material-symbols-outlined text-[14px] text-[#E2E8F0]">
                            check
                        </span>
                    )}
                </div>
            </button>
        );
    };

    return (
        <PopoverPrimitive.Root open={showModelMenu} onOpenChange={setShowModelMenu}>
            <PopoverPrimitive.Anchor asChild>
                <div className="w-0 h-0 pointer-events-none" />
            </PopoverPrimitive.Anchor>
            <PopoverPrimitive.Portal>
                <PopoverPrimitive.Content
                    ref={modelMenuRef as any}
                    onOpenAutoFocus={(e) => e.preventDefault()}
                    onPointerDownOutside={(e) => e.preventDefault()}
                    side="top"
                    align="start"
                    sideOffset={8}
                    collisionPadding={12}
                    className="z-[100050] relative overflow-visible select-none outline-none animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 duration-100"
                >
                    {/* Main Compact Menu */}
                    <div className="w-[236px] rounded-[10px] shadow-[0_14px_36px_rgba(0,0,0,0.65)] border-0 bg-[#161B24] p-1.5 flex flex-col gap-0.5">
                        <div className="flex items-center justify-between px-2.5 h-7">
                            <span className="text-[11px] font-semibold text-[#94A3B8] uppercase tracking-wider">
                                Models
                            </span>
                            <InlineTooltip label="Refresh Models" side="right">
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        handleRefreshModels();
                                    }}
                                    disabled={isRefreshingModels}
                                    className="w-6 h-6 rounded-[6px] hover:bg-[#1E2430] text-[#94A3B8] hover:text-white transition-colors flex items-center justify-center border-0 bg-transparent cursor-pointer"
                                >
                                    <span className={`material-symbols-outlined text-[14px] ${isRefreshingModels ? 'animate-spin text-white' : ''}`}>
                                        refresh
                                    </span>
                                </button>
                            </InlineTooltip>
                        </div>

                        {ARC_TIER_MODELS.map(renderTierRow)}

                        <div className="h-px bg-white/[0.07] my-1 mx-1.5" />

                        <button
                            type="button"
                            onMouseEnter={() => setShowOthersSubmenu(true)}
                            onClick={(e) => {
                                e.stopPropagation();
                                setShowOthersSubmenu((prev) => !prev);
                            }}
                            className={`w-full h-8 px-2.5 rounded-[6px] flex items-center justify-between gap-2 text-left transition-colors border-0 cursor-pointer ${
                                showOthersSubmenu || isOtherSelected
                                    ? 'bg-[#222834] text-white'
                                    : 'bg-transparent hover:bg-[#1E2430] text-[#CBD5E1] hover:text-white'
                            }`}
                        >
                            <div className="flex items-center gap-2.5 min-w-0">
                                <TierIconSvg kind="others" />
                                <span className="text-[12.5px] font-medium truncate">
                                    {isOtherSelected && activeOtherName ? activeOtherName : 'Other Models'}
                                </span>
                            </div>
                            <div className="flex items-center gap-1 shrink-0 text-[#94A3B8]">
                                <span className="text-[11px] font-mono">{uniqueOtherModels.length}</span>
                                <span className="material-symbols-outlined text-[14px]">chevron_right</span>
                            </div>
                        </button>
                    </div>

                    {/* Floating Side Submenu for Other Models */}
                    {showOthersSubmenu && (
                        <div
                            onClick={(e) => e.stopPropagation()}
                            className="absolute left-full bottom-0 ml-1.5 w-[236px] rounded-[10px] shadow-[0_14px_36px_rgba(0,0,0,0.65)] border-0 bg-[#161B24] p-1.5 flex flex-col gap-1 animate-in fade-in-0 zoom-in-95 duration-100"
                        >
                            {uniqueOtherModels.length > 6 && (
                                <input
                                    type="text"
                                    value={otherFilter}
                                    onChange={(e) => setOtherFilter(e.target.value)}
                                    placeholder="Filter..."
                                    className="w-full h-7 px-2.5 rounded-[6px] bg-[#12151D] text-[12px] text-white placeholder:text-[#64748B] border-0 outline-none"
                                />
                            )}

                            <div className="custom-scrollbar max-h-64 overflow-y-auto flex flex-col gap-0.5 pr-1">
                                {filteredOtherModels.map((m) => {
                                    const isSelected = selectedModel === m.id;
                                    return (
                                        <button
                                            key={m.id}
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onModelChange(m.id);
                                                setShowModelMenu(false);
                                            }}
                                            className={`w-full h-8 px-2.5 rounded-[6px] flex items-center justify-between gap-2 text-left transition-colors border-0 cursor-pointer shrink-0 ${
                                                isSelected
                                                    ? 'bg-[#222834] text-white font-medium'
                                                    : 'bg-transparent hover:bg-[#1E2430] text-[#CBD5E1] hover:text-white'
                                            }`}
                                        >
                                            <span className="truncate text-[12.5px] font-medium">{m.name}</span>
                                            {isSelected && (
                                                <span className="material-symbols-outlined text-[14px] text-[#E2E8F0] shrink-0">
                                                    check
                                                </span>
                                            )}
                                        </button>
                                    );
                                })}

                                {filteredOtherModels.length === 0 && (
                                    <div className="py-4 text-center text-[11.5px] text-[#64748B]">
                                        No models
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </PopoverPrimitive.Content>
            </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>
    );
};
