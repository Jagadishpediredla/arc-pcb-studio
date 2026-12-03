import React, { RefObject, useEffect, useMemo, useState } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { InlineTooltip } from '../../Common/InlineTooltip';
import { CustomSlashItem } from '../../../services/customSlashCommands';

export interface SlashItemDef {
    id: string;
    label?: string;
    desc?: string;
    color?: string;
    icon?: string;
    category?: string;
    rawItem?: CustomSlashItem;
}

type SlashCategoryKey = 'actions' | 'skills' | 'rules';

interface SlashCategoryMeta {
    key: SlashCategoryKey;
    label: string;
    icon: string;
    iconColor: string;
    badgeBg: string;
    badgeTextColor: string;
    searchPlaceholder: string;
    emptyText: string;
}

const SLASH_CATEGORIES: SlashCategoryMeta[] = [
    {
        key: 'actions',
        label: 'System Actions',
        icon: 'bolt',
        iconColor: 'var(--primary-bright)',
        badgeBg: 'var(--primary-soft)',
        badgeTextColor: 'var(--primary-bright)',
        searchPlaceholder: 'Search system actions...',
        emptyText: 'No system actions found',
    },
    {
        key: 'skills',
        label: 'Skills',
        icon: 'smart_toy',
        iconColor: 'var(--secondary-accent)',
        badgeBg: 'var(--secondary-soft)',
        badgeTextColor: 'var(--secondary-accent)',
        searchPlaceholder: 'Search skills...',
        emptyText: 'No skills found',
    },
    {
        key: 'rules',
        label: 'Rules',
        icon: 'verified_user',
        iconColor: 'var(--accent-emerald)',
        badgeBg: 'var(--status-success-bg)',
        badgeTextColor: 'var(--accent-emerald)',
        searchPlaceholder: 'Search rules...',
        emptyText: 'No rules found',
    },
];

interface SlashMenuPopupProps {
    showSlashMenu: boolean;
    setShowSlashMenu: (val: boolean) => void;
    slashMenuRef: RefObject<HTMLDivElement | null>;
    slashMenuSearch: string;
    setSlashMenuSearch: (val: string) => void;
    menuIndex: number;
    setMenuIndex: React.Dispatch<React.SetStateAction<number>>;
    filteredSlashItems: SlashItemDef[];
    systemActionItems: SlashItemDef[];
    skillItems: SlashItemDef[];
    ruleItems: SlashItemDef[];
    isActionsCollapsed?: boolean;
    isSkillsCollapsed?: boolean;
    isRulesCollapsed?: boolean;
    toggleSlashCategory?: (category: 'actions' | 'skills' | 'rules') => void;
    insertText: (text: string, isBlock?: boolean) => void;
    inputRef: RefObject<HTMLTextAreaElement | null>;
    setShowCustomSlashModal: (val: boolean) => void;
    setEditingCustomSlashItem: (item: CustomSlashItem | null) => void;
    allSlashItems: SlashItemDef[];
}

export const SlashMenuPopup: React.FC<SlashMenuPopupProps> = ({
    showSlashMenu,
    setShowSlashMenu,
    slashMenuRef,
    slashMenuSearch,
    setSlashMenuSearch,
    menuIndex,
    setMenuIndex,
    filteredSlashItems,
    systemActionItems,
    skillItems,
    ruleItems,
    insertText,
    inputRef,
    setShowCustomSlashModal,
    setEditingCustomSlashItem,
    allSlashItems,
}) => {
    const [activeCategory, setActiveCategory] = useState<SlashCategoryKey | null>(null);
    const [categorySearch, setCategorySearch] = useState('');
    const [subMenuIndex, setSubMenuIndex] = useState(0);
    const [rootCategoryIndex, setRootCategoryIndex] = useState(0);

    useEffect(() => {
        if (!showSlashMenu) {
            setActiveCategory(null);
            setCategorySearch('');
            setSubMenuIndex(0);
            setRootCategoryIndex(0);
        }
    }, [showSlashMenu]);

    const itemsByCategory = useMemo<Record<SlashCategoryKey, SlashItemDef[]>>(() => ({
        actions: systemActionItems,
        skills: skillItems,
        rules: ruleItems,
    }), [systemActionItems, skillItems, ruleItems]);

    const activeCategoryMeta = useMemo(
        () => SLASH_CATEGORIES.find(c => c.key === activeCategory) || null,
        [activeCategory]
    );

    const activeCategoryItems = useMemo(() => {
        if (!activeCategory) return [];
        const base = itemsByCategory[activeCategory] || [];
        const q = categorySearch.trim().toLowerCase().replace(/^\//, '');
        if (!q) return base;
        return base.filter(item => {
            const cleanId = item.id.replace(/^\//, '').toLowerCase();
            const cleanLabel = (item.label || '').toLowerCase();
            const cleanDesc = (item.desc || '').toLowerCase();
            return cleanId.includes(q) || cleanLabel.includes(q) || cleanDesc.includes(q);
        });
    }, [activeCategory, categorySearch, itemsByCategory]);

    const openCategory = (key: SlashCategoryKey) => {
        setActiveCategory(key);
        setCategorySearch('');
        setSubMenuIndex(0);
    };

    const closeCategory = () => {
        setActiveCategory(null);
        setCategorySearch('');
        setSubMenuIndex(0);
    };

    const isSearchingRoot = slashMenuSearch.trim().length > 0;

    const handleEditItem = (e: React.MouseEvent, item: SlashItemDef) => {
        e.stopPropagation();
        setShowSlashMenu(false);
        const isRule = item.category === 'Rule';
        const fallbackType = isRule ? 'rule' : 'skill';
        const itemToEdit = item.rawItem || {
            id: item.id,
            name: (item as any).name || item.id.replace(/^\/(skill|rule):/, '').replace(/^\//, ''),
            label: item.label,
            desc: item.desc,
            content: (item as any).content || item.desc || '',
            type: fallbackType,
            icon: item.icon || (isRule ? 'verified_user' : 'smart_toy'),
            color: item.color || (isRule ? '#10b981' : '#a855f7'),
        };
        setEditingCustomSlashItem(itemToEdit as any);
        setShowCustomSlashModal(true);
    };

    const renderSlashItemRow = (item: SlashItemDef, isSelected: boolean) => {
        const isEditable = item.category === 'Skill' || item.category === 'Rule';
        const defaultIcon = item.category === 'Skill'
            ? 'smart_toy'
            : item.category === 'Rule'
                ? 'verified_user'
                : 'bolt';
        const iconColor = item.color || (
            item.category === 'Skill'
                ? 'var(--secondary-accent)'
                : item.category === 'Rule'
                    ? 'var(--accent-emerald)'
                    : 'var(--primary-bright)'
        );
        const displayLabel = item.label || item.id.replace(/^\/(skill|rule):/, '').replace(/^\//, '');

        return (
            <div
                key={item.id}
                onClick={(e) => { e.stopPropagation(); insertText(item.id); }}
                className={`w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between group cursor-pointer transition-colors border-0 ${
                    isSelected ? 'bg-elevated-hover text-text-primary font-medium' : 'hover:bg-elevated text-text-secondary'
                }`}
            >
                <div className="flex items-center gap-2 min-w-0">
                    <span className="material-symbols-outlined text-[15px] shrink-0" style={{ color: iconColor }}>
                        {item.icon || defaultIcon}
                    </span>
                    <span className="text-xs font-sans font-medium text-text-primary truncate">{displayLabel}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    {isEditable && (
                        <InlineTooltip label={item.category === 'Skill' ? 'Edit Skill' : 'Edit Rule'} side="left">
                            <button
                                type="button"
                                onClick={(e) => handleEditItem(e, item)}
                                className="p-1 rounded-md hover:bg-bg-active text-icon-muted hover:text-text-primary transition-colors border-0 cursor-pointer bg-transparent flex items-center justify-center"
                            >
                                <span className="material-symbols-outlined text-[13px]">edit</span>
                            </button>
                        </InlineTooltip>
                    )}
                    <InlineTooltip label={item.desc || displayLabel} side="left">
                        <span
                            onClick={(e) => e.stopPropagation()}
                            className="material-symbols-outlined text-[13px] text-icon-muted hover:text-text-primary transition-colors cursor-pointer"
                        >
                            info
                        </span>
                    </InlineTooltip>
                </div>
            </div>
        );
    };

    const renderAddButton = () => (
        <InlineTooltip label="New directive or skill" side="left">
            <button
                type="button"
                onClick={(e) => {
                    e.stopPropagation();
                    setShowSlashMenu(false);
                    setEditingCustomSlashItem(null);
                    setShowCustomSlashModal(true);
                }}
                className="p-1 rounded hover:bg-elevated text-icon-secondary hover:text-text-primary transition-colors flex items-center shrink-0 border-0 cursor-pointer bg-transparent"
            >
                <span className="material-symbols-outlined text-[15px]">add</span>
            </button>
        </InlineTooltip>
    );

    return (
        <PopoverPrimitive.Root open={showSlashMenu} onOpenChange={setShowSlashMenu}>
            <PopoverPrimitive.Anchor asChild>
                <div className="w-0 h-0 pointer-events-none" />
            </PopoverPrimitive.Anchor>
            <PopoverPrimitive.Portal>
                <PopoverPrimitive.Content
                    ref={slashMenuRef as any}
                    onOpenAutoFocus={(e) => e.preventDefault()}
                    onPointerDownOutside={(e) => e.preventDefault()}
                    side="top"
                    align="start"
                    sideOffset={8}
                    collisionPadding={12}
                    className="z-[100050] w-84 rounded-xl shadow-popup max-h-[420px] flex flex-col overflow-hidden animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 duration-150 border-0 bg-card select-none outline-none"
                >
                    {activeCategory && activeCategoryMeta ? (
                        <>
                            <div className="flex items-center gap-2 px-3 py-2 bg-card">
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        closeCategory();
                                    }}
                                    className="p-1 rounded-md hover:bg-elevated text-icon-secondary hover:text-text-primary transition-colors flex items-center border-0 bg-transparent cursor-pointer shrink-0"
                                >
                                    <span className="material-symbols-outlined text-sm">arrow_back</span>
                                </button>
                                <input
                                    autoFocus
                                    placeholder={activeCategoryMeta.searchPlaceholder}
                                    className="bg-transparent border-0 outline-none text-[11px] text-text-primary w-full placeholder:text-text-tertiary font-sans"
                                    value={categorySearch}
                                    onChange={(e) => {
                                        setCategorySearch(e.target.value);
                                        setSubMenuIndex(0);
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.nativeEvent?.isComposing || e.isComposing || (e as any).keyCode === 229) return;
                                        if (e.key === 'ArrowDown') {
                                            e.preventDefault();
                                            setSubMenuIndex(prev => (prev + 1) % (activeCategoryItems.length || 1));
                                        } else if (e.key === 'ArrowUp') {
                                            e.preventDefault();
                                            setSubMenuIndex(prev => (prev - 1 + (activeCategoryItems.length || 1)) % (activeCategoryItems.length || 1));
                                        } else if (e.key === 'Enter') {
                                            e.preventDefault();
                                            const selected = activeCategoryItems[subMenuIndex] || activeCategoryItems[0];
                                            if (selected) insertText(selected.id);
                                        } else if (e.key === 'Escape') {
                                            e.preventDefault();
                                            closeCategory();
                                            inputRef.current?.focus();
                                        }
                                    }}
                                />
                                {categorySearch && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCategorySearch('');
                                            setSubMenuIndex(0);
                                        }}
                                        className="p-0.5 rounded hover:bg-elevated text-icon-secondary hover:text-text-primary transition-colors border-0 bg-transparent cursor-pointer shrink-0"
                                    >
                                        <span className="material-symbols-outlined text-[13px]">close</span>
                                    </button>
                                )}
                                {renderAddButton()}
                            </div>
                            <div className="h-px bg-border-dim" />
                            <div className="overflow-y-auto custom-scrollbar flex-1 p-1.5 space-y-0.5">
                                {activeCategoryItems.length === 0 ? (
                                    <div className="px-3 py-6 text-center text-xs text-text-secondary font-sans">
                                        {activeCategoryMeta.emptyText}
                                    </div>
                                ) : (
                                    activeCategoryItems.map((item, idx) =>
                                        renderSlashItemRow(item, idx === subMenuIndex)
                                    )
                                )}
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="flex items-center gap-2 px-3 py-2 bg-card">
                                <span className="material-symbols-outlined text-icon-secondary text-sm">search</span>
                                <input
                                    placeholder="Filter actions, skills, rules..."
                                    className="bg-transparent border-0 outline-none text-xs text-text-primary w-full placeholder:text-text-tertiary font-sans"
                                    value={slashMenuSearch}
                                    onChange={(e) => {
                                        setSlashMenuSearch(e.target.value);
                                        setMenuIndex(0);
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.nativeEvent?.isComposing || e.isComposing || (e as any).keyCode === 229) return;
                                        if (isSearchingRoot) {
                                            if (e.key === 'ArrowDown') {
                                                e.preventDefault();
                                                setMenuIndex(prev => (prev + 1) % (filteredSlashItems.length || 1));
                                            } else if (e.key === 'ArrowUp') {
                                                e.preventDefault();
                                                setMenuIndex(prev => (prev - 1 + (filteredSlashItems.length || 1)) % (filteredSlashItems.length || 1));
                                            } else if (e.key === 'Enter') {
                                                e.preventDefault();
                                                const item = filteredSlashItems[menuIndex] || filteredSlashItems[0];
                                                if (item) insertText(item.id);
                                            } else if (e.key === 'Escape') {
                                                e.preventDefault();
                                                setShowSlashMenu(false);
                                                setSlashMenuSearch('');
                                                inputRef.current?.focus();
                                            }
                                            return;
                                        }

                                        if (e.key === 'ArrowDown') {
                                            e.preventDefault();
                                            setRootCategoryIndex(prev => (prev + 1) % SLASH_CATEGORIES.length);
                                        } else if (e.key === 'ArrowUp') {
                                            e.preventDefault();
                                            setRootCategoryIndex(prev => (prev - 1 + SLASH_CATEGORIES.length) % SLASH_CATEGORIES.length);
                                        } else if (e.key === 'Enter') {
                                            e.preventDefault();
                                            const cat = SLASH_CATEGORIES[rootCategoryIndex];
                                            if (cat) openCategory(cat.key);
                                        } else if (e.key === 'Escape') {
                                            e.preventDefault();
                                            setShowSlashMenu(false);
                                            setSlashMenuSearch('');
                                            inputRef.current?.focus();
                                        }
                                    }}
                                />
                                {slashMenuSearch && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setSlashMenuSearch('');
                                            setMenuIndex(0);
                                        }}
                                        className="p-0.5 rounded hover:bg-elevated text-icon-secondary hover:text-text-primary transition-colors border-0 cursor-pointer bg-transparent"
                                    >
                                        <span className="material-symbols-outlined text-[13px]">close</span>
                                    </button>
                                )}
                                {renderAddButton()}
                            </div>
                            <div className="h-px bg-border-dim" />
                            <div className="overflow-y-auto custom-scrollbar flex-1 p-1.5 space-y-0.5">
                                {isSearchingRoot ? (
                                    filteredSlashItems.length === 0 ? (
                                        <div className="py-8 text-center text-xs text-text-secondary font-sans">
                                            No matching items
                                        </div>
                                    ) : (
                                        filteredSlashItems.map((item, idx) =>
                                            renderSlashItemRow(item, idx === menuIndex)
                                        )
                                    )
                                ) : (
                                    SLASH_CATEGORIES.map((cat, idx) => {
                                        const count = (itemsByCategory[cat.key] || []).length;
                                        const isHighlighted = idx === rootCategoryIndex;
                                        return (
                                            <div
                                                key={cat.key}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    openCategory(cat.key);
                                                }}
                                                className={`w-full text-left px-2.5 py-2 rounded-lg flex items-center justify-between transition-colors cursor-pointer group border-0 ${
                                                    isHighlighted ? 'bg-elevated' : 'bg-card hover:bg-card-hover'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <div
                                                        className="w-5 h-5 rounded-md flex items-center justify-center shrink-0"
                                                        style={{ backgroundColor: cat.badgeBg }}
                                                    >
                                                        <span className="material-symbols-outlined text-[13px]" style={{ color: cat.iconColor }}>
                                                            {cat.icon}
                                                        </span>
                                                    </div>
                                                    <span className="text-xs font-medium text-text-secondary group-hover:text-text-primary font-sans truncate">
                                                        {cat.label}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-1.5 shrink-0">
                                                    <span
                                                        className="px-1.5 py-0.5 rounded-full text-[10px] font-bold font-sans"
                                                        style={{ backgroundColor: cat.badgeBg, color: cat.badgeTextColor }}
                                                    >
                                                        {count}
                                                    </span>
                                                    <span className="material-symbols-outlined text-[14px] text-icon-muted group-hover:text-text-primary">
                                                        chevron_right
                                                    </span>
                                                </div>
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                            <div className="h-px bg-border-dim" />
                            <div className="p-1.5">
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setShowSlashMenu(false);
                                        window.dispatchEvent(new CustomEvent('arc-open-slash-help', {
                                            detail: { commands: allSlashItems }
                                        }));
                                    }}
                                    className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-elevated text-text-secondary hover:text-text-primary transition-colors group border-0 cursor-pointer bg-transparent font-sans"
                                >
                                    <div className="flex items-center gap-1.5">
                                        <span className="material-symbols-outlined text-[14px]">menu_book</span>
                                        <span className="text-xs font-medium">Slash Commands Guide</span>
                                    </div>
                                    <span className="material-symbols-outlined text-[13px] opacity-60 group-hover:opacity-100">open_in_new</span>
                                </button>
                            </div>
                        </>
                    )}
                </PopoverPrimitive.Content>
            </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>
    );
};
