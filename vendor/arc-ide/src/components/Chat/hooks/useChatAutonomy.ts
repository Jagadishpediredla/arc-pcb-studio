import { useState, useEffect } from 'react';
import { arcConfigManager } from '../../../services/config/arcConfigManager';
import {
    getAgentAutonomyMode,
    getRestrictedTools,
    saveRestrictedTools,
    getHILWhitelist,
    saveHILWhitelist,
    AgentAutonomyMode
} from '../../../services/adk/adkClient';

export interface UseChatAutonomyReturn {
    autonomyMode: AgentAutonomyMode;
    setAutonomyMode: React.Dispatch<React.SetStateAction<AgentAutonomyMode>>;
    restrictedTools: string[];
    hilWhitelist: string[];
    handleToggleRestrictedTool: (toolName: string) => void;
    handleRemoveWhitelistedTool: (toolName: string) => void;
}

export function useChatAutonomy(): UseChatAutonomyReturn {
    const [autonomyMode, setAutonomyMode] = useState<AgentAutonomyMode>(() => getAgentAutonomyMode());
    const [restrictedTools, setRestrictedToolsState] = useState<string[]>(() => getRestrictedTools());
    const [hilWhitelist, setHILWhitelistState] = useState<string[]>(() => getHILWhitelist());

    useEffect(() => {
        const handleHILStateChange = () => {
            setHILWhitelistState(getHILWhitelist());
            setRestrictedToolsState(getRestrictedTools());
        };
        const unsubscribeConfig = arcConfigManager.subscribe((cfg) => {
            if (cfg.agent?.autonomy_mode) {
                setAutonomyMode(cfg.agent.autonomy_mode);
            }
            if (Array.isArray(cfg.agent?.restricted_tools)) {
                setRestrictedToolsState(cfg.agent.restricted_tools);
            }
            if (Array.isArray(cfg.agent?.hil_whitelist)) {
                setHILWhitelistState(cfg.agent.hil_whitelist);
            }
        });
        window.addEventListener('arc-hil-state-change', handleHILStateChange);
        return () => {
            unsubscribeConfig();
            window.removeEventListener('arc-hil-state-change', handleHILStateChange);
        };
    }, []);

    const handleToggleRestrictedTool = (toolName: string) => {
        const current = getRestrictedTools();
        const next = current.includes(toolName)
            ? current.filter(t => t !== toolName)
            : [...current, toolName];
        saveRestrictedTools(next);
        setRestrictedToolsState(next);
        window.dispatchEvent(new CustomEvent('arc-hil-state-change'));
    };

    const handleRemoveWhitelistedTool = (toolName: string) => {
        const current = getHILWhitelist();
        const next = current.filter(t => t !== toolName);
        saveHILWhitelist(next);
        setHILWhitelistState(next);
        window.dispatchEvent(new CustomEvent('arc-hil-state-change'));
    };

    return {
        autonomyMode,
        setAutonomyMode,
        restrictedTools,
        hilWhitelist,
        handleToggleRestrictedTool,
        handleRemoveWhitelistedTool,
    };
}
