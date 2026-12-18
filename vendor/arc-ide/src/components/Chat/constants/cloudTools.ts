import { SPECIALIST_TOOL_CATALOG } from '../../../services/agents/specialists/specialistToolCatalog';

const STANDARD_CORE_TOOLS: string[] = [
    'read_file', 'edit_file', 'write_file', 'list_dir', 'explore_codebase', 'arduino_cli',
    'manage_arduino_board', 'manage_arduino_library', 'manage_arduino_sketch', 'manage_serial',
    'run_terminal_command', 'read_terminal_output', 'send_terminal_input', 'manage_web',
    'datasheet_hunter', 'remember_fact', 'memx_tool', 'call_specialist_agent', 'manage_subagents', 'run_script', 'load_to_editor', 'tool_search', 'external_tool_run'
];

export const CLOUD_MODE_TOOLS: Record<string, string[]> = {
    CODING: STANDARD_CORE_TOOLS,
    OFFICE: [...new Set([...SPECIALIST_TOOL_CATALOG.OFFICE.map(t => t.name), 'update_plan', 'run_script'])],
    SHOPPEE: [...new Set([...SPECIALIST_TOOL_CATALOG.SHOPPEE.map(t => t.name), 'update_plan', 'run_script'])],
    PICO: [...new Set([...SPECIALIST_TOOL_CATALOG.PICO.map(t => t.name), 'update_plan', 'run_script'])],
};

export type SidebarTool = {
    name: string;
    description?: string;
    parameters?: unknown;
    category?: string;
};

export type VoiceSTTProvider = 'auto' | 'cloud' | 'local';

export const CLOUD_CATEGORY_INFO: Record<string, { icon: string; label: string; color: string; order: number }> = {
    FileSystem: { icon: 'folder', label: 'File System', color: 'text-primary', order: 1 },
    Arduino: { icon: 'memory', label: 'Arduino', color: 'text-cyan-400', order: 2 },
    Terminal: { icon: 'terminal', label: 'Terminal', color: 'text-gray-300', order: 3 },
    Task: { icon: 'task_alt', label: 'Task', color: 'text-pink-400', order: 4 },
    Memory: { icon: 'memory', label: 'Memory', color: 'text-yellow-400', order: 5 },
    Web: { icon: 'public', label: 'Web', color: 'text-green-400', order: 6 },
    Knowledge: { icon: 'menu_book', label: 'Knowledge', color: 'text-blue-400', order: 7 },
    Integration: { icon: 'hub', label: 'Integration', color: 'text-orange-400', order: 8 },
    Other: { icon: 'build', label: 'Other', color: 'text-text-secondary', order: 99 },
};

export type ModePillarId = 'CODING' | 'OFFICE' | 'SHOPPEE' | 'PICO';
export type SpecialistAgentId = 'OFFICE' | 'SHOPPEE' | 'PICO';
export type AgentViewId = ModePillarId | SpecialistAgentId;
