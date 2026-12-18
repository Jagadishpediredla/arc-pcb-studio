import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { ModePillarId, SpecialistAgentId, CLOUD_MODE_TOOLS, SidebarTool } from '../constants/cloudTools';
import { ToolRegistry } from '../../../services/tools';
import { getArcSystemPrompt } from '../../../services/ai/systemPrompt';
import { buildLocalActiveToolDefinitions } from '../../../services/adk/client/localToolDefinitions';
import {
    OFFICE_SYSTEM_PROMPT, OFFICE_TOOLS,
    PICO_SYSTEM_PROMPT, PICO_TOOLS,
    SHOPPEE_SYSTEM_PROMPT, SHOPPEE_TOOLS
} from '../../../services/agents/specialists';
import {
    resetPreciseTools,
    setSystemContextTokens,
    setToolContextTokens,
    updateToolContext
} from '../../../services/contextWindowStore';
import { setModeChangeCallback } from '../../../services/tools/definitions/modeTools';

export interface UseAgentModePillarOptions {
    isActive?: boolean;
    isDataCore: boolean;
    lockedmodePillar?: ModePillarId;
    specialistAgentId?: SpecialistAgentId;
    activeSessionId?: string;
}

export interface AgentModeItem {
    id: string;
    label: string;
    icon: string;
    desc: string;
}

export interface UseAgentModePillarReturn {
    modePillar: ModePillarId;
    setModePillar: React.Dispatch<React.SetStateAction<ModePillarId>>;
    applymodePillar: (mode: ModePillarId) => void;
    requestmodePillarChange: (mode: ModePillarId, reason: string) => Promise<boolean>;
    syncmodePillarFromBackend: (sessionId: string) => Promise<void>;
    AGENT_MODES: AgentModeItem[];
    showmodePillarMenu: boolean;
    setShowmodePillarMenu: React.Dispatch<React.SetStateAction<boolean>>;
    modeMenuRef: React.RefObject<HTMLDivElement>;
    isModeAnimating: boolean;
}

export function useAgentModePillar({
    isActive = true,
    isDataCore,
    lockedmodePillar,
    specialistAgentId,
    activeSessionId,
}: UseAgentModePillarOptions): UseAgentModePillarReturn {
    // Agent Mode State - Can be changed by AI or manually via dropdown
    const [modePillar, setModePillar] = useState<ModePillarId>(
        (lockedmodePillar as ModePillarId) || 'CODING'
    );

    const [showmodePillarMenu, setShowmodePillarMenu] = useState(false);
    const modeMenuRef = useRef<HTMLDivElement>(null);
    const [isModeAnimating, setIsModeAnimating] = useState(false);
    const savedmodePillarRef = useRef<ModePillarId | null>(null);
    const pendingmodePillarRef = useRef<ModePillarId | null>(null);

    // Real System Prompt & Tool Token Counter computed dynamically from active in-app prompts and schemas
    useEffect(() => {
        resetPreciseTools();
        const specKey = (specialistAgentId || modePillar || 'CODING').toUpperCase();

        let promptText = '';
        let toolDefs: any[] = [];

        if (specKey === 'OFFICE') {
            promptText = OFFICE_SYSTEM_PROMPT;
            toolDefs = OFFICE_TOOLS;
        } else if (specKey === 'PICO') {
            promptText = PICO_SYSTEM_PROMPT;
            toolDefs = PICO_TOOLS;
        } else if (specKey === 'SHOPPEE') {
            promptText = SHOPPEE_SYSTEM_PROMPT;
            toolDefs = SHOPPEE_TOOLS;
        } else {
            promptText = getArcSystemPrompt();
            toolDefs = buildLocalActiveToolDefinitions(false);
        }

        const systemEstimated = Math.ceil((promptText || '').length / 4);
        const toolEstimated = Math.ceil(JSON.stringify(toolDefs || []).length / 4);

        setSystemContextTokens(systemEstimated);
        setToolContextTokens(toolEstimated, true);
    }, [specialistAgentId, modePillar]);

    const applymodePillar = useCallback((mode: ModePillarId) => {
        if (lockedmodePillar) return;
        setModePillar(mode);
        setShowmodePillarMenu(false);
    }, [lockedmodePillar]);

    const syncmodePillarFromBackend = useCallback(async (_sessionId: string) => {
        // Session mode is managed Local-First.
    }, []);

    const requestmodePillarChange = useCallback(async (mode: ModePillarId, _reason: string) => {
        if (lockedmodePillar) {
            applymodePillar(lockedmodePillar);
            return true;
        }

        applymodePillar(mode);

        if (!activeSessionId) {
            pendingmodePillarRef.current = mode;
        }

        // Sync main workspace view to match selected agent persona
        const modeToView: Record<ModePillarId, { view: string; mode: string }> = {
            'CODING': { view: 'files', mode: 'code' },
            'OFFICE': { view: 'office', mode: 'office' },
            'SHOPPEE': { view: 'extensions', mode: 'extensions' },
            'PICO': { view: 'circuit', mode: 'circuit' },
        };

        const target = modeToView[mode];
        if (target) {
            window.dispatchEvent(new CustomEvent('app-ui-navigate', {
                detail: { view: target.view, mode: target.mode }
            }));
        }

        return true;
    }, [activeSessionId, applymodePillar, lockedmodePillar]);

    const AGENT_MODES = useMemo(() => {
        const allModes = [
            { id: 'CODING', label: 'Coding', icon: 'code', desc: 'Unified engineering and research' },
        ];

        if (lockedmodePillar) {
            const locked = allModes.find(m => m.id === lockedmodePillar);
            return locked ? [locked] : allModes;
        }

        if (specialistAgentId) {
            const specialist = allModes.find(m => m.id === specialistAgentId);
            return specialist ? [specialist] : allModes;
        }

        return allModes;
    }, [lockedmodePillar, specialistAgentId]);

    useEffect(() => {
        setIsModeAnimating(true);
        const t = setTimeout(() => setIsModeAnimating(false), 2000);
        return () => clearTimeout(t);
    }, [modePillar]);

    const fallbackTools = useMemo<SidebarTool[]>(() => (
        Array.from(ToolRegistry.getTools().entries()).map(([name, tool]) => ({
            name,
            description: tool.description,
            parameters: tool.inputSchema,
        }))
    ), []);

    // Filter tools for current mode and update accurate context window tokens
    const filteredTools = useMemo<SidebarTool[]>(() => {
        const allowed = CLOUD_MODE_TOOLS[modePillar] || CLOUD_MODE_TOOLS.CODING;
        return fallbackTools.filter((t) => allowed.includes(t.name));
    }, [modePillar, fallbackTools]);

    useEffect(() => {
        if (!filteredTools || filteredTools.length === 0) {
            updateToolContext('');
            return;
        }

        const definitionsText = JSON.stringify(filteredTools.map(t => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters
        })));

        updateToolContext(definitionsText);
    }, [filteredTools]);

    // Mode Selector outside-click handler
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (modeMenuRef.current && !modeMenuRef.current.contains(event.target as Node)) {
                setShowmodePillarMenu(false);
            }
        };
        if (showmodePillarMenu) {
            document.addEventListener('mousedown', handleClickOutside);
        }
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [showmodePillarMenu]);

    useEffect(() => {
        if (lockedmodePillar && modePillar !== lockedmodePillar) {
            applymodePillar(lockedmodePillar);
        }
    }, [lockedmodePillar, modePillar, applymodePillar]);

    // --- AUTO-SWITCH: Listen for mode override from EditorArea ---
    useEffect(() => {
        if (!isActive) return;
        const handleSetmodePillar = (e: CustomEvent) => {
            const { mode: requestedMode, save, restore } = e.detail || {};

            if (save && requestedMode) {
                savedmodePillarRef.current = modePillar;
                void requestmodePillarChange(requestedMode as ModePillarId, 'editor-override');
                console.log(`[ChatSidebar] Auto-switched to ${requestedMode} (saved: ${modePillar})`);
            } else if (restore) {
                const restoreMode = savedmodePillarRef.current ?? 'CODING';
                savedmodePillarRef.current = null;
                void requestmodePillarChange(restoreMode, 'editor-restore');
                console.log(`[ChatSidebar] Restored agent mode → ${restoreMode}`);
            }
        };

        window.addEventListener('arc-set-agent-mode' as any, handleSetmodePillar);
        return () => window.removeEventListener('arc-set-agent-mode' as any, handleSetmodePillar);
    }, [isActive, modePillar, requestmodePillarChange]);

    // Connect mode change callback so switch_mode tool can update UI
    useEffect(() => {
        if (!isActive) return;
        setModeChangeCallback((mode: string, reason: string) => {
            console.log(`[Mode Switch] AI requested ${mode}: ${reason}`);
            if (isDataCore) return;
            void requestmodePillarChange(mode as ModePillarId, reason || 'tool');
        });
    }, [isActive, isDataCore, requestmodePillarChange]);

    // Persona auto-sync for specialist vs activeSessionId
    useEffect(() => {
        if (!isActive) return;

        if (specialistAgentId && ['OFFICE', 'SHOPPEE', 'PICO'].includes(specialistAgentId)) {
            applymodePillar(specialistAgentId as ModePillarId);
            return;
        }

        if (!activeSessionId) return;

        if (pendingmodePillarRef.current) {
            const pending = pendingmodePillarRef.current;
            pendingmodePillarRef.current = null;
            void requestmodePillarChange(pending, 'pending');
            return;
        }

        void syncmodePillarFromBackend(activeSessionId);
    }, [isActive, activeSessionId, applymodePillar, isDataCore, specialistAgentId, requestmodePillarChange, syncmodePillarFromBackend]);

    return {
        modePillar,
        setModePillar,
        applymodePillar,
        requestmodePillarChange,
        syncmodePillarFromBackend,
        AGENT_MODES,
        showmodePillarMenu,
        setShowmodePillarMenu,
        modeMenuRef,
        isModeAnimating,
    };
}
