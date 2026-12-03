import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { localDB, ChatSession } from '../../../database/LocalDB';
import { localADK } from '../../../services/local_adk';
import { useFileZustandStore } from '../../../store/FileStore';
import { skillsService } from '../../../services/skills/skillsService';
import { customSlashService, CustomSlashItem } from '../../../services/customSlashCommands';
import { SYSTEM_ACTIONS } from '../../../services/skills/systemActions';
import { useModelStore } from '../../../store/ModelStore';
import { arcToast } from '../../../utils/toast';
import {
    createSerialLogReference,
    createOutputLogReference,
    createChatHistoryReference,
    getSessionPersona,
} from '../../../services/referenceContext';
import { ContentBlock } from '../../../utils/tokenization';
import { SlashItemDef } from './SlashMenuPopup';
import { adkClient } from '../../../services/adk/adkClient';

interface UseChatInputShortcutsProps {
    isOffice: boolean;
    isDataCore: boolean;
    isShoppee: boolean;
    isPico: boolean;
    isSpecialistOnlySlash: boolean;
    terminalLogs: string[];
    fileMetadata: Array<{ path: string; name: string }>;
    updateLastSegment: (text: string) => void;
    appendContextBlock: (block: ContentBlock) => void;
    currentInputRef: React.MutableRefObject<string>;
    inputRef: React.RefObject<HTMLTextAreaElement | null>;
    handleMentionToAI: (event: any) => Promise<void>;
    isPlanningMode: boolean;
    togglePlanningMode: () => void;
}

export const useChatInputShortcuts = ({
    isOffice,
    isDataCore,
    isShoppee,
    isPico,
    isSpecialistOnlySlash,
    terminalLogs,
    fileMetadata,
    updateLastSegment,
    appendContextBlock,
    currentInputRef,
    inputRef,
    handleMentionToAI,
    isPlanningMode,
    togglePlanningMode,
}: UseChatInputShortcutsProps) => {
    const slashMenuRef = useRef<HTMLDivElement>(null);
    const atMenuRef = useRef<HTMLDivElement>(null);
    const attachMenuRef = useRef<HTMLDivElement>(null);
    const modelMenuRef = useRef<HTMLDivElement>(null);
    const slashBtnRef = useRef<HTMLButtonElement>(null);
    const atBtnRef = useRef<HTMLButtonElement>(null);
    const attachBtnRef = useRef<HTMLButtonElement>(null);
    const modelBtnRef = useRef<HTMLButtonElement>(null);

    const [showSlashMenu, setShowSlashMenu] = useState(false);
    const [showAtMenu, setShowAtMenu] = useState(false);
    const [showAttachMenu, setShowAttachMenu] = useState(false);
    const [showModelMenu, setShowModelMenu] = useState(false);
    const [isRefreshingModels, setIsRefreshingModels] = useState(false);
    const [menuIndex, setMenuIndex] = useState(0);

    const [slashMenuSearch, setSlashMenuSearch] = useState('');
    const [atMenuSearch, setAtMenuSearch] = useState('');

    const [showChatPicker, setShowChatPicker] = useState(false);
    const [chatSearch, setChatSearch] = useState('');
    const [availableChatSessions, setAvailableChatSessions] = useState<ChatSession[]>([]);

    const [showFilePicker, setShowFilePicker] = useState(false);
    const [fileSearch, setFileSearch] = useState('');

    const [showCustomSlashModal, setShowCustomSlashModal] = useState(false);
    const [editingCustomSlashItem, setEditingCustomSlashItem] = useState<CustomSlashItem | null>(null);
    const [customSlashVersion, setCustomSlashVersion] = useState(0);

    const [scannedSkills, setScannedSkills] = useState<CustomSlashItem[]>([]);
    const customRules = useMemo(() => customSlashService.getRules(), [customSlashVersion]);

    const loadDiskSkills = useCallback(async (force = false) => {
        try {
            const projectDir = useFileZustandStore.getState().projectPath || await localADK.getCurrentDirectory().catch(() => '');
            const scanned = await skillsService.scanSkills(projectDir || undefined, force);

            const diskSkills: CustomSlashItem[] = scanned.map(s => ({
                id: s.id.startsWith('/') ? s.id : `/skill:${s.name}`,
                name: s.name,
                label: s.title || s.name,
                desc: s.description,
                content: s.body || s.description,
                type: 'skill',
                icon: s.icon || 'smart_toy',
                color: s.color || '#a855f7',
                location: s.location || `~/.arc/skills/${s.name}/SKILL.md`,
                createdAt: 0,
                updatedAt: 0
            }));
            setScannedSkills(diskSkills);
        } catch (err) {
            console.error('[ChatInputArea] Failed to sync skills from disk:', err);
        }
    }, []);

    useEffect(() => {
        loadDiskSkills();
        const handleSync = () => {
            setCustomSlashVersion(v => v + 1);
            loadDiskSkills(true);
        };
        window.addEventListener('arc-new-skill-created', handleSync);
        window.addEventListener('arc-custom-slash-updated', handleSync);
        window.addEventListener('arc-skills-updated', handleSync);
        return () => {
            window.removeEventListener('arc-new-skill-created', handleSync);
            window.removeEventListener('arc-custom-slash-updated', handleSync);
            window.removeEventListener('arc-skills-updated', handleSync);
        };
    }, [loadDiskSkills]);

    useEffect(() => {
        if (showAtMenu) {
            localDB.listAllSessions().then(sessions => {
                setAvailableChatSessions(sessions || []);
            }).catch(() => {});
        }
    }, [showAtMenu]);

    const SLASH_COMMANDS = useMemo(() => {
        if (isOffice) {
            return [
                { id: '/summarize', label: 'Summarize', desc: 'Synthesize content', color: '#60a5fa', icon: 'summarize', category: 'Context' },
                { id: '/format', label: 'Format', desc: 'Auto-format document', color: '#fbbf24', icon: 'format_paint', category: 'Action' },
                { id: '/scan', label: 'Scan', desc: 'Scan layout/data', color: '#4ade80', icon: 'document_scanner', category: 'Action' },
                { id: '/chart', label: 'Chart', desc: 'Generate charts', color: '#22d3ee', icon: 'insert_chart', category: 'Action' }
            ];
        }
        if (isDataCore) {
            return [
                { id: '/search', label: 'Search', desc: 'Search memories', color: '#c084fc', icon: 'search', category: 'Context' },
                { id: '/research', label: 'Research', desc: 'Deep web research', color: '#f87171', icon: 'travel_explore', category: 'Context' },
                { id: '/summarize', label: 'Summarize', desc: 'Synthesize context', color: '#2dd4bf', icon: 'summarize', category: 'Context' },
                { id: '/extract', label: 'Extract', desc: 'Extract key facts', color: '#fbbf24', icon: 'data_object', category: 'Action' }
            ];
        }
        if (isShoppee) {
            return [
                { id: '/search', label: 'Search', desc: 'Search marketplace', color: '#fbbf24', icon: 'search', category: 'Context' },
                { id: '/compare', label: 'Compare', desc: 'Compare vendors', color: '#60a5fa', icon: 'balance', category: 'Context' },
                { id: '/bom', label: 'BOM', desc: 'Source entire BOM', color: '#f87171', icon: 'fact_check', category: 'Action' },
                { id: '/cart', label: 'Cart', desc: 'Manage shopping cart', color: '#2dd4bf', icon: 'shopping_cart', category: 'Action' }
            ];
        }
        if (isPico) {
            return [
                { id: '/circuit', label: 'Circuit', desc: 'Design schematic & block diagram', color: '#06b6d4', icon: 'memory', category: 'Design' },
                { id: '/pinout', label: 'Pinout', desc: 'MCU GPIO & bus pin mapping', color: '#38bdf8', icon: 'developer_board', category: 'Hardware' },
                { id: '/sensors', label: 'Sensors', desc: 'Add sensor block to circuit', color: '#4ade80', icon: 'sensors', category: 'Components' },
                { id: '/power', label: 'Power', desc: 'Calculate current draw & voltage regulators', color: '#fbbf24', icon: 'bolt', category: 'Power' },
                { id: '/export', label: 'Export', desc: 'Export schematic or netlist', color: '#a78bfa', icon: 'file_download', category: 'Action' }
            ];
        }
        return SYSTEM_ACTIONS.map(action => ({
            id: action.id,
            label: action.label,
            desc: action.desc,
            color: action.color,
            icon: action.icon,
            category: 'System Action',
            directives: action.directives
        }));
    }, [isOffice, isDataCore, isShoppee, isPico]);

    const allSlashItems: SlashItemDef[] = useMemo(() => {
        const sysActions: SlashItemDef[] = SYSTEM_ACTIONS.map(action => ({
            id: action.id,
            label: action.label,
            desc: action.desc,
            color: action.color,
            icon: action.icon,
            category: 'System Action',
            directives: action.directives,
            rawItem: undefined as any
        }));

        const combined = [...SLASH_COMMANDS.map(c => ({ ...c, rawItem: undefined as any }))];
        for (const sa of sysActions) {
            if (!combined.some(c => c.id === sa.id)) {
                combined.push(sa);
            }
        }

        return [
            ...combined,
            ...scannedSkills.map(s => ({
                id: s.id,
                label: s.label,
                desc: s.desc,
                color: s.color,
                icon: s.icon,
                category: 'Skill',
                rawItem: s
            })),
            ...customRules.map(r => ({
                id: r.id,
                label: r.label,
                desc: r.desc,
                color: r.color,
                icon: r.icon,
                category: 'Rule',
                rawItem: r
            }))
        ];
    }, [SLASH_COMMANDS, scannedSkills, customRules]);

    const filteredSlashItems = useMemo(() => {
        if (!slashMenuSearch.trim()) return allSlashItems;
        const q = slashMenuSearch.trim().toLowerCase().replace(/^\//, '');
        return allSlashItems.filter(item => {
            const cleanId = item.id.replace(/^\//, '').toLowerCase();
            const cleanLabel = (item.label || '').toLowerCase();
            const cleanCategory = (item.category || '').toLowerCase();
            const cleanDesc = (item.desc || '').toLowerCase();
            return cleanId.includes(q) || cleanLabel.includes(q) || cleanCategory.includes(q) || cleanDesc.includes(q);
        });
    }, [allSlashItems, slashMenuSearch]);

    const systemActionItems = useMemo(() => 
        filteredSlashItems.filter(c => c.category === 'System Action' || c.category === 'Directive' || c.category === 'Context' || c.category === 'Action'),
        [filteredSlashItems]
    );
    const skillItems = useMemo(() => 
        filteredSlashItems.filter(c => c.category === 'Skill'),
        [filteredSlashItems]
    );
    const ruleItems = useMemo(() => 
        filteredSlashItems.filter(c => c.category === 'Rule'),
        [filteredSlashItems]
    );

    const [collapsedSlashCategories, setCollapsedSlashCategories] = useState<Record<string, boolean>>(() => {
        try {
            const saved = localStorage.getItem('arc_slash_collapsed_categories');
            return saved ? JSON.parse(saved) : {};
        } catch {
            return {};
        }
    });

    const toggleSlashCategory = useCallback((catKey: string) => {
        setCollapsedSlashCategories(prev => {
            const next = { ...prev, [catKey]: !prev[catKey] };
            try {
                localStorage.setItem('arc_slash_collapsed_categories', JSON.stringify(next));
            } catch {}
            return next;
        });
    }, []);

    const isSearchingSlash = slashMenuSearch.trim().length > 0;
    const isActionsCollapsed = !isSearchingSlash && !!collapsedSlashCategories['actions'];
    const isSkillsCollapsed = !isSearchingSlash && !!collapsedSlashCategories['skills'];
    const isRulesCollapsed = !isSearchingSlash && !!collapsedSlashCategories['rules'];

    const filteredFileEntries = useMemo(() => {
        if (!showAtMenu) return [];
        const search = atMenuSearch.toLowerCase();
        return (fileMetadata || [])
            .filter(f => {
                if (!f.name) return false;
                if (f.path.includes('node_modules') || f.path.includes('.git')) return false;
                if (!search) return true;
                return f.name.toLowerCase().includes(search) || f.path.toLowerCase().includes(search);
            })
            .map(f => [f.path, f] as [string, { name: string; path?: string }])
            .slice(0, 50);
    }, [fileMetadata, atMenuSearch, showAtMenu]);

    const handleSelectSerialReference = async () => {
        let triggerVal = currentInputRef.current;
        const lastAtPos = triggerVal.lastIndexOf('@');
        if (lastAtPos !== -1 && (lastAtPos === 0 || triggerVal[lastAtPos - 1] === ' ' || triggerVal[lastAtPos - 1] === '\n')) {
            triggerVal = triggerVal.slice(0, lastAtPos);
        } else if (triggerVal.endsWith('@')) {
            triggerVal = triggerVal.slice(0, -1);
        }
        updateLastSegment(triggerVal);
        currentInputRef.current = triggerVal;
        const block = await createSerialLogReference(terminalLogs);
        appendContextBlock(block);
        setShowAtMenu(false);
        setAtMenuSearch('');
        inputRef.current?.focus();
    };

    const handleSelectOutputReference = async () => {
        let triggerVal = currentInputRef.current;
        const lastAtPos = triggerVal.lastIndexOf('@');
        if (lastAtPos !== -1 && (lastAtPos === 0 || triggerVal[lastAtPos - 1] === ' ' || triggerVal[lastAtPos - 1] === '\n')) {
            triggerVal = triggerVal.slice(0, lastAtPos);
        } else if (triggerVal.endsWith('@')) {
            triggerVal = triggerVal.slice(0, -1);
        }
        updateLastSegment(triggerVal);
        currentInputRef.current = triggerVal;
        const block = await createOutputLogReference(terminalLogs);
        appendContextBlock(block);
        setShowAtMenu(false);
        setAtMenuSearch('');
        inputRef.current?.focus();
    };

    const handleSelectChatReference = async (session: ChatSession) => {
        let triggerVal = currentInputRef.current;
        const lastAtPos = triggerVal.lastIndexOf('@');
        if (lastAtPos !== -1 && (lastAtPos === 0 || triggerVal[lastAtPos - 1] === ' ' || triggerVal[lastAtPos - 1] === '\n')) {
            triggerVal = triggerVal.slice(0, lastAtPos);
        } else if (triggerVal.endsWith('@')) {
            triggerVal = triggerVal.slice(0, -1);
        }
        updateLastSegment(triggerVal);
        currentInputRef.current = triggerVal;
        const block = await createChatHistoryReference(session);
        appendContextBlock(block);
        setShowChatPicker(false);
        setShowAtMenu(false);
        setAtMenuSearch('');
        inputRef.current?.focus();
    };

    const insertText = (text: string, isContext = false) => {
        let newVal = currentInputRef.current;
        if (text.startsWith('/') || showSlashMenu) {
            const lastSlashPos = newVal.lastIndexOf('/');
            if (lastSlashPos !== -1 && (lastSlashPos === 0 || newVal[lastSlashPos - 1] === ' ' || newVal[lastSlashPos - 1] === '\n')) {
                newVal = newVal.slice(0, lastSlashPos);
            }
        } else if (isContext || showAtMenu) {
            const lastAtPos = newVal.lastIndexOf('@');
            if (lastAtPos !== -1 && (lastAtPos === 0 || newVal[lastAtPos - 1] === ' ' || newVal[lastAtPos - 1] === '\n')) {
                newVal = newVal.slice(0, lastAtPos);
            }
        }
        if (newVal.endsWith('/') || newVal.endsWith('@')) {
            newVal = newVal.slice(0, -1);
        }
        
        if (isContext) {
            updateLastSegment(newVal);
            currentInputRef.current = newVal;
            const fileName = text.split(/[/\\]/).pop() || '';
            const isImg = /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(fileName);
            handleMentionToAI({ 
                detail: { 
                    type: isImg ? 'image' : (text.startsWith('/') || text.startsWith('@') ? 'text' : 'file'),
                    path: text,
                    label: fileName,
                    metadata: {
                        path: text,
                        fileName: fileName,
                        mimeType: isImg ? `image/${fileName.split('.').pop()?.toLowerCase() === 'jpg' ? 'jpeg' : fileName.split('.').pop()?.toLowerCase()}` : undefined
                    }
                } 
            });
        } else if (text.startsWith('/')) {
            const skill = scannedSkills.find(s => s.id === text || s.name === text.replace(/^\/skill:/, '').replace(/^\//, ''));
            const rule = customRules.find(r => r.id === text);
            const cmd = SLASH_COMMANDS.find(c => c.id === text) || SYSTEM_ACTIONS.find(a => a.id === text);
            
            updateLastSegment(newVal);
            currentInputRef.current = newVal;
            if (skill) {
                const skillLocation = skill.location || `~/.arc/skills/${skill.name}/SKILL.xml`;
                const inlineBody = skill.content && skill.content !== skill.desc
                    ? `\nInstructions:\n${skill.content}`
                    : '';
                appendContextBlock({
                    type: 'command' as any,
                    content: `[SKILL ATTACHED: ${skill.label}]\nLocation: ${skillLocation}\nDescription: ${skill.desc}${inlineBody}\nDirective: Apply these skill instructions directly.${inlineBody ? '' : ` If you have file tools and need full details, inspect "${skillLocation}" on-demand.`}`,
                    label: skill.label,
                    metadata: {
                        icon: skill.icon || 'smart_toy',
                        color: skill.color || '#a855f7',
                        source: 'slash-skill'
                    }
                });
            } else if (rule) {
                appendContextBlock({
                    type: 'command' as any,
                    content: `<<RULE:${rule.name}>>\n${rule.content}\n<<END>>`,
                    label: rule.label,
                    metadata: {
                        icon: rule.icon || 'verified_user',
                        color: rule.color || '#10b981',
                        source: 'slash-rule'
                    }
                });
            } else if (cmd) {
                appendContextBlock({
                    type: 'command' as any,
                    content: (cmd as any).directives || cmd.id,
                    label: cmd.label,
                    metadata: {
                        icon: cmd.icon,
                        color: cmd.color,
                        source: 'slash-command'
                    }
                });
                if (text === '/plan' && !isPlanningMode) {
                    togglePlanningMode();
                }
            } else {
                appendContextBlock({
                    type: 'command' as any,
                    content: text,
                    label: text.slice(1),
                    metadata: {
                        icon: 'terminal',
                        color: '#fbbf24',
                        source: 'slash-command'
                    }
                });
            }
        } else {
            updateLastSegment(newVal + text + ' ');
            currentInputRef.current = newVal + text + ' ';
        }
        
        setShowAtMenu(false);
        setShowSlashMenu(false);
        setSlashMenuSearch('');
        setAtMenuSearch('');
        inputRef.current?.focus();
    };

    const handleRefreshModels = async (e?: React.MouseEvent) => {
        if (e) e.stopPropagation();
        if (isRefreshingModels) return;
        setIsRefreshingModels(true);
        try {
            await adkClient.refreshModelsFromCloud();
            arcToast.success('Models synchronized from Cloud');
        } catch {
            arcToast.error('Failed to sync models from Cloud Run');
        } finally {
            setIsRefreshingModels(false);
        }
    };

    // Close menus when clicking outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            const target = e.target as Node;
            if (showSlashMenu && slashMenuRef.current && !slashMenuRef.current.contains(target) && !slashBtnRef.current?.contains(target)) {
                setShowSlashMenu(false);
                setSlashMenuSearch('');
            }
            if (showAtMenu && atMenuRef.current && !atMenuRef.current.contains(target) && !atBtnRef.current?.contains(target)) {
                setShowAtMenu(false);
                setShowChatPicker(false);
                setShowFilePicker(false);
                setAtMenuSearch('');
            }
            if (showAttachMenu && attachMenuRef.current && !attachMenuRef.current.contains(target) && !attachBtnRef.current?.contains(target)) {
                setShowAttachMenu(false);
            }
            if (showModelMenu && modelMenuRef.current && !modelMenuRef.current.contains(target) && !modelBtnRef.current?.contains(target)) {
                setShowModelMenu(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [showSlashMenu, showAtMenu, showAttachMenu, showModelMenu]);

    return {
        slashMenuRef,
        atMenuRef,
        attachMenuRef,
        modelMenuRef,
        slashBtnRef,
        atBtnRef,
        attachBtnRef,
        modelBtnRef,
        showSlashMenu,
        setShowSlashMenu,
        showAtMenu,
        setShowAtMenu,
        showAttachMenu,
        setShowAttachMenu,
        showModelMenu,
        setShowModelMenu,
        isRefreshingModels,
        menuIndex,
        setMenuIndex,
        slashMenuSearch,
        setSlashMenuSearch,
        atMenuSearch,
        setAtMenuSearch,
        showChatPicker,
        setShowChatPicker,
        chatSearch,
        setChatSearch,
        availableChatSessions,
        showFilePicker,
        setShowFilePicker,
        fileSearch,
        setFileSearch,
        showCustomSlashModal,
        setShowCustomSlashModal,
        editingCustomSlashItem,
        setEditingCustomSlashItem,
        setCustomSlashVersion,
        allSlashItems,
        filteredSlashItems,
        systemActionItems,
        skillItems,
        ruleItems,
        isActionsCollapsed,
        isSkillsCollapsed,
        isRulesCollapsed,
        toggleSlashCategory,
        filteredFileEntries,
        handleSelectSerialReference,
        handleSelectOutputReference,
        handleSelectChatReference,
        insertText,
        handleRefreshModels,
        getSessionPersona,
        SLASH_COMMANDS,
    };
};
