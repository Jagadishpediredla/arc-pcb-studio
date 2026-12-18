import { CANONICAL_AGENTS, MAIN_AGENT_META } from '../../../services/agents/canonicalAgentNames';
export interface IntercomHandoffMeta {
    isIntercom: boolean;
    callerRaw?: string;
    callerLabel: string;
    callerIcon: string;
    callerColor: string;
    targetLabel: string;
    targetIcon: string;
    targetColor: string;
    intent?: string;
    cleanText: string;
}

const CALLER_REGEX = /\[(?:CALLER|AGENT CALLER):\s*([^\]]+)\]/i;
const INTENT_REGEX = /\[COMMUNICATION INTENT:\s*([^\]]+)\]/i;
const ROLE_PROTOCOL_REGEX = /\[ROLE PROTOCOL(?: - |:\s*|\s+)([^\]]+)\](?::[^\n]*|[^\n]*)(?:\r?\n)*/i;

export function stripIntercomMetadata(text?: string | null): string {
    if (!text || typeof text !== 'string') return '';
    return text
        .replace(/\[(?:CALLER|AGENT CALLER):\s*[^\]]+\][ \t]*(?:\r?\n)*/gi, '')
        .replace(/\[COMMUNICATION INTENT:\s*[^\]]+\][ \t]*(?:\r?\n)*/gi, '')
        .replace(/\[ROLE PROTOCOL(?: - |:\s*|\s+)[^\]]+\](?::[^\n]*|[^\n]*)(?:\r?\n)*/gi, '')
        .replace(/\[(?:TARGET|TARGET AGENT|SPECIALIST):\s*[^\]]+\][ \t]*(?:\r?\n)*/gi, '')
        .replace(/\[(?:SYSTEM NOTICE|NOTICE):\s*[^\]]+\][ \t]*(?:\r?\n)*/gi, '')
        .replace(/\[(?:INTERCOM WORKSPACE|RULES):\s*[^\]]+\][ \t]*(?:\r?\n)*/gi, '')
        .trim();
}

export function parseIntercomCaller(rawText: string | undefined | null, sidebarId?: string): IntercomHandoffMeta | null {
    if (!rawText || typeof rawText !== 'string') return null;

    const callerMatch = rawText.match(CALLER_REGEX);
    const intentMatch = rawText.match(INTENT_REGEX);
    const roleMatch = rawText.match(ROLE_PROTOCOL_REGEX);

    if (!callerMatch && !intentMatch && !roleMatch) {
        return null;
    }

    const callerRaw = callerMatch ? callerMatch[1].trim() : 'MAIN ARC AGENT';
    const cUpper = callerRaw.toUpperCase();

    let callerLabel: string = MAIN_AGENT_META.displayName;
    let callerIcon: string = MAIN_AGENT_META.icon;
    let callerColor: string = MAIN_AGENT_META.color;

    if (cUpper.includes('MAIN')) {
        callerLabel = MAIN_AGENT_META.displayName;
        callerIcon = MAIN_AGENT_META.icon;
        callerColor = MAIN_AGENT_META.color;
    } else if (cUpper.includes('SHOPPEE')) {
        callerLabel = CANONICAL_AGENTS.SHOPPEE.displayName;
        callerIcon = CANONICAL_AGENTS.SHOPPEE.icon;
        callerColor = CANONICAL_AGENTS.SHOPPEE.color;
    } else if (cUpper.includes('PICO')) {
        callerLabel = CANONICAL_AGENTS.PICO.displayName;
        callerIcon = CANONICAL_AGENTS.PICO.icon;
        callerColor = CANONICAL_AGENTS.PICO.color;
    } else if (cUpper.includes('OFFICE')) {
        callerLabel = CANONICAL_AGENTS.OFFICE.displayName;
        callerIcon = CANONICAL_AGENTS.OFFICE.icon;
        callerColor = CANONICAL_AGENTS.OFFICE.color;
    } else if (cUpper.includes('KNOWLEDGE') || cUpper.includes('DATACORE')) {
        callerLabel = 'DataCore';
        callerIcon = 'menu_book';
        callerColor = 'text-indigo-400';
    } else if (cUpper.includes('HARDWARE')) {
        callerLabel = 'Hardware Debug';
        callerIcon = 'bug_report';
        callerColor = 'text-rose-400';
    } else {
        callerLabel = callerRaw
            .split(/[\s_-]+/)
            .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
            .join(' ');
        callerIcon = 'smart_toy';
        callerColor = 'text-text-secondary';
    }

    // Determine target subagent
    const roleTarget = roleMatch ? roleMatch[1].trim().toUpperCase() : null;

    let targetLabel = 'Sub-Agent';
    let targetIcon = 'support_agent';
    let targetColor = 'text-purple-400';

    const normalizedSidebar = (sidebarId || '').toLowerCase();
    const effectiveTarget = roleTarget || normalizedSidebar;

    if (effectiveTarget.includes('PICO') || effectiveTarget === 'circuit') {
        targetLabel = CANONICAL_AGENTS.PICO.displayName;
        targetIcon = CANONICAL_AGENTS.PICO.icon;
        targetColor = CANONICAL_AGENTS.PICO.color;
    } else if (effectiveTarget.includes('SHOPPEE') || effectiveTarget === 'extensions') {
        targetLabel = CANONICAL_AGENTS.SHOPPEE.displayName;
        targetIcon = CANONICAL_AGENTS.SHOPPEE.icon;
        targetColor = CANONICAL_AGENTS.SHOPPEE.color;
    } else if (effectiveTarget.includes('OFFICE') || effectiveTarget === 'office') {
        targetLabel = CANONICAL_AGENTS.OFFICE.displayName;
        targetIcon = CANONICAL_AGENTS.OFFICE.icon;
        targetColor = CANONICAL_AGENTS.OFFICE.color;
    } else if (effectiveTarget.includes('KNOWLEDGE') || effectiveTarget.includes('DATACORE') || effectiveTarget === 'knowledge') {
        targetLabel = 'DataCore';
        targetIcon = 'menu_book';
        targetColor = 'text-indigo-400';
    } else if (effectiveTarget.includes('HARDWARE') || effectiveTarget === 'hardware') {
        targetLabel = 'Hardware Debug';
        targetIcon = 'bug_report';
        targetColor = 'text-rose-400';
    }

    // Determine intent badge label
    let intent: string | undefined;
    if (intentMatch) {
        const rawIntent = intentMatch[1].trim().toUpperCase();
        if (rawIntent === 'TASK') intent = 'Task';
        else if (rawIntent === 'QUESTION') intent = 'Question';
        else if (rawIntent === 'SHARE_INFO') intent = 'Info';
        else if (rawIntent === 'QUERY') intent = 'Query';
        else if (rawIntent === 'EXECUTE') intent = 'Execute';
        else {
            intent = rawIntent
                .split(/[\s_-]+/)
                .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
                .join(' ');
        }
    }

    // Strip out caller, intent, and steering headers to reveal clean user instruction text
    const cleanText = stripIntercomMetadata(rawText);

    return {
        isIntercom: true,
        callerRaw,
        callerLabel,
        callerIcon,
        callerColor,
        targetLabel,
        targetIcon,
        targetColor,
        intent,
        cleanText: cleanText || rawText
    };
}
