/**
 * ToolIcons.tsx
 * Ultra-clean, modern brand & category icons for ARC Agent tool executions.
 * Provides parameter-aware semantic icons distinguishing read/write/compile/upload/search/task operations.
 */

import React from 'react';
import {
    Github,
    Database,
    Search,
    FileText,
    Terminal,
    ShoppingCart,
    Cpu,
    Sparkles,
    Globe,
    Layers,
    Hammer,
    Upload,
    Radio,
    Send,
    Cable,
    FolderTree,
    BookOpen,
    FilePlus,
    FileEdit,
    FileSearch,
    ListTodo,
    Activity,
    Brain,
    Microscope,
    Bot,
    FileSymlink,
    HardDrive,
    TerminalSquare,
    Compass,
    Workflow,
    Binary,
    Bug,
    AlertCircle,
    Image as ImageIcon,
    ShoppingBag,
    ListFilter,
    Code2
} from 'lucide-react';
import { AgentStep } from '../../types';

export interface ToolVisualMeta {
    icon: React.ReactNode;
    brandName: string;
    actionTitle: string;
    resultMeta: string;
    status: 'complete' | 'running' | 'failed';
    durationMs: number;
}

/**
 * Returns an accurate, semantic brand/action icon for a tool based on its name and execution parameters.
 */
export function getToolIcon(
    toolName: string,
    args?: Record<string, any>,
    className: string = 'w-3.5 h-3.5'
): React.ReactNode {
    const name = (toolName || '').toLowerCase().trim();
    const action = String(args?.action || args?.command || args?.subcommand || '').toLowerCase().trim();
    const targetPath = String(args?.path || args?.file_path || args?.filename || args?.file || '').toLowerCase();
    const isImageFile = /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(targetPath) || targetPath.includes('media_');

    // 0. Image Inspection / Attachment Open (Specialized Visual Icon)
    if (isImageFile || name.includes('image') || (args?.toolAction && String(args.toolAction).toLowerCase().includes('image'))) {
        return <ImageIcon className={`${className} text-emerald-400`} />;
    }

    // 1. Hardware Firmware: Compile vs Upload vs General Sketch
    if (name === 'manage_arduino_sketch' || name.includes('sketch') || name === 'arduino_cli') {
        if (action.includes('upload') || action.includes('flash') || name.includes('upload')) {
            return <Upload className={`${className} text-cyan-400`} />;
        }
        if (action.includes('compile') || action.includes('verify') || action.includes('build') || name.includes('compile')) {
            return <Hammer className={`${className} text-sky-400`} />;
        }
        if (action.includes('new') || action.includes('create')) {
            return <FilePlus className={`${className} text-blue-400`} />;
        }
        return <Cpu className={`${className} text-cyan-400`} />;
    }
    if (name.includes('compile')) return <Hammer className={`${className} text-sky-400`} />;
    if (name.includes('upload') || name.includes('flash')) return <Upload className={`${className} text-cyan-400`} />;

    // 2. Hardware Serial: Read vs Write vs Port Connection vs List
    if (name === 'manage_serial' || name.includes('serial')) {
        if (action === 'read' || action.includes('monitor') || action.includes('listen') || action.includes('recv')) {
            return <Radio className={`${className} text-emerald-400`} />;
        }
        if (action === 'write' || action.includes('send') || action.includes('transmit')) {
            return <Send className={`${className} text-blue-400`} />;
        }
        if (action === 'list' || action.includes('ports')) {
            return <ListFilter className={`${className} text-indigo-400`} />;
        }
        return <Cable className={`${className} text-teal-400`} />;
    }

    // 3. Hardware Boards & Libraries
    if (name === 'manage_arduino_board' || name.includes('board')) return <HardDrive className={`${className} text-indigo-400`} />;
    if (name === 'manage_arduino_library' || name.includes('library')) return <Layers className={`${className} text-sky-400`} />;

    // 4. Filesystem & Code Editing: Distinct icons for read, write, edit, list, load, search
    if (name === 'edit_file' || name.includes('replace_file') || name.includes('patch')) return <FileEdit className={`${className} text-emerald-400`} />;
    if (name === 'write_file' || name.includes('create_file') || name.includes('new_file')) return <FilePlus className={`${className} text-cyan-400`} />;
    if (name === 'read_file' || name === 'view_file' || name.includes('cat')) return <BookOpen className={`${className} text-sky-300`} />;
    if (name === 'list_dir' || name.includes('directory') || name.includes('tree') || name.includes('list_files')) return <FolderTree className={`${className} text-teal-300`} />;
    if (name === 'load_to_editor' || name.includes('load_editor') || name.includes('open_editor')) return <FileSymlink className={`${className} text-purple-400`} />;
    if (name === 'explore_codebase' || name === 'rag_search' || name.includes('grep') || name.includes('code_search')) return <FileSearch className={`${className} text-indigo-400`} />;

    // 5. Terminal & Scripting: Shell vs Output vs Input vs Multi-step Pipeline
    if (name === 'run_script' || name.includes('pipeline')) return <Binary className={`${className} text-emerald-400`} />;
    if (name === 'read_terminal_output' || name.includes('terminal_output')) return <Terminal className={`${className} text-emerald-400`} />;
    if (name === 'send_terminal_input' || name.includes('terminal_input')) return <Send className={`${className} text-cyan-300`} />;
    if (name.includes('terminal') || name.includes('command') || name.includes('bash') || name.includes('exec')) return <TerminalSquare className={`${className} text-violet-400`} />;

    // 6. Planning, Tasks & Schedules
    if (name === 'update_plan' || name.includes('plan')) return <ListTodo className={`${className} text-blue-400`} />;
    if (name === 'manage_task' || name.includes('task') || name === 'schedule' || name.includes('cron') || name.includes('automation')) {
        return action === 'kill' || action.includes('cancel') ? <AlertCircle className={`${className} text-rose-400`} /> : <Activity className={`${className} text-violet-400`} />;
    }

    // 7. Memory, Knowledge & Intelligence
    if (name === 'remember_fact' || name.includes('remember')) return <Brain className={`${className} text-pink-400`} />;
    if (name === 'memx_tool' || name.includes('memory') || name.includes('memx')) return <Sparkles className={`${className} text-pink-300`} />;
    if (name === 'datasheet_hunter' || name.includes('datasheet') || name.includes('pinout')) return <Microscope className={`${className} text-teal-300`} />;

    // 8. Meta Tool Discovery & Agent Delegation
    if (name === 'tool_search' || name.includes('tool_search') || name.includes('search_marketplace')) return <Compass className={`${className} text-indigo-300`} />;
    if (name === 'manage_subagents' || name === 'call_specialist_agent' || name.includes('agent') || name.includes('specialist') || name.includes('companion')) {
        return <Bot className={`${className} text-violet-400`} />;
    }

    // 9. Web & Network
    if (name.includes('web') || name.includes('fetch') || name.includes('url') || name.includes('http') || name.includes('scrape') || name.includes('curl')) {
        return <Globe className={`${className} text-sky-400`} />;
    }

    // 10. Storefront / Ecommerce / Shoppee: Distinct Bag vs Cart icons (No generic search!)
    if (name === 'search_products' || name.includes('product')) return <ShoppingBag className={`${className} text-orange-400`} />;
    if (name.includes('shoppee') || name.includes('cart') || name.includes('store') || name.includes('bom')) {
        return <ShoppingCart className={`${className} text-orange-400`} />;
    }

    // 11. Git / GitHub
    if (name.includes('github') || name.includes('issue') || name.includes('pull_request') || name.includes('git')) {
        return <Github className={`${className} text-icon-main`} />;
    }

    // 12. Database / SQL
    if (name.includes('db') || name.includes('database') || name.includes('sql') || name.includes('postgres') || name.includes('mongo')) {
        return <Database className={`${className} text-blue-400`} />;
    }

    // 13. Debugger
    if (name.includes('debug') || name.includes('gdb') || name.includes('break')) {
        return <Bug className={`${className} text-rose-400`} />;
    }

    // 14. Generic search
    if (name.includes('search') || name.includes('find') || name.includes('query')) {
        return <Search className={`${className} text-purple-400`} />;
    }

    return <Workflow className={`${className} text-icon-secondary`} />;
}

export interface ToolIconItem {
    id: string;
    icon: React.ReactNode;
}

/**
 * Returns the last unique tool icons (up to maxIcons, default 3) in chronological order,
 * with action-level granularity (e.g. compile vs upload, serial read vs write).
 */
export function getLastUniqueToolIcons(steps: AgentStep[], maxIcons: number = 3): ToolIconItem[] {
    const categoryMap = new Map<string, ToolIconItem>();

    for (const step of steps) {
        const name = (step.tool || step.title || 'tool').toLowerCase().trim();
        const args = step.details?.args || (step as any).args || {};
        const action = String(args?.action || args?.command || args?.subcommand || '').toLowerCase().trim();

        let cat = name;
        const targetPath = String(args?.path || args?.file_path || args?.filename || '').toLowerCase();
        const isImg = targetPath && (/\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(targetPath) || targetPath.includes('media_'));

        if (isImg) {
            cat = 'view_image';
        } else if (name === 'manage_arduino_sketch' || name.includes('sketch')) {
            cat = action.includes('upload') || action.includes('flash') ? 'sketch_upload' : 'sketch_compile';
        } else if (name === 'manage_serial' || name.includes('serial')) {
            cat = action.includes('write') || action.includes('send') ? 'serial_write' : action.includes('read') || action.includes('monitor') ? 'serial_read' : 'serial_port';
        } else if (name === 'manage_task') {
            cat = action.includes('kill') ? 'task_kill' : 'task_manage';
        }

        categoryMap.delete(cat);
        categoryMap.set(cat, { id: cat, icon: getToolIcon(name, args, 'w-3 h-3') });
    }

    const items = Array.from(categoryMap.values());
    if (items.length === 0) {
        return [{ id: 'general', icon: <Workflow className="w-3 h-3 text-icon-secondary" /> }];
    }

    return items.slice(-maxIcons);
}

/**
 * Returns unique tool icons for a cluster of steps.
 */
export function getUniqueToolIcons(steps: AgentStep[], maxIcons: number = 3): React.ReactNode[] {
    return getLastUniqueToolIcons(steps, maxIcons).map(item => item.icon);
}

/**
 * Formats duration in milliseconds into a concise string, e.g. "760ms", "1.2s", "3.0s".
 */
export function formatLatency(ms: number): string {
    if (!ms || ms <= 0) return '';
    if (ms >= 1000) {
        return `${(ms / 1000).toFixed(1)}s`;
    }
    return `${Math.round(ms)}ms`;
}

/**
 * Extracts a high-level natural action phrase and metadata for a tool step.
 */
export function getStepDisplayInfo(step: AgentStep, index: number, allSteps: AgentStep[]): ToolVisualMeta {
    const tool = (step.tool || step.title || '').trim();
    const args = step.details?.args || (step as any).args || {};
    const result = step.details?.result;

    const isFailed = step.status === 'failed' || !!step.details?.error;
    const isRunning = step.status === 'running' && !result && !isFailed;
    const status: 'complete' | 'running' | 'failed' = isFailed ? 'failed' : isRunning ? 'running' : 'complete';

    let durationMs = 0;
    if (typeof step.details?.durationMs === 'number' && step.details.durationMs > 0) {
        durationMs = step.details.durationMs;
    } else if (typeof (step as any).durationMs === 'number' && (step as any).durationMs > 0) {
        durationMs = (step as any).durationMs;
    } else if (typeof args.durationMs === 'number' && args.durationMs > 0) {
        durationMs = args.durationMs;
    } else if (step.status === 'complete') {
        durationMs = 2;
    }

    const latencyStr = durationMs > 0 ? formatLatency(durationMs) : '';

    // If explicit title was given by agent (e.g. "Find MCP execution schema")
    const explicitTitle = args.title || args.toolAction || args.toolSummary || (step.title && step.title !== step.tool ? step.title : undefined);
    if (explicitTitle && typeof explicitTitle === 'string' && explicitTitle.trim().length > 0) {
        const fullPath = args.path || args.file_path || args.filename || '';
        const fname = fullPath ? String(fullPath).split(/[\\/]/).pop() : '';
        const titleText = explicitTitle.trim();
        return {
            icon: getToolIcon(tool, args),
            brandName: tool,
            actionTitle: fname && !titleText.includes(fname) ? `${titleText} · ${fname}` : titleText,
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }

    const toolLower = tool.toLowerCase();
    const action = String(args.action || args.command || args.subcommand || '').toLowerCase().trim();

    // 1. edit_file
    if (toolLower === 'edit_file' || toolLower.includes('replace_file')) {
        const fullPath = args.path || args.file_path || args.filename || args.TargetFile || '';
        const fname = fullPath ? String(fullPath).split(/[\\/]/).pop() : 'file';
        let added = 0;
        let removed = 0;
        if (args.edits && Array.isArray(args.edits)) {
            args.edits.forEach((e: any) => {
                added += String(e.new_str || '').split('\n').length;
                removed += String(e.old_str || '').split('\n').length;
            });
        } else if (args.new_string || args.old_string) {
            added = String(args.new_string || '').split('\n').length;
            removed = String(args.old_string || '').split('\n').length;
        } else if (args.old_str || args.new_str) {
            added = String(args.new_str || '').split('\n').length;
            removed = String(args.old_str || '').split('\n').length;
        }
        const diffStr = added > 0 || removed > 0 ? `+${added} -${removed}` : '';
        return {
            icon: getToolIcon('edit_file', args),
            brandName: 'edit_file',
            actionTitle: isRunning ? `Editing ${fname}` : `Edited ${fname}`,
            resultMeta: [diffStr, latencyStr].filter(Boolean).join(' · '),
            status,
            durationMs
        };
    }

    // 2. read_file
    if (toolLower === 'read_file' || toolLower === 'view_file') {
        const fullPath = args.path || args.file_path || args.filename || '';
        const fname = fullPath ? String(fullPath).split(/[\\/]/).pop() : 'file';
        const isImg = fname && (/\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(fname) || fname.includes('media_'));
        const lineInfo = args.start_line && args.end_line ? `lines ${args.start_line}-${args.end_line}` : '';
        return {
            icon: getToolIcon('read_file', args),
            brandName: 'read_file',
            actionTitle: isRunning
                ? (isImg ? `Viewing image · ${fname}` : `Reading ${fname}`)
                : (isImg ? `Viewed image · ${fname}` : `Read ${fname}`),
            resultMeta: [lineInfo, latencyStr].filter(Boolean).join(' · '),
            status,
            durationMs
        };
    }

    // 3. write_file
    if (toolLower === 'write_file') {
        const fullPath = args.path || args.file_path || args.filename || '';
        const fname = fullPath ? String(fullPath).split(/[\\/]/).pop() : 'file';
        const lines = args.content ? String(args.content).split('\n').length : 0;
        return {
            icon: getToolIcon('write_file', args),
            brandName: 'write_file',
            actionTitle: isRunning
                ? (lines > 0 ? `Writing ${fname} (${lines} lines)` : `Writing ${fname}...`)
                : `Created ${fname}`,
            resultMeta: [lines > 0 ? `${lines} lines` : '', latencyStr].filter(Boolean).join(' · '),
            status,
            durationMs
        };
    }

    // 4. list_dir & load_to_editor
    if (toolLower === 'list_dir' || toolLower.includes('list_directory')) {
        const dir = args.path ? String(args.path).split(/[\\/]/).pop() || args.path : 'directory';
        return {
            icon: getToolIcon('list_dir', args),
            brandName: 'list_dir',
            actionTitle: isRunning ? `Scanning ${dir}...` : `Listed ${dir}`,
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }
    if (toolLower === 'load_to_editor') {
        const fname = args.file_path ? String(args.file_path).split(/[\\/]/).pop() : 'file';
        return {
            icon: getToolIcon('load_to_editor', args),
            brandName: 'load_to_editor',
            actionTitle: `Loaded ${fname} into editor`,
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }

    // 5. search / explore_codebase / tool_search
    if (toolLower === 'explore_codebase' || toolLower === 'rag_search') {
        const query = args.query || args.pattern || args.keyword || '';
        let resultCount = '';
        if (result) {
            try {
                const parsed = typeof result === 'string' ? JSON.parse(result) : result;
                const count = parsed?.matches?.length ?? parsed?.results?.length ?? (Array.isArray(parsed) ? parsed.length : undefined);
                if (typeof count === 'number') resultCount = `${count} ${count === 1 ? 'match' : 'matches'}`;
            } catch {}
        }
        return {
            icon: getToolIcon('explore_codebase', args),
            brandName: 'search',
            actionTitle: `Searched ${query ? `"${String(query).slice(0, 30)}"` : 'codebase'}`,
            resultMeta: [resultCount, latencyStr].filter(Boolean).join(' · '),
            status,
            durationMs
        };
    }
    if (toolLower === 'tool_search') {
        const q = args.query || (args.queries ? args.queries.join(', ') : '');
        return {
            icon: getToolIcon('tool_search', args),
            brandName: 'tool_search',
            actionTitle: q ? `Discovered tools for "${q}"` : 'Discovered tools',
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }

    // 6. terminal & scripts
    if (toolLower === 'run_terminal_command') {
        const cmd = args.command ? String(args.command).slice(0, 36) : 'command';
        const exitStr = result && typeof result === 'object' && typeof result.exit_code === 'number' ? `exit ${result.exit_code}` : '';
        return {
            icon: getToolIcon('run_terminal_command', args),
            brandName: 'terminal',
            actionTitle: `Executed ${cmd}`,
            resultMeta: [exitStr, latencyStr].filter(Boolean).join(' · '),
            status,
            durationMs
        };
    }
    if (toolLower === 'read_terminal_output') {
        return {
            icon: getToolIcon('read_terminal_output', args),
            brandName: 'terminal',
            actionTitle: 'Read terminal output',
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }
    if (toolLower === 'send_terminal_input') {
        return {
            icon: getToolIcon('send_terminal_input', args),
            brandName: 'terminal',
            actionTitle: `Sent input: "${String(args.input || '').slice(0, 20)}"`,
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }
    if (toolLower === 'run_script') {
        return {
            icon: getToolIcon('run_script', args),
            brandName: 'run_script',
            actionTitle: 'Executed pipeline script',
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }

    // 7. plan & tasks
    if (toolLower === 'update_plan') {
        return {
            icon: getToolIcon('update_plan', args),
            brandName: 'update_plan',
            actionTitle: 'Updated execution plan',
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }
    if (toolLower === 'manage_task') {
        return {
            icon: getToolIcon('manage_task', args),
            brandName: 'manage_task',
            actionTitle: `Task: ${action || 'manage'} ${args.taskId || ''}`.trim(),
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }

    // 8. memory & datasheets
    if (toolLower === 'remember_fact') {
        const fact = String(args.fact || args.content || '');
        return {
            icon: getToolIcon('remember_fact', args),
            brandName: 'remember_fact',
            actionTitle: fact ? `Saved memory: "${fact.slice(0, 26)}..."` : 'Saved memory fact',
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }
    if (toolLower === 'memx_tool') {
        return {
            icon: getToolIcon('memx_tool', args),
            brandName: 'memx_tool',
            actionTitle: `Memory: ${action || 'query'}`,
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }
    if (toolLower === 'datasheet_hunter' || toolLower === 'search_datasheet') {
        const part = args.part || args.part_number || args.query || '';
        return {
            icon: getToolIcon('datasheet_hunter', args),
            brandName: 'datasheet_hunter',
            actionTitle: isRunning
                ? (part ? `Searching datasheet for ${part}...` : 'Searching datasheet...')
                : (part ? `Datasheet: ${part}` : 'Searched datasheet'),
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }

    // 9. hardware serial & sketch
    if (toolLower === 'manage_serial') {
        if (action === 'read' || action.includes('monitor')) {
            return {
                icon: getToolIcon('manage_serial', args),
                brandName: 'manage_serial',
                actionTitle: isRunning
                    ? `Reading serial${args.port ? ` · ${args.port}` : ''}...`
                    : `Read serial${args.port ? ` · ${args.port}` : ''}`,
                resultMeta: latencyStr,
                status,
                durationMs
            };
        }
        if (action === 'write' || action.includes('send')) {
            return {
                icon: getToolIcon('manage_serial', args),
                brandName: 'manage_serial',
                actionTitle: isRunning
                    ? `Sending serial${args.data ? `: "${String(args.data).slice(0, 18)}"` : ''}...`
                    : `Sent serial${args.data ? `: "${String(args.data).slice(0, 18)}"` : ''}`,
                resultMeta: latencyStr,
                status,
                durationMs
            };
        }
        return {
            icon: getToolIcon('manage_serial', args),
            brandName: 'manage_serial',
            actionTitle: `Serial ports: ${action || 'list'}`,
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }

    if (toolLower === 'manage_arduino_sketch' || toolLower.includes('compile_sketch') || toolLower.includes('upload_sketch')) {
        const isUpload = action.includes('upload') || action.includes('flash') || toolLower.includes('upload');
        return {
            icon: getToolIcon('manage_arduino_sketch', args),
            brandName: 'arduino',
            actionTitle: isRunning
                ? (isUpload ? 'Uploading to board...' : 'Compiling firmware...')
                : (isUpload ? 'Uploaded to board' : 'Compiled firmware'),
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }
    if (toolLower === 'manage_arduino_board') {
        return {
            icon: getToolIcon('manage_arduino_board', args),
            brandName: 'arduino',
            actionTitle: isRunning ? `Inspecting board ${action || ''}...` : `Board Manager: ${action || 'list'}`,
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }
    if (toolLower === 'manage_arduino_library') {
        return {
            icon: getToolIcon('manage_arduino_library', args),
            brandName: 'arduino',
            actionTitle: isRunning ? `Searching library ${args.name || ''}...` : `Library Manager: ${action || 'list'}${args.name ? ` · ${args.name}` : ''}`,
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }

    // 10. subagents & web
    if (toolLower === 'manage_subagents' || toolLower === 'call_specialist_agent') {
        const specName = args.specialist || args.agent || 'specialist';
        return {
            icon: getToolIcon('manage_subagents', args),
            brandName: 'agent',
            actionTitle: toolLower === 'call_specialist_agent'
                ? (isRunning ? `Delegating to ${specName} sub-agent...` : `Delegated to ${specName}`)
                : `Subagents: ${action || 'manage'}`,
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }
    if (toolLower === 'manage_web' || toolLower.includes('fetch') || toolLower.includes('scrape')) {
        const domain = args.url ? String(args.url).replace(/^https?:\/\//, '').split('/')[0] : '';
        return {
            icon: getToolIcon('manage_web', args),
            brandName: 'web',
            actionTitle: domain ? `Fetched ${domain}` : 'Web request',
            resultMeta: latencyStr,
            status,
            durationMs
        };
    }

    // Fallback
    return {
        icon: getToolIcon(tool, args),
        brandName: tool,
        actionTitle: tool || 'Tool execution',
        resultMeta: latencyStr,
        status,
        durationMs
    };
}
