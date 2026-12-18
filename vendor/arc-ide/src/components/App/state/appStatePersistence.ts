import { AppMode, ChatMessage } from '../../../types';
import { getActiveSessionIdSync } from '../../../services/activeSessionConfig';
import { chatSessionCache } from '../../../store/chatSessionCache';
import {
    readStorageBool,
    readStorageString,
    writeStorageString,
} from '../../../services/storage/workspaceStorage';

export type SidebarViewId =
    | 'files'
    | 'knowledge'
    | 'office'
    | 'source-control'
    | 'settings'
    | 'hardware'
    | 'search'
    | 'circuit'
    | 'extensions'
    | 'debugger';

export const VALID_FOCUSED_AGENT_MODES = [
    'CODING',
    'OFFICE',
    'SHOPPEE',
    'PICO',
] as const;

export const VIEW_TO_AGENT_MODE: Record<string, string> = {
    office: 'OFFICE',
    extensions: 'SHOPPEE',
    circuit: 'PICO',
    knowledge: 'CODING',
    datacore: 'CODING',
    debugger: 'CODING',
    hardware: 'CODING',
    files: 'CODING',
    search: 'CODING',
    'source-control': 'CODING',
};

export const VALID_AGENT_SIDEBAR_VIEWS: ReadonlySet<string> = new Set([
    'files',
    'search',
    'debugger',
    'office',
    'extensions',
    'circuit',
    'hardware',
    'source-control',
    'knowledge',
    'datacore',
]);

export const VIEW_TO_TILE: Record<string, string> = {
    code: 'code',
    source: 'code',
    files: 'code',
    control: 'control',
    terminal: 'terminal',
    serial: 'terminal',
    specs: 'specs',
    tools: 'tools',
    'arduino-tools': 'tools',
    arduino_tools: 'tools',
    mcad: 'mcad',
    circuit: 'circuit',
    office: 'office',
    extensions: 'extensions',
    hardware: 'hardware',
    'source-control': 'source-control',
    knowledge: 'knowledge',
};

export function readInitialOnboardingCompleted(): boolean {
    if (typeof window === 'undefined') return true;
    const hasSession = Boolean(
        readStorageString('arcAuthUserJson') ||
            readStorageString('arc-auth-user-json') ||
            readStorageString('userId')
    );
    if (hasSession) {
        writeStorageString('arc-onboarding-completed', 'true');
        return true;
    }
    return false;
}

export function readInitialSidebarView(): SidebarViewId {
    const stored = readStorageString('arc-sidebar-view');
    if (stored && VALID_AGENT_SIDEBAR_VIEWS.has(stored)) {
        return stored as SidebarViewId;
    }
    return 'files';
}

export function readInitialLastPrimaryMode(): AppMode {
    return readStorageString('arc-last-primary-mode') === 'code' ? 'code' : 'agent';
}

export function readInitialLastEditorMode(): AppMode {
    const stored = readStorageString('arc-last-editor-mode') as AppMode;
    return stored && ['code', 'control', 'ui-designer', 'command-center'].includes(stored)
        ? stored
        : 'code';
}

export function readInitialFocusedAgentMode(): string {
    const saved = readStorageString('arc-focused-agent-mode');
    if (saved && (VALID_FOCUSED_AGENT_MODES as readonly string[]).includes(saved)) {
        return saved;
    }
    return 'CODING';
}

export function readInitialSubAgentShiftMode(): 'auto_shift' | 'keep_main_agent' {
    return (
        (readStorageString('arc_subagent_shift_mode') as 'auto_shift' | 'keep_main_agent') ||
        'auto_shift'
    );
}

export function readInitialCommandPanelVisible(): boolean {
    if (readStorageBool('arc-command-panel-fullscreen', false)) {
        return true;
    }
    return readStorageBool('arc-agent-show-command-panel', false);
}

export function readInitialCommandPanelExplicitlyClosed(): boolean {
    if (readStorageBool('arc-command-panel-fullscreen', false)) return false;
    return readStorageString('arc-agent-show-command-panel') === 'false';
}

export function readInitialShowAppHeader(): boolean {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('arc-show-app-header', 'true');
        }
    } catch {}
    return true;
}

export function readInitialAgentShowChat(): boolean {
    return readStorageString('arc-agent-show-chat') !== 'false';
}

export function readInitialAgentExplorerPinned(): boolean {
    return readStorageBool('arc-agent-explorer-pinned', false);
}

export function persistAppModeAndView(mode: AppMode, activeView: string, lastPrimaryMode: AppMode): void {
    writeStorageString('arc-app-mode', mode);
    writeStorageString('arc-sidebar-view', activeView);
    writeStorageString('arc-last-primary-mode', lastPrimaryMode);
}

export function hydrateBootChatMessages(projectOrSessionId: string, isDirectSession = false): ChatMessage[] {
    try {
        const sid = isDirectSession ? projectOrSessionId : getActiveSessionIdSync(projectOrSessionId);
        if (sid) {
            const cached = chatSessionCache.get(sid);
            if (cached && cached.length > 0) return cached;
        }
    } catch {
        // Ignore boot hydration failures
    }
    return [];
}
