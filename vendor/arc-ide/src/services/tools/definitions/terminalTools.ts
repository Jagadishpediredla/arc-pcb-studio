/**
 * Terminal Tools — Industrial Standard (3 Tools)
 *
 * These three tools form a complete terminal execution system,
 * matching how professional AI agents (Cursor, Windsurf, Antigravity) work:
 *
 *  run_terminal_command   — execute a command, get clean output back
 *  read_terminal_output   — poll a background job's output by job_id
 *  send_terminal_input    — send stdin to a running job, or kill it
 *
 * Foreground execution: Rust std::process::Command (no PTY, no ANSI noise)
 * Background execution: PTY with correct shell detection + exit marker
 */

import { ToolName } from '../toolNames';
import { ICopilotTool, ToolRegistry, ToolResult } from '../toolRegistry';
import { JSONSchema } from '../toolRegistry';
import { terminalService } from '../../terminalService';
import { v4 as uuidv4 } from 'uuid';

// ─── Input Types ──────────────────────────────────────────────────────────────

type RunTerminalInput = {
    title?: string;
    command: string;
    run_in_background?: boolean;
    is_background?: boolean;
    wait_ms_before_async?: number;
    cwd?: string;
    timeout_ms?: number;
    shell?: string;
    output_mode?: 'full' | 'tail' | 'summary' | 'exit_code_only';
    description?: string;
};

type ReadTerminalInput = {
    title?: string;
    job_id: string;
    output_lines?: number;   // number of trailing lines to return (-1 = all)
    wait_seconds?: number;   // wait up to N seconds for the job to finish first
};

type SendTerminalInput = {
    title?: string;
    job_id: string;
    input?: string;          // text to write to stdin
    terminate?: boolean;     // set true to kill the job
    wait_ms?: number;        // wait N ms after sending before reading back output
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function normalizeTimeout(ms?: number, defaultMs = 30_000): number {
    return typeof ms === 'number' && ms > 0 ? ms : defaultMs;
}

/** Poll until a job is no longer 'running', or until deadline. */
async function waitForJob(jobId: string, timeoutMs: number) {
    const deadline = Date.now() + Math.max(timeoutMs, 0);
    while (Date.now() <= deadline) {
        const job = terminalService.getJob(jobId);
        if (!job) return null;
        if (job.status !== 'running') return job;
        await new Promise<void>(r => setTimeout(r, 120));
    }
    return terminalService.getJob(jobId) ?? null;
}

function cleanClixml(output: string): string {
    if (!output) return output;
    const match = /#<\s*CLIXML/i.exec(output);
    if (match) {
        return output.substring(0, match.index).trim();
    }
    return output.trim();
}

/** Format a background job for the agent to read. */
function renderJob(job: ReturnType<typeof terminalService.getJob>, outputLines = 50): string {
    if (!job) return 'Error: Terminal job not found.';

    const output = cleanClixml(String(job.output || ''));
    const lines = output.length > 0 ? output.split(/\r?\n/) : [];
    const visible = outputLines === -1
        ? lines
        : lines.slice(Math.max(lines.length - Math.max(outputLines, 1), 0));

    const body = visible.join('\n').trim() || '(No output yet)';
    const exit = typeof job.exitCode === 'number' ? ` | Exit: ${job.exitCode}` : '';
    const status = String(job.status ?? 'unknown').toUpperCase();

    return [
        `Job: ${job.id}`,
        `Status: ${status}${exit}`,
        `Command: ${job.command}`,
        `---`,
        body,
    ].join('\n');
}

// ─── Tool 1: run_terminal_command ─────────────────────────────────────────────

export class RunTerminalCommandTool implements ICopilotTool<RunTerminalInput, ToolResult> {
    readonly toolName = ToolName.RunTerminalCommand;
    readonly description = 'Execute a shell command synchronously or as a background job (returns job_id).';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            command: { type: 'string', description: 'Shell command to execute.' },
            cwd: { type: 'string', description: 'Working directory (default workspace root).' },
            run_in_background: { type: 'boolean', description: 'Start in background and return job_id immediately.' },
            timeout_ms: { type: 'number', description: 'Foreground timeout ms (default 30000).' },
            shell: { type: 'string', enum: ['powershell', 'pwsh', 'cmd', 'sh', 'bash'], description: 'Shell override.' },
            output_mode: { type: 'string', enum: ['full', 'tail', 'summary', 'exit_code_only'], description: 'Output format (default full).' }
        },
        required: ['title', 'command']
    };

    async invoke(params: RunTerminalInput): Promise<ToolResult> {
        try {
            const { executeTool } = await import('../../tool_executor');
            const res = await executeTool('run_terminal_command', params);
            const isErr = typeof res === 'string' && res.startsWith('Error');
            return { content: res, isError: isErr };
        } catch (e: any) {
            return { content: `Error: ${e.message}`, isError: true };
        }
    }
}

// ─── Tool 2: read_terminal_output ─────────────────────────────────────────────

export class ReadTerminalOutputTool implements ICopilotTool<ReadTerminalInput, ToolResult> {
    readonly toolName = ToolName.ReadTerminalOutput;
    readonly description = 'Read status and trailing output of a background terminal job.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            job_id: { type: 'string', description: 'Background job ID.' },
            output_lines: { type: 'number', description: 'Trailing lines to return (default 50, -1 for all).' },
            wait_seconds: { type: 'number', description: 'Wait up to N seconds for completion before returning.' }
        },
        required: ['title', 'job_id']
    };

    async invoke(params: ReadTerminalInput): Promise<ToolResult> {
        try {
            const { executeTool } = await import('../../tool_executor');
            const res = await executeTool('read_terminal_output', params);
            const isErr = typeof res === 'string' && res.startsWith('Error');
            return { content: res, isError: isErr };
        } catch (e: any) {
            return { content: `Error: ${e.message}`, isError: true };
        }
    }
}

// ─── Tool 3: send_terminal_input ──────────────────────────────────────────────

export class SendTerminalInputTool implements ICopilotTool<SendTerminalInput, ToolResult> {
    readonly toolName = ToolName.SendTerminalInput;
    readonly description = 'Send stdin text to a running background job, or terminate it.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            job_id: { type: 'string', description: 'Running background job ID.' },
            input: { type: 'string', description: 'Stdin text (include \\n to submit).' },
            terminate: { type: 'boolean', description: 'Set true to kill the job.' },
            wait_ms: { type: 'number', description: 'Wait ms after sending input before reading output (default 200).' }
        },
        required: ['title', 'job_id']
    };

    async invoke(params: SendTerminalInput): Promise<ToolResult> {
        try {
            const { executeTool } = await import('../../tool_executor');
            const res = await executeTool('send_terminal_input', params);
            const isErr = typeof res === 'string' && res.startsWith('Error');
            return { content: res, isError: isErr };
        } catch (e: any) {
            return { content: `Error: ${e.message}`, isError: true };
        }
    }
}

// ─── Register all tools ───────────────────────────────────────────────────────

ToolRegistry.registerTool(new RunTerminalCommandTool());
ToolRegistry.registerTool(new ReadTerminalOutputTool());
ToolRegistry.registerTool(new SendTerminalInputTool());

// Legacy aliases — kept for backward compatibility, same implementations
export class RunParallelCommandsTool implements ICopilotTool<{ commands: string[]; cwd?: string }, ToolResult> {
    readonly toolName = ToolName.RunParallelCommands;
    readonly description = 'Start multiple background terminal jobs in parallel. Returns job IDs.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            commands: { type: 'array', items: { type: 'string', description: 'Shell command to run' }, description: 'Commands to run in parallel' },
            cwd: { type: 'string', description: 'Working directory' },
        },
        required: ['commands'],
    };
    async invoke(params: { commands: string[]; cwd?: string }) {
        const results = await Promise.all(
            params.commands.map(async (cmd) => {
                const terminalId = `job-${uuidv4().split('-')[0]}`;
                const jobId = await terminalService.startJob(cmd, terminalId, params.cwd);
                return `${jobId} | ${cmd}`;
            })
        );
        return { content: results.join('\n') };
    }
}

export class CheckTerminalJobTool implements ICopilotTool<{ jobId: string }, ToolResult> {
    readonly toolName = ToolName.CheckTerminalJob;
    readonly description = 'Legacy alias: read a single terminal job by jobId.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: { jobId: { type: 'string', description: 'Terminal job ID' } },
        required: ['jobId'],
    };
    async invoke(params: { jobId: string }) {
        const job = terminalService.getJob(params.jobId);
        if (!job) return { content: `Error: Job '${params.jobId}' not found.`, isError: true };
        return { content: renderJob(job, 50) };
    }
}

export class CommandStatusTool implements ICopilotTool<{ jobIds: string[] }, ToolResult> {
    readonly toolName = ToolName.CommandStatus;
    readonly description = 'Legacy: batch-read terminal job statuses.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: { jobIds: { type: 'array', items: { type: 'string', description: 'Job ID' }, description: 'List of job IDs to check' } },
        required: ['jobIds'],
    };
    async invoke(params: { jobIds: string[] }) {
        return {
            content: params.jobIds.map((id) => {
                const job = terminalService.getJob(id);
                return job ? `[${id}] ${job.status.toUpperCase()}` : `[${id}] NOT_FOUND`;
            }).join('\n'),
        };
    }
}

ToolRegistry.registerTool(new RunParallelCommandsTool());
ToolRegistry.registerTool(new CheckTerminalJobTool());
ToolRegistry.registerTool(new CommandStatusTool());
