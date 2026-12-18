import { useState, useEffect, useCallback, useRef } from 'react';
import { VaultTab } from './vaultTypes';
import { onArcEvent } from '../../../services/events/arcEvents';
import { FullPaneState } from './MemoryVaultFullPane';
import { useVaultMemories } from './useVaultMemories';
import { useVaultActions } from './useVaultActions';
import { useVaultMcp } from './useVaultMcp';
import { useVaultDatasheets } from './useVaultDatasheets';

export function useMemoryVaultState(isOpen: boolean, onClose: () => void) {
    const [activeTab, setActiveTab] = useState<VaultTab>('memories');
    const [searchQuery, setSearchQuery] = useState('');
    const [fullPaneState, setFullPaneState] = useState<FullPaneState>({ mode: 'none' });

    // Highlighting & Notification state
    const [hasNewMemory, setHasNewMemory] = useState(false);
    const [hasNewDataVault, setHasNewDataVault] = useState(false);
    const [highlightTitle, setHighlightTitle] = useState<string | null>(null);
    const highlightTimeoutRef = useRef<NodeJS.Timeout | null>(null);

    const triggerHighlight = useCallback((title?: string) => {
        if (!title) return;
        setHighlightTitle(title);
        if (highlightTimeoutRef.current) clearTimeout(highlightTimeoutRef.current);
        highlightTimeoutRef.current = setTimeout(() => {
            setHighlightTitle(null);
        }, 5000);
    }, []);

    // Domain hooks
    const memories = useVaultMemories(searchQuery, onClose);
    const actions = useVaultActions(searchQuery, setFullPaneState);
    const mcp = useVaultMcp(searchQuery);
    const datasheets = useVaultDatasheets(searchQuery, onClose);

    useEffect(() => {
        const handleVaultTab = (e: any) => {
            const raw = e?.detail?.tab || (typeof e?.detail === 'string' ? e.detail : null);
            const title = e?.detail?.highlightTitle || (typeof e?.detail === 'object' && e?.detail?.title);
            if (raw) {
                const norm = String(raw).toLowerCase().trim();
                if (norm === 'memories' || norm === 'memx' || norm === 'capsules') {
                    setActiveTab('memories');
                    setHasNewMemory(false);
                } else if (norm === 'actions' || norm === 'skills' || norm === 'slash') {
                    setActiveTab('actions');
                } else if (norm === 'mcp' || norm === 'servers') {
                    setActiveTab('mcp');
                } else if (norm === 'data-vault' || norm === 'datavault' || norm === 'datasheets') {
                    setActiveTab('data-vault');
                    setHasNewDataVault(false);
                }
            }
            if (title) {
                triggerHighlight(title);
            }

            const targetSkill = e?.detail?.targetSkill;
            const targetRule = e?.detail?.targetRule;
            const targetAction = e?.detail?.targetAction;
            const targetItem = e?.detail?.targetItem;

            if (targetSkill) {
                setActiveTab('actions');
                actions.setSkillEditForm({
                    name: targetSkill.name || '',
                    title: targetSkill.title || targetSkill.label || targetSkill.name || '',
                    description: targetSkill.description || targetSkill.desc || '',
                    body: targetSkill.body || targetSkill.content || ''
                });
                setFullPaneState({
                    mode: 'skill_edit',
                    isNew: false,
                    skill: targetSkill
                });
            } else if (targetRule) {
                setActiveTab('actions');
                actions.setRuleEditForm({
                    name: targetRule.name || '',
                    label: targetRule.label || targetRule.title || targetRule.name || '',
                    content: targetRule.content || targetRule.desc || ''
                });
                setFullPaneState({
                    mode: 'rule_edit',
                    isNew: false,
                    rule: targetRule
                });
            } else if (targetAction) {
                setActiveTab('actions');
                setFullPaneState({
                    mode: 'system_action_view',
                    action: targetAction
                });
            } else if (targetItem) {
                const itemType = e?.detail?.targetType || targetItem.type || (targetItem.id?.startsWith('/rule:') ? 'rule' : targetItem.id?.startsWith('/skill:') ? 'skill' : 'system_action');
                if (itemType === 'skill') {
                    setActiveTab('actions');
                    actions.setSkillEditForm({
                        name: targetItem.name || '',
                        title: targetItem.title || targetItem.label || targetItem.name || '',
                        description: targetItem.description || targetItem.desc || '',
                        body: targetItem.body || targetItem.content || ''
                    });
                    setFullPaneState({
                        mode: 'skill_edit',
                        isNew: false,
                        skill: targetItem
                    });
                } else if (itemType === 'rule') {
                    setActiveTab('actions');
                    actions.setRuleEditForm({
                        name: targetItem.name || '',
                        label: targetItem.label || targetItem.title || targetItem.name || '',
                        content: targetItem.content || targetItem.desc || ''
                    });
                    setFullPaneState({
                        mode: 'rule_edit',
                        isNew: false,
                        rule: targetItem
                    });
                } else {
                    setActiveTab('actions');
                    setFullPaneState({
                        mode: 'system_action_view',
                        action: targetItem
                    });
                }
            }
        };

        const handleVaultItemAdded = (e: any) => {
            const type = e?.detail?.type;
            const title = e?.detail?.title;
            if (type === 'memory') {
                setHasNewMemory(true);
            } else if (type === 'pdf') {
                setHasNewDataVault(true);
            }
            if (title) {
                triggerHighlight(title);
            }
        };

        window.addEventListener('app-open-memory-vault', handleVaultTab);
        window.addEventListener('app-set-vault-tab' as any, handleVaultTab);
        window.addEventListener('arc-vault-item-added' as any, handleVaultItemAdded);
        return () => {
            window.removeEventListener('app-open-memory-vault', handleVaultTab);
            window.removeEventListener('app-set-vault-tab' as any, handleVaultTab);
            window.removeEventListener('arc-vault-item-added' as any, handleVaultItemAdded);
            if (highlightTimeoutRef.current) clearTimeout(highlightTimeoutRef.current);
        };
    }, [triggerHighlight]);

    const isHighlighted = (nameOrTitle?: string) => {
        if (!highlightTitle || !nameOrTitle) return false;
        const cleanA = highlightTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
        const cleanB = nameOrTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (cleanA.length < 3 || cleanB.length < 3) return false;
        if (cleanA.includes(cleanB) || cleanB.includes(cleanA)) return true;
        const wordsA = highlightTitle.toLowerCase().split(/[\s_\-\.\(\)]+/).filter(w => w.length >= 4);
        const wordsB = nameOrTitle.toLowerCase().split(/[\s_\-\.\(\)]+/).filter(w => w.length >= 4);
        return wordsA.some(w => wordsB.includes(w));
    };

    // Native overlays handling
    useEffect(() => {
        if (isOpen) {
            window.dispatchEvent(new CustomEvent('arc-native-overlay-hide'));
            return () => {
                window.dispatchEvent(new CustomEvent('arc-native-overlay-show'));
            };
        }
    }, [isOpen]);

    // Keyboard escape listener
    useEffect(() => {
        if (!isOpen) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                if (memories.capsuleToDelete) {
                    e.preventDefault();
                    memories.setCapsuleToDelete(null);
                    return;
                }
                if (fullPaneState.mode !== 'none') {
                    e.preventDefault();
                    setFullPaneState({ mode: 'none' });
                    return;
                }
                if (mcp.isAddingMCP) {
                    e.preventDefault();
                    mcp.setIsAddingMCP(false);
                    return;
                }
                if (!memories.isConverting) {
                    e.preventDefault();
                    onClose();
                }
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, memories.capsuleToDelete, fullPaneState, mcp.isAddingMCP, memories.isConverting, onClose, memories.setCapsuleToDelete, mcp.setIsAddingMCP]);

    // Initial load when open
    useEffect(() => {
        if (isOpen) {
            void memories.loadCapsules();
            void actions.loadSkills();
            void mcp.loadMCP();
            actions.loadRules();
            void datasheets.loadDatasheets(false);
        }
    }, [isOpen]);

    useEffect(() => {
        if (!isOpen) return;
        return onArcEvent('arc-datasheets-updated', () => { void datasheets.loadDatasheets(true); });
    }, [isOpen, datasheets.loadDatasheets]);

    return {
        activeTab,
        setActiveTab,
        searchQuery,
        setSearchQuery,
        fullPaneState,
        setFullPaneState,
        hasNewMemory,
        setHasNewMemory,
        hasNewDataVault,
        setHasNewDataVault,
        isHighlighted,
        // Memories
        ...memories,
        // Actions
        ...actions,
        // MCP
        ...mcp,
        // Datasheets
        ...datasheets,
    };
}
