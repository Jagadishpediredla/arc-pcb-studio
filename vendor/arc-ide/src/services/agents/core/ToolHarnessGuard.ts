/**
 * ToolHarnessGuard — SOTA Pre-Execution Tool Normalizer, Alias Healer,
 * Embedded Tool-Call Extractor, Codex `apply_patch` Parser & Ping-Pong Loop Detector
 *
 * Inspired by OpenAI Codex CLI (`codex-rs/core`) and DeepSeek V3/R1 Harness standards.
 * Strict portability constraint: 100% pure TypeScript, zero Node/Electron native dependencies.
 */

import { ModelToolCall, ToolDefinition } from '../types';

function levenshteinDistance(a: string, b: string): number {
    const m = a.length, n = b.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
        }
    }
    return dp[m][n];
}

export function suggestSimilarTools(
    requested: string,
    availableTools: string[],
    maxResults = 3,
    maxDistance = 4
): string[] {
    const reqLower = String(requested || '').toLowerCase().trim();
    if (!reqLower) return [];
    const scored: Array<{ name: string; score: number }> = [];
    for (const tool of safeAvailable) {
        const tLower = tool.toLowerCase();
        if (tLower.includes(reqLower) || reqLower.includes(tLower)) {
            scored.push({ name: tool, score: 1 });
            continue;
        }
        const dist = levenshteinDistance(reqLower, tLower);
        if (dist <= maxDistance) scored.push({ name: tool, score: dist });
    }
    scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
    return scored.slice(0, maxResults).map(s => s.name);
}

// ============================================================================
// 1. Canonical Cross-Harness Tool Name Alias & Fuzzy Typo Resolver
// ============================================================================

const CROSS_HARNESS_TOOL_ALIASES: Record<string, string[]> = {
    view_file: ['read_file', 'read_file_smart'],
    read_file_smart: ['read_file'],
    cat_file: ['read_file'],
    open_file: ['read_file'],
    replace_file_content: ['edit_file', 'patch_file'],
    multi_replace_file_content: ['edit_file', 'patch_file'],
    str_replace_editor: ['edit_file', 'patch_file'],
    str_replace: ['edit_file', 'patch_file'],
    apply_diff: ['patch_file', 'edit_file'],
    apply_patch: ['apply_patch', 'patch_file', 'edit_file'],
    write_to_file: ['write_file'],
    create_file: ['write_file'],
    save_file: ['write_file'],
    list_directory: ['list_dir'],
    list_files: ['list_dir'],
    read_dir: ['list_dir'],
    search_files: ['explore_codebase', 'list_dir'],
    ls: ['list_dir'],
    find_by_name: ['explore_codebase', 'list_dir'],
    grep_search: ['explore_codebase', 'search_in_files'],
    grep: ['explore_codebase', 'search_in_files'],
    ripgrep: ['explore_codebase', 'search_in_files'],
    file_search: ['explore_codebase', 'search_in_files'],
    exec_command: ['run_terminal_command', 'execute_command'],
    run_command: ['run_terminal_command', 'execute_command'],
    bash: ['run_terminal_command', 'execute_command'],
    sh: ['run_terminal_command', 'execute_command'],
    shell: ['run_terminal_command', 'execute_command'],
    write_stdin: ['send_terminal_input', 'manage_task'],
    manage_arduino_libraries: ['manage_arduino_library', 'arduino_cli'],
    manage_arduino_boards: ['manage_arduino_board', 'arduino_cli'],
    manage_arduino_sketches: ['manage_arduino_sketch', 'arduino_cli'],
    compile_sketch: ['compile_arduino_sketch', 'manage_arduino_sketch'],
    upload_sketch: ['upload_arduino_sketch', 'manage_arduino_sketch'],
    serial_monitor: ['manage_serial'],
    todo_write: ['update_plan', 'manage_todos']
};

export interface ToolNameResolution {
    resolvedName: string;
    wasHealed: boolean;
    originalName: string;
    suggestions?: string[];
}

export function resolveToolName(
    requestedName: string,
    availableTools: string[] = [],
    hasToolFn?: (name: string) => boolean
): ToolNameResolution {
    const clean = String(requestedName || '').trim();
    if (!clean) return { resolvedName: clean, wasHealed: false, originalName: clean };

    const safeAvailable = Array.isArray(availableTools) ? availableTools : [];
    const availableSet = new Set(safeAvailable);
    const hasFilter = availableSet.size > 0 || Boolean(hasToolFn);
    const checkExists = (c: string): boolean => availableSet.has(c) || (hasToolFn ? hasToolFn(c) : false);

    if (checkExists(clean)) return { resolvedName: clean, wasHealed: false, originalName: clean };

    const snakeClean = clean
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/[-\s]+/g, '_')
        .toLowerCase();

    if (checkExists(snakeClean)) return { resolvedName: snakeClean, wasHealed: true, originalName: clean };

    for (const tool of availableTools) {
        if (tool.toLowerCase() === clean.toLowerCase() || tool.toLowerCase() === snakeClean) {
            return { resolvedName: tool, wasHealed: true, originalName: clean };
        }
    }

    const aliasCandidates = CROSS_HARNESS_TOOL_ALIASES[clean] || CROSS_HARNESS_TOOL_ALIASES[snakeClean];
    if (aliasCandidates) {
        if (!hasFilter && aliasCandidates.length > 0) {
            return { resolvedName: aliasCandidates[0], wasHealed: true, originalName: clean };
        }
        for (const candidate of aliasCandidates) {
            if (checkExists(candidate)) {
                return { resolvedName: candidate, wasHealed: true, originalName: clean };
            }
        }
    }

    const singularForms: string[] = [];
    if (snakeClean.endsWith('ies')) singularForms.push(snakeClean.slice(0, -3) + 'y');
    if (snakeClean.endsWith('es')) singularForms.push(snakeClean.slice(0, -2));
    if (snakeClean.endsWith('s')) singularForms.push(snakeClean.slice(0, -1));
    else singularForms.push(snakeClean + 's');

    for (const form of singularForms) {
        if (checkExists(form)) return { resolvedName: form, wasHealed: true, originalName: clean };
    }

    const suggestions = suggestSimilarTools(clean, safeAvailable, 3, 4);
    if (suggestions.length > 0) {
        const top = suggestions[0];
        const dist = levenshteinDistance(snakeClean, top.toLowerCase());
        if (dist <= 2 && snakeClean.length >= 6) {
            return { resolvedName: top, wasHealed: true, originalName: clean, suggestions };
        }
    }

    return { resolvedName: clean, wasHealed: false, originalName: clean, suggestions };
}

// ============================================================================
// 2. Schema-Guided Pre-Validation Argument Coercer & Parameter Alias Mapper
// ============================================================================

const PARAM_ALIAS_GROUPS: Array<{ canonical: string; aliases: string[] }> = [
    { canonical: 'path', aliases: ['file_path', 'filePath', 'filepath', 'TargetFile', 'target_file', 'AbsolutePath', 'absolute_path', 'target_path', 'sketch', 'sketch_path', 'sketchPath', 'ino_path', 'inoPath', 'projectPath', 'sketchName'] },
    { canonical: 'directory_path', aliases: ['DirectoryPath', 'dir_path', 'dirPath', 'folder_path', 'folder'] },
    { canonical: 'content', aliases: ['CodeContent', 'code_content', 'file_content', 'fileContent', 'text_content'] },
    { canonical: 'old_str', aliases: ['old_string', 'oldString', 'TargetContent', 'targetContent', 'search'] },
    { canonical: 'new_str', aliases: ['new_string', 'newString', 'ReplacementContent', 'replacementContent', 'replace'] },
    { canonical: 'command', aliases: ['CommandLine', 'command_line', 'cmd', 'shell_command'] },
    { canonical: 'start_line', aliases: ['StartLine', 'startLine'] },
    { canonical: 'end_line', aliases: ['EndLine', 'endLine'] },
    { canonical: 'replace_all', aliases: ['AllowMultiple', 'allowMultiple', 'replaceAll'] }
];

export function normalizeAndCoerceToolArgs(
    toolName: string,
    rawArgs: Record<string, any>,
    schema?: ToolDefinition
): Record<string, any> {
    if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return {};

    const args: Record<string, any> = { ...rawArgs };
    const props: Record<string, any> = schema?.parameters?.properties || {};
    const requiredSet = new Set<string>(
        Array.isArray(schema?.parameters?.required) ? schema!.parameters.required : []
    );

    for (const [key, val] of Object.entries(args)) {
        if (val === undefined || (val === null && !requiredSet.has(key))) {
            delete args[key];
        }
    }

    if (requiredSet.has('title') && (typeof args.title !== 'string' || !args.title.trim())) {
        const fallbackTitle = args.toolAction || args.toolSummary || args.description || toolName.replace(/_/g, ' ');
        args.title = String(fallbackTitle).trim().slice(0, 80) || toolName;
    }

    for (const group of PARAM_ALIAS_GROUPS) {
        if (args[group.canonical] === undefined) {
            for (const alias of group.aliases) {
                if (args[alias] !== undefined && args[alias] !== null) {
                    args[group.canonical] = args[alias];
                    break;
                }
            }
        }
    }

    if ((toolName === 'list_dir' || toolName === 'explore_codebase') && !args.directory_path && args.path) {
        args.directory_path = args.path;
    }
    if ((toolName === 'read_file' || toolName === 'write_file' || toolName === 'edit_file' || toolName === 'patch_file') && !args.path && args.directory_path) {
        args.path = args.directory_path;
    }
    if (toolName.startsWith('mcad_')) {
        if (args.point_a === undefined && args.pointA !== undefined) args.point_a = args.pointA;
        if (args.point_b === undefined && args.pointB !== undefined) args.point_b = args.pointB;
        if (args.part1 === undefined && (args.partA !== undefined || args.part_a !== undefined)) args.part1 = args.partA ?? args.part_a;
        if (args.part2 === undefined && (args.partB !== undefined || args.part_b !== undefined)) args.part2 = args.partB ?? args.part_b;
        if (args.offset_mm === undefined && args.offset !== undefined) args.offset_mm = args.offset;
        if (args.model_path === undefined && (args.modelPath !== undefined || args.file !== undefined || args.model !== undefined)) {
            args.model_path = args.modelPath ?? args.file ?? args.model;
        }
        if (args.pcb_path === undefined && (args.pcbPath !== undefined || args.pcb !== undefined)) {
            args.pcb_path = args.pcbPath ?? args.pcb;
        }
        if (args.plan_path === undefined && args.planPath !== undefined) args.plan_path = args.planPath;
        if (args.project_dir === undefined && (args.projectDir !== undefined || args.projectPath !== undefined)) args.project_dir = args.projectDir ?? args.projectPath;
        if (args.component_id === undefined && (args.componentId !== undefined || args.part_id !== undefined)) args.component_id = args.componentId ?? args.part_id;
        if (args.checkpoint_id === undefined && args.checkpointId !== undefined) args.checkpoint_id = args.checkpointId;
        if (args.hide_parts === undefined && args.hideParts !== undefined) args.hide_parts = args.hideParts;
        if (args.focus_part === undefined && args.focusPart !== undefined) args.focus_part = args.focusPart;
        if (typeof args.hide_parts === 'string') {
            args.hide_parts = args.hide_parts.split(',').map((v: string) => v.trim()).filter(Boolean);
        }
        if (args.output_dir === undefined && args.outputDir !== undefined) args.output_dir = args.outputDir;
        if (args.wall_thickness_mm === undefined && (args.wallThicknessMm !== undefined || args.wall_mm !== undefined)) {
            args.wall_thickness_mm = args.wallThicknessMm ?? args.wall_mm;
        }
        if (args.min_wall_mm === undefined && args.minWallMm !== undefined) args.min_wall_mm = args.minWallMm;
        if (args.input_path === undefined && args.model_path !== undefined) args.input_path = args.model_path;
        if (typeof args.plane === 'string') args.plane = args.plane.trim().toUpperCase();
        if (typeof args.format === 'string') args.format = args.format.trim().toLowerCase().replace(/^\./, '');
        if (typeof args.plan === 'string' && args.plan.trim().startsWith('{')) {
            try {
                args.plan = JSON.parse(args.plan);
            } catch {
                // Leave string as-is so validator reports exact JSON issue
            }
        }
        if (typeof args.views === 'string') {
            args.views = args.views
                .split(',')
                .map((v: string) => v.trim())
                .filter(Boolean);
        }
    }
    if (toolName === 'edit_file' && Array.isArray(args.ReplacementChunks) && !args.edits) {
        args.edits = args.ReplacementChunks.map((c: any) => ({
            old_str: c.TargetContent ?? c.old_str ?? c.old_string ?? '',
            new_str: c.ReplacementContent ?? c.new_str ?? c.new_string ?? '',
            replace_all: Boolean(c.AllowMultiple ?? c.replace_all),
            start_line: c.StartLine ?? c.start_line,
            end_line: c.EndLine ?? c.end_line
        }));
    }

    if (toolName === 'ecad_nets' || toolName === 'ecad_connect_wire') {
        for (const key of ['pin', 'from_pin', 'to_pin']) {
            if (typeof args[key] === 'number' && Number.isSafeInteger(args[key])) {
                args[key] = String(args[key]);
            }
        }
    }

    for (const [key, propSchema] of Object.entries(props)) {
        const val = args[key];
        if (val === undefined || val === null) continue;
        const expectedType = propSchema?.type;
        if (expectedType === 'array') {
            if (typeof val === 'string') {
                const trimmed = val.trim();
                if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
                    try {
                        const parsed = JSON.parse(trimmed);
                        if (Array.isArray(parsed)) {
                            args[key] = parsed;
                            continue;
                        }
                    } catch {}
                }
                args[key] = trimmed.length > 0 ? [val] : [];
            } else if (!Array.isArray(val) && typeof val === 'object') {
                args[key] = [val];
            }
        } else if (expectedType === 'object' && typeof val === 'string') {
            const trimmed = val.trim();
            if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
                try {
                    const parsed = JSON.parse(trimmed);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args[key] = parsed;
                } catch {}
            }
        } else if ((expectedType === 'number' || expectedType === 'integer') && typeof val === 'string' && val.trim() !== '') {
            const num = Number(val.trim());
            if (!Number.isNaN(num)) args[key] = expectedType === 'integer' ? Math.trunc(num) : num;
        } else if (expectedType === 'boolean' && typeof val === 'string') {
            const lower = val.trim().toLowerCase();
            if (lower === 'true' || lower === '1') args[key] = true;
            else if (lower === 'false' || lower === '0') args[key] = false;
        }
    }

    for (const arrayField of ['edits', 'queries', 'urls', 'files', 'paths', 'plan', 'lines', 'breakpoints', 'pins', 'items']) {
        if (typeof args[arrayField] === 'string') {
            const trimmed = args[arrayField].trim();
            if (trimmed.startsWith('[')) {
                try {
                    const parsed = JSON.parse(trimmed);
                    if (Array.isArray(parsed)) args[arrayField] = parsed;
                } catch {}
            } else if (['queries', 'urls', 'files', 'paths', 'lines'].includes(arrayField)) {
                args[arrayField] = [args[arrayField]];
            }
        }
    }

    for (const boolField of ['enabled', 'active', 'silent', 'recursive', 'dry_run', 'force']) {
        if (typeof args[boolField] === 'string') {
            const lower = args[boolField].trim().toLowerCase();
            if (lower === 'true' || lower === '1') args[boolField] = true;
            else if (lower === 'false' || lower === '0') args[boolField] = false;
        }
    }

    if (toolName === 'ecad_create_schematic' && !args.file_path && (args.file || args.path)) {
        args.file_path = args.file || args.path;
    }
    if (['ecad_run_erc', 'ecad_get_schematic_ast', 'ecad_verify_subcircuit_vectors', 'ecad_lint_and_repair_schematic', 'ecad_research_supporting_components'].includes(toolName) && !args.sch_path && (args.file || args.path)) {
        args.sch_path = args.file || args.path;
    }
    if (toolName === 'ecad_run_drc' && !args.pcb_path && (args.file || args.path)) {
        args.pcb_path = args.file || args.path;
    }

    return args;
}

// ============================================================================
// 3. Text-Embedded Tool Call Extractor (DeepSeek DSML / Qwen XML / JSON Fence)
// ============================================================================

export function extractEmbeddedToolCalls(
    content: string | undefined | null,
    idGenerator: () => string
): { cleanedContent: string; extractedCalls: ModelToolCall[] } {
    if (!content || typeof content !== 'string') {
        return { cleanedContent: content || '', extractedCalls: [] };
    }

    const extractedCalls: ModelToolCall[] = [];
    let cleaned = content;

    const jsonBlockRegex = /(?:<tool_call>\s*([\s\S]*?)\s*<\/tool_call>|```(?:tool_call|function_call)\s*\n([\s\S]*?)```)/gi;
    cleaned = cleaned.replace(jsonBlockRegex, (fullMatch, xmlBody, fenceBody) => {
        const rawJson = (xmlBody || fenceBody || '').trim();
        if (!rawJson) return fullMatch;
        try {
            const parsed = JSON.parse(rawJson);
            const fnName = parsed?.name || parsed?.function?.name || parsed?.tool;
            const fnArgs = parsed?.arguments ?? parsed?.args ?? parsed?.parameters ?? parsed?.function?.arguments ?? {};
            if (fnName && typeof fnName === 'string') {
                extractedCalls.push({
                    id: idGenerator(),
                    type: 'function',
                    function: {
                        name: fnName.trim(),
                        arguments: typeof fnArgs === 'string' ? fnArgs : JSON.stringify(fnArgs)
                    }
                });
                return '';
            }
        } catch {}
        return fullMatch;
    });

    const parseDsmlInvokes = (blockBody: string): boolean => {
        const invokeRegex = /<\s*(?:[｜|]\s*DSML\s*[｜|]\s*)?invoke\s+name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/\s*(?:[｜|]\s*DSML\s*[｜|]\s*)?invoke\s*>/gi;
        let invokeMatch: RegExpExecArray | null;
        let foundAny = false;
        while ((invokeMatch = invokeRegex.exec(blockBody)) !== null) {
            const fnName = invokeMatch[1]?.trim();
            const paramBody = invokeMatch[2] || '';
            if (!fnName) continue;

            const argsObj: Record<string, any> = {};
            const paramRegex = /<\s*(?:[｜|]\s*DSML\s*[｜|]\s*)?parameter\s+name=["']([^"']+)["']([^>]*)>([\s\S]*?)<\/\s*(?:[｜|]\s*DSML\s*[｜|]\s*)?parameter\s*>/gi;
            let paramMatch: RegExpExecArray | null;
            while ((paramMatch = paramRegex.exec(paramBody)) !== null) {
                const pName = paramMatch[1]?.trim();
                const pAttrs = paramMatch[2] || '';
                const pValRaw = paramMatch[3]?.trim() ?? '';
                if (!pName) continue;
                const forceString = /string\s*=\s*["']true["']/i.test(pAttrs);
                let parsedVal: any = pValRaw;
                if (!forceString) {
                    try {
                        if ((pValRaw.startsWith('{') && pValRaw.endsWith('}')) ||
                            (pValRaw.startsWith('[') && pValRaw.endsWith(']')) ||
                            pValRaw === 'true' || pValRaw === 'false' ||
                            (!Number.isNaN(Number(pValRaw)) && pValRaw !== '')) {
                            parsedVal = JSON.parse(pValRaw);
                        }
                    } catch {
                        parsedVal = pValRaw;
                    }
                }
                // DeepSeek V4 occasionally emits duplicate command="powershell" followed by command="<actual cmd>"
                if (
                    pName === 'command' &&
                    typeof argsObj.command === 'string' &&
                    /^(powershell|pwsh|cmd|bash|sh)$/i.test(argsObj.command.trim()) &&
                    !argsObj.shell &&
                    typeof parsedVal === 'string' &&
                    parsedVal.length > 0
                ) {
                    argsObj.shell = argsObj.command.trim().toLowerCase();
                }
                argsObj[pName] = parsedVal;
            }
            extractedCalls.push({
                id: idGenerator(),
                type: 'function',
                function: { name: fnName, arguments: JSON.stringify(argsObj) }
            });
            foundAny = true;
        }
        return foundAny;
    };

    // Match <function_calls>, <｜DSML｜function_calls>, <｜DSML｜ calls>, <|DSML| calls>, etc.
    const dsmlBlockRegex = /<\s*(?:[｜|]\s*DSML\s*[｜|]\s*)?(?:function_calls|calls)\s*>([\s\S]*?)<\/\s*(?:[｜|]\s*DSML\s*[｜|]\s*)?(?:function_calls|calls)\s*>/gi;
    cleaned = cleaned.replace(dsmlBlockRegex, (fullMatch, blockBody) => {
        return parseDsmlInvokes(blockBody) ? '' : fullMatch;
    });

    // Also recover unwrapped or stop-token-truncated <｜DSML｜ invoke ...> blocks
    const bareDsmlInvokeRegex = /<\s*[｜|]\s*DSML\s*[｜|]\s*invoke\s+name=["'][^"']+["'][^>]*>[\s\S]*?<\/\s*[｜|]\s*DSML\s*[｜|]\s*invoke\s*>/gi;
    cleaned = cleaned.replace(bareDsmlInvokeRegex, (fullMatch) => {
        return parseDsmlInvokes(fullMatch) ? '' : fullMatch;
    });

    // Strip any dangling DSML wrapper tags left behind if a stop token truncated the closing tag
    if (extractedCalls.length > 0) {
        cleaned = cleaned.replace(/<\/?\s*[｜|]\s*DSML\s*[｜|]\s*(?:function_calls|calls)\s*>/gi, '');
    }

    return { cleanedContent: cleaned.trim(), extractedCalls };
}


export {
    parseCodexApplyPatch,
    LoopCycleDetector,
    type CodexPatchOperation,
} from './ToolHarnessParsers';
