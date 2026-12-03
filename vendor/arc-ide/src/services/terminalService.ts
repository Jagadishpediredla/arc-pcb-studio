/**
 * TerminalService — Industrial Standard
 *
 * Two-path architecture (matching how production AI agents like Antigravity work):
 *
 *  Path A — FOREGROUND ("give me the output now"):
 *    invoke('run_shell_command') → Rust std::process::Command → direct stdout/stderr pipe
 *    → Zero ANSI, zero PTY noise, clean text. Works on Windows, macOS, Linux.
 *    This is identical to how Go's exec.Command("cmd", "/C", cmd) works.
 *
 *  Path B — BACKGROUND (long-running / interactive jobs):
 *    create_pty → stream PTY output → receive the native process exit status
 *    → Returns job_id immediately. Use read_terminal_output to poll.
 *    Shell is detected from navigator.platform (reliable in Tauri, unlike userAgent).
 */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { transientMemory } from './agent/TransientMemory';
import { backgroundTaskManager } from './backgroundTaskManager';
import { v4 as uuidv4 } from 'uuid';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface TerminalSession {
    id: string;
    buffer: string;
    callbacks: Array<(data: string) => void>;
    isBackground: boolean;
    spawned?: boolean;
}

export interface Job {
    id: string;
    command: string;
    terminalId: string;
    status: 'running' | 'completed' | 'failed' | 'timeout';
    output: string;
    stderr?: string;
    exitCode?: number;
    startTime: number;
    endTime?: number;
}

export interface ForegroundResult {
    output: string;    // stdout + stderr combined (clean, no ANSI)
    stdout: string;
    stderr: string;
    exitCode: number;
    success: boolean;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function stripAnsiAndNoise(input: string): string {
    return String(input || '')
        .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
        .replace(/\x1B\][^\x07]*(?:\x07|\x1B\\)/g, '')
        .replace(/\r/g, '')
        .replace(/^PS [^>\n]+>\s?/gm, '')
        .replace(/^Microsoft PowerShell.*$/gm, '')
        .replace(/^Copyright \(C\).*$/gm, '')
        .replace(/^Type 'help'.*$/gm, '')
        .trimStart();
}

/**
 * Detect the native shell for PTY background jobs.
 * Uses navigator.platform which IS reliable in Tauri (unlike navigator.userAgent).
 * Windows → cmd.exe, everything else → bash/sh.
 */
function detectNativeShell(shellOverride?: string): string {
    if (shellOverride) return shellOverride;
    const isWin = (typeof navigator !== 'undefined' && Boolean(navigator.platform?.startsWith('Win'))) ||
                  (typeof process !== 'undefined' && process.platform === 'win32');
    return isWin ? 'cmd.exe' : 'bash';
}

// ─── TerminalService ──────────────────────────────────────────────────────────

class TerminalService {
    private sessions: Map<string, TerminalSession> = ((globalThis as any).__arcTerminalSessions__ = (globalThis as any).__arcTerminalSessions__ || new Map());
    private jobs: Map<string, Job> = ((globalThis as any).__arcTerminalJobs__ = (globalThis as any).__arcTerminalJobs__ || new Map());
    private nodeProcesses: Map<string, any> = ((globalThis as any).__arcTerminalNodeProcs__ = (globalThis as any).__arcTerminalNodeProcs__ || new Map());
    private activeTerminalId: string | null = null;
    private listenersInitialized = false;
    private listenersReady: Promise<void> | null = null;
    private unlistenPtyOutput: (() => void) | null = null;
    private unlistenPtyExit: (() => void) | null = null;
    private readonly maxSessionBufferChars = 100_000;
    private readonly completedJobRetentionMs = 5 * 60 * 1_000;
    private readonly backgroundJobTimeoutMs = 10 * 60 * 1_000;
    private pruneTimer: ReturnType<typeof setTimeout> | null = null;

    constructor() {
        this.listenersReady = this.initListeners();
    }

    public disposeListeners() {
        if (this.unlistenPtyOutput) {
            try { this.unlistenPtyOutput(); } catch {}
            this.unlistenPtyOutput = null;
        }
        if (this.unlistenPtyExit) {
            try { this.unlistenPtyExit(); } catch {}
            this.unlistenPtyExit = null;
        }
        if (this.pruneTimer) {
            clearTimeout(this.pruneTimer);
            this.pruneTimer = null;
        }
        this.listenersInitialized = false;
    }

    private async initListeners() {
        if (this.listenersInitialized) return;
        const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
        if (!hasTauri) return;
        this.listenersInitialized = true;

        try {
            this.unlistenPtyOutput = await listen<{ id: string; data: string }>('pty-output', (event) => {
                const { id, data } = event.payload;
                const session = this.sessions.get(id);
                if (session) {
                    // Interactive sessions (user terminal) need RAW data (ANSI prompts, etc.)
                    // Background jobs (Path B / AI tools) need stripped output
                    const out = session.isBackground ? stripAnsiAndNoise(data) : data;
                    
                    session.buffer += out;
                    if (session.buffer.length > this.maxSessionBufferChars) {
                        session.buffer = session.buffer.slice(-this.maxSessionBufferChars);
                    }
                    session.callbacks.forEach(cb => cb(out));
                }
            });

            this.unlistenPtyExit = await listen<{ id: string; exit_code: number } | string>('pty-exit', (event) => {
                const payload = event.payload;
                const id = typeof payload === 'string' ? payload : payload.id;
                const exitCode = typeof payload === 'string' ? undefined : payload.exit_code;
                const job = this.findRunningJobByTerminalId(id);
                if (job) {
                    const session = this.sessions.get(id);
                    const finalOutput = (session && session.buffer.length > (job.output?.length || 0)) ? session.buffer : job.output;
                    void this.finalizeJob(job, exitCode === undefined || exitCode === 0 ? 'completed' : 'failed', finalOutput, exitCode);
                }
            });
        } catch (err) {
            this.disposeListeners();
            throw err;
        }
    }

    // =========================================================================
    // PATH A: FOREGROUND EXECUTION (Industrial Standard)
    // Direct pipe via Rust — no PTY, no ANSI, clean output always.
    // =========================================================================

    /**
     * Run a command and wait for its output.
     * Uses native Tauri invoke → Rust std::process::Command (or non-blocking Node child_process.spawn).
     */
    async runCommand(
        command: string,
        cwd?: string,
        timeoutMs: number = 30_000,
        shell?: string
    ): Promise<ForegroundResult> {
        const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
        if (!hasTauri) {
            let cp: any;
            if (typeof process !== 'undefined') {
                if (typeof (process as any).getBuiltinModule === 'function') {
                    cp = (process as any).getBuiltinModule('child_process');
                }
                if (!cp && (process as any).mainModule?.require) {
                    cp = (process as any).mainModule.require('child_process');
                }
            }
            if (cp) {
                return await new Promise<ForegroundResult>((resolve) => {
                    const isWin = process.platform === 'win32';
                    const sh = shell || (isWin ? 'cmd.exe' : '/bin/sh');
                    const isPwsh = isWin && (sh === 'powershell' || sh === 'pwsh' || sh.includes('powershell'));
                    let shArgs: string[];
                    if (isWin) {
                        if (isPwsh) {
                            let pwshCmd = command;
                            if (/^(powershell|pwsh)(\.exe)?\s+(-command\s+)?/i.test(pwshCmd)) {
                                pwshCmd = pwshCmd.replace(/^(powershell|pwsh)(\.exe)?\s+(-command\s+)?/i, '').trim();
                            }
                            shArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', pwshCmd];
                        } else {
                            shArgs = ['/d', '/s', '/c', command];
                        }
                    } else {
                        shArgs = ['-c', command];
                    }
                    let stdout = '';
                    let stderr = '';
                    let settled = false;

                    const proc = cp.spawn(sh, shArgs, {
                        cwd: cwd || process.cwd(),
                        stdio: ['ignore', 'pipe', 'pipe']
                    });

                    const timer = timeoutMs > 0 ? setTimeout(() => {
                        if (settled) return;
                        settled = true;
                        try { proc.kill('SIGKILL'); } catch {}
                        const combined = [stdout.trim(), stderr.trim(), `[Command timed out after ${timeoutMs}ms]`].filter(Boolean).join('\n');
                        resolve({
                            output: combined,
                            stdout,
                            stderr: stderr || `Command timed out after ${timeoutMs}ms`,
                            exitCode: 124,
                            success: false,
                        });
                    }, timeoutMs) : null;

                    proc.stdout?.on('data', (chunk: any) => {
                        stdout += chunk.toString('utf8');
                        if (stdout.length > 5 * 1024 * 1024) {
                            stdout = stdout.slice(-5 * 1024 * 1024);
                        }
                    });
                    proc.stderr?.on('data', (chunk: any) => {
                        stderr += chunk.toString('utf8');
                        if (stderr.length > 2 * 1024 * 1024) {
                            stderr = stderr.slice(-2 * 1024 * 1024);
                        }
                    });
                    proc.on('error', (err: any) => {
                        if (settled) return;
                        settled = true;
                        if (timer) clearTimeout(timer);
                        const errStr = err?.message || String(err);
                        resolve({
                            output: [stdout.trim(), errStr].filter(Boolean).join('\n'),
                            stdout,
                            stderr: errStr,
                            exitCode: 1,
                            success: false,
                        });
                    });
                    proc.on('close', (code: number | null) => {
                        if (settled) return;
                        settled = true;
                        if (timer) clearTimeout(timer);
                        const exitCode = typeof code === 'number' ? code : 0;
                        const cleanOut = stdout.trim();
                        const cleanErr = stripAnsiAndNoise(stderr).trim();
                        const combined = [cleanOut, cleanErr].filter(Boolean).join('\n').trim();
                        resolve({
                            output: combined,
                            stdout: cleanOut,
                            stderr: cleanErr,
                            exitCode,
                            success: exitCode === 0,
                        });
                    });
                });
            }
        }

        const raw = await invoke<{ stdout: string; stderr: string; exit_code: number; success: boolean }>(
            'run_shell_command',
            {
                command,
                cwd: cwd || null,
                timeout_ms: timeoutMs,
                timeoutMs: timeoutMs,
                shell: shell || null,
            }
        );

        const cleanStderr = stripAnsiAndNoise(raw.stderr).replace(/#<\s*CLIXML[\s\S]*?(<\/Objs>|$)/gi, '').trim();
        const cleanStdout = raw.stdout ? raw.stdout.trim() : '';
        const combined = [cleanStdout, cleanStderr].filter(Boolean).join('\n').trim();

        return {
            output: combined,
            stdout: cleanStdout,
            stderr: cleanStderr,
            exitCode: raw.exit_code,
            success: raw.success,
        };
    }

    // =========================================================================
    // PATH B: BACKGROUND / INTERACTIVE (PTY-based)
    // For long-running jobs: npm run dev, python server, etc.
    // =========================================================================

    async createTerminal(
        id: string,
        cols: number,
        rows: number,
        cwd?: string,
        isBackground = false,
        shell?: string,
        exec_cmd?: string
    ): Promise<string> {
        if (this.listenersReady) {
            await this.listenersReady;
        }
        const existingSession = this.sessions.get(id);
        if (existingSession?.spawned) return id;

        const session: TerminalSession = existingSession || { id, buffer: '', callbacks: [], isBackground, spawned: false };
        session.isBackground = isBackground;
        session.spawned = true;
        this.sessions.set(id, session);

        const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
        if (!hasTauri && typeof process !== 'undefined') {
            let cp: any;
            if (typeof (process as any).getBuiltinModule === 'function') {
                cp = (process as any).getBuiltinModule('child_process');
            }
            if (!cp && (process as any).mainModule?.require) {
                cp = (process as any).mainModule.require('child_process');
            }
            if (cp) {
                const isWin = process.platform === 'win32';
                const sh = shell && shell !== 'bash' && isWin
                    ? shell
                    : (isWin ? 'cmd.exe' : '/bin/sh');
                const shArgs = isWin ? ['/d', '/s', '/c', exec_cmd || ''] : ['-c', exec_cmd || ''];
                const proc = cp.spawn(exec_cmd ? sh : (shell || (isWin ? 'cmd.exe' : 'bash')), exec_cmd ? shArgs : [], {
                    cwd: cwd || process.cwd(),
                    shell: !exec_cmd,
                    stdio: ['pipe', 'pipe', 'pipe']
                });
                this.nodeProcesses.set(id, proc);

                proc.stdout?.on('data', (d: any) => {
                    const text = stripAnsiAndNoise(d.toString('utf8'));
                    session.buffer += text;
                    if (session.buffer.length > this.maxSessionBufferChars) {
                        session.buffer = session.buffer.slice(-this.maxSessionBufferChars);
                    }
                    session.callbacks.forEach(cb => cb(text));
                });
                proc.stderr?.on('data', (d: any) => {
                    const text = stripAnsiAndNoise(d.toString('utf8'));
                    session.buffer += text;
                    if (session.buffer.length > this.maxSessionBufferChars) {
                        session.buffer = session.buffer.slice(-this.maxSessionBufferChars);
                    }
                    session.callbacks.forEach(cb => cb(text));
                });
                proc.on('close', (code: number | null) => {
                    const exitCode = typeof code === 'number' ? code : 0;
                    const job = this.findRunningJobByTerminalId(id);
                    if (job) {
                        const finalOutput = (session.buffer && session.buffer.length >= (job.output?.length || 0))
                            ? session.buffer
                            : (job.output || '');
                        this.finalizeJob(job, exitCode === 0 ? 'completed' : 'failed', finalOutput, exitCode);
                    }
                });
                if (!isBackground) this.activeTerminalId = id;
                return id;
            }
        }

        if (!isBackground) this.activeTerminalId = id;

        await invoke('create_pty', { id, cols, rows, cwd, shell, exec_cmd, execCmd: exec_cmd });
        return id;
    }

    async write(id: string, data: string) {
        const proc = this.nodeProcesses.get(id);
        if (proc?.stdin) {
            proc.stdin.write(data);
            return;
        }
        const isWin = typeof navigator !== 'undefined' && navigator.platform?.startsWith('Win');
        const formattedData = isWin && data.endsWith('\n') && !data.endsWith('\r\n')
            ? data.slice(0, -1) + '\r\n'
            : data;
        await invoke('write_pty', { id, data: formattedData });
    }

    async resize(id: string, cols: number, rows: number) {
        if (this.sessions.has(id)) {
            const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
            if (hasTauri) {
                await invoke('resize_pty', { id, cols, rows });
            }
        }
    }

    async kill(id: string) {
        const session = this.sessions.get(id);
        const bufferedBeforeKill = session?.buffer || '';
        const proc = this.nodeProcesses.get(id);
        if (proc) {
            try { proc.kill('SIGKILL'); } catch {}
            this.nodeProcesses.delete(id);
        }
        if (this.sessions.has(id)) {
            const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
            if (hasTauri) {
                try { await invoke('kill_pty', { id }); } catch {}
            }
            this.sessions.delete(id);
            if (this.activeTerminalId === id) this.activeTerminalId = null;
        }

        for (const job of this.jobs.values()) {
            if ((job.terminalId === id || job.id === id) && job.status === 'running') {
                if (bufferedBeforeKill.length > (job.output?.length || 0)) {
                    job.output = bufferedBeforeKill.trim();
                }
                job.status = 'failed';
                job.endTime = Date.now();
                transientMemory.updateJobStatus(job.id, 'failed');
                const bgTask = backgroundTaskManager.getTask(job.id);
                if (bgTask && bgTask.status === 'running') {
                    bgTask.output = job.output;
                    backgroundTaskManager.killTask(job.id);
                }
            }
        }
    }

    private async disposeTerminal(id: string) {
        const proc = this.nodeProcesses.get(id);
        if (proc) {
            try { proc.kill(); } catch {}
            this.nodeProcesses.delete(id);
        }
        if (!this.sessions.has(id)) return;
        const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
        if (hasTauri) {
            try { await invoke('kill_pty', { id }); } catch {}
        }
        this.sessions.delete(id);
        if (this.activeTerminalId === id) this.activeTerminalId = null;
    }

    private findRunningJobByTerminalId(terminalId: string): Job | undefined {
        for (const job of this.jobs.values()) {
            if (job.terminalId === terminalId && job.status === 'running') return job;
        }
        return undefined;
    }

    private async finalizeJob(job: Job, nextStatus: Job['status'], output: string, exitCode?: number) {
        if (job.status !== 'running') return;
        const sessionBuf = this.sessions.get(job.terminalId)?.buffer || '';
        const rawOutput = sessionBuf.length > (output?.length || 0) ? sessionBuf : (output || job.output || '');
        job.status = nextStatus;
        job.exitCode = exitCode;
        job.endTime = Date.now();
        job.output = stripAnsiAndNoise(rawOutput).trim();
        transientMemory.updateJobStatus(
            job.id,
            nextStatus === 'timeout' ? 'failed' : nextStatus,
            exitCode
        );
        const bgTask = backgroundTaskManager.getTask(job.id);
        if (bgTask && bgTask.status === 'running') {
            if (nextStatus === 'completed') {
                backgroundTaskManager.completeTask(job.id, job.output, exitCode ?? 0);
            } else {
                bgTask.output = job.output;
                backgroundTaskManager.failTask(
                    job.id,
                    job.output || `Command exited with code ${exitCode ?? 1}`,
                    exitCode ?? 1
                );
            }
        }
        this.schedulePrune();
        await this.disposeTerminal(job.terminalId);
    }

    private pruneJobs() {
        this.pruneTimer = null;
        const now = Date.now();
        for (const [id, job] of this.jobs.entries()) {
            if ((job.endTime ?? 0) > 0 && now - job.endTime! >= this.completedJobRetentionMs) {
                this.jobs.delete(id);
            }
        }
        this.schedulePrune();
    }

    private schedulePrune() {
        if (this.pruneTimer) return;
        const now = Date.now();
        let nextDelay: number | null = null;
        for (const job of this.jobs.values()) {
            if (!job.endTime) continue;
            const delay = Math.max(1_000, this.completedJobRetentionMs - (now - job.endTime));
            nextDelay = nextDelay === null ? delay : Math.min(nextDelay, delay);
        }
        if (nextDelay !== null) {
            this.pruneTimer = setTimeout(() => this.pruneJobs(), nextDelay);
        }
    }

    onData(id: string, callback: (data: string) => void) {
        let session = this.sessions.get(id);
        if (!session) {
            session = { id, buffer: '', callbacks: [], isBackground: true, spawned: false };
            this.sessions.set(id, session);
        }
        session.callbacks.push(callback);
        return () => {
            const s = this.sessions.get(id);
            if (s) s.callbacks = s.callbacks.filter(cb => cb !== callback);
        };
    }

    getBuffer(id: string): string {
        return this.sessions.get(id)?.buffer || '';
    }

    clearBuffer(id: string) {
        const session = this.sessions.get(id);
        if (session) {
            session.buffer = '';
        }
    }

    getActiveTerminalId(): string | null {
        return this.activeTerminalId;
    }

    // =========================================================================
    // BACKGROUND JOB QUEUE
    // =========================================================================

    /**
     * Start a background job using a true PTY (Pseudo-Terminal).
     * This solves interactive script buffering issues identified during AI testing.
     */
    async startJob(command: string, _terminalId: string, cwd?: string, shell?: string): Promise<string> {
        const jobId = _terminalId || uuidv4();

        const job: Job = {
            id: jobId,
            command,
            terminalId: jobId,
            status: 'running',
            output: '',
            startTime: Date.now(),
        };
        this.jobs.set(jobId, job);
        transientMemory.registerJob({ id: jobId, command, startTime: job.startTime, cwd, status: 'running' });

        try {
            const isWin = (typeof navigator !== 'undefined' && Boolean(navigator.platform?.startsWith('Win'))) ||
                          (typeof process !== 'undefined' && process.platform === 'win32');
            let ptyShell = detectNativeShell(shell);
            let execCmd = command;

            // On Windows PTY: Rust command passes args(["/C", &command_string])
            // PowerShell does not accept /C. If shell is powershell or command is powershell, route via cmd.exe calling powershell.
            if (isWin) {
                const s = (shell || '').toLowerCase();
                const isPs = s === 'powershell' || s === 'pwsh' || command.startsWith('powershell') || command.startsWith('$') || command.includes('Start-Sleep');
                if (isPs) {
                    ptyShell = 'cmd.exe';
                    if (!command.startsWith('powershell')) {
                        execCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "${command.replace(/"/g, '\\"')}"`;
                    }
                }
            }

            // Pre-register session & callback BEFORE createTerminal so fast initial output is never dropped
            this.onData(jobId, (data) => {
                const j = this.jobs.get(jobId);
                if (j) {
                    j.output = (j.output || '') + data;
                    const bgTask = backgroundTaskManager.getTask(jobId);
                    if (bgTask) {
                        bgTask.output = j.output;
                    }
                }
            });

            await this.createTerminal(jobId, 120, 40, cwd, true, ptyShell, execCmd);
        } catch (err: any) {
            job.status = 'failed';
            job.output = `Error starting PTY job: ${err?.message ?? err}`;
            job.endTime = Date.now();
            transientMemory.updateJobStatus(job.id, 'failed');
            const bgTask = backgroundTaskManager.getTask(jobId);
            if (bgTask && bgTask.status === 'running') {
                backgroundTaskManager.failTask(jobId, job.output, 1);
            }
            this.schedulePrune();
        }

        return jobId;
    }

    getJob(id: string): Job | undefined {
        const job = this.jobs.get(id);
        if (!job) return undefined;
        // Keep job.output synchronized with session buffer
        const session = this.sessions.get(job.terminalId || id);
        if (session && session.buffer && session.buffer.length > (job.output?.length || 0)) {
            job.output = session.buffer;
        }
        return job;
    }

    getAllJobs(): Job[] {
        return Array.from(this.jobs.values());
    }

    clearCompletedJobs() {
        for (const [id, job] of this.jobs.entries()) {
            if (['completed', 'failed', 'timeout'].includes(job.status)) {
                this.jobs.delete(id);
            }
        }
    }
}

export const terminalService = new TerminalService();
