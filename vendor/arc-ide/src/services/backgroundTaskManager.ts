/**
 * BackgroundTaskManager — Unified Non-Blocking Background Task & Reactive Wake-Up Engine
 * 
 * Strict Architecture (Antigravity & Cursor Agentic Harness Pattern):
 * - Unified tracking for all long-running tasks:
 *   - 'hardware_serial'   : Serial monitor capture, write_read, continuous telemetry
 *   - 'arduino_cli'       : Heavy compilation, core installs, board query
 *   - 'arduino_sketch'    : Sketch build & hardware flashing
 *   - 'terminal_command'  : PTY shell execution, long-running processes
 *   - 'subagent'          : Delegated sub-agent execution
 * 
 * Execution Contract:
 * - wait_ms_before_async:
 *   If task finishes within wait_ms_before_async window, returns synchronously with full output.
 *   If it exceeds wait_ms_before_async (or is_background: true), returns an immediate task ticket with task_id.
 *   The task continues streaming in the background without blocking the agent loop.
 * - Reactive Wake-Up:
 *   Upon completion, emits 'arc-agent-task-notification' and 'system-notification' events,
 *   injecting a structured <SYSTEM_NOTIFICATION> to automatically wake up the agent.
 */

import { arcEventBus } from './arcEventBus';

export type TaskType = 
    | 'hardware_serial'
    | 'arduino_cli'
    | 'arduino_sketch'
    | 'terminal_command'
    | 'subagent';

export type TaskStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export interface BackgroundTask {
    taskId: string;
    taskType: TaskType;
    status: TaskStatus;
    description: string;
    command?: string;
    port?: string;
    baud?: number;
    startTime: number;
    endTime?: number;
    durationMs?: number;
    logFile?: string;
    output: string;
    exitCode?: number;
    error?: string;
    abortController: AbortController;
    inputHandler?: (input: string) => Promise<boolean> | boolean;
    killHandler?: () => Promise<void> | void;
    metadata?: Record<string, any>;
}

export type TaskCompletionListener = (task: BackgroundTask) => void;

class BackgroundTaskManagerClass {
    private tasks: Map<string, BackgroundTask> = ((globalThis as any).__arcBackgroundTaskMap__ = (globalThis as any).__arcBackgroundTaskMap__ || new Map());
    private listeners: Set<TaskCompletionListener> = new Set();
    private readonly maxHistory: number = 200;

    constructor() {
        // Wire completion events to arcEventBus for global UI/Agent reactivity
        this.onTaskCompleted((task) => {
            const notification = this.formatCompletionNotification(task);
            arcEventBus.emit('system-notification', notification);
            arcEventBus.emit('arc-agent-task-notification', {
                taskId: task.taskId,
                taskType: task.taskType,
                status: task.status,
                logFile: task.logFile,
                notification
            });
        });
    }

    /**
     * Creates and registers a new background task.
     */
    createTask(params: {
        taskId?: string;
        taskType: TaskType;
        description: string;
        command?: string;
        port?: string;
        baud?: number;
        logFile?: string;
        metadata?: Record<string, any>;
        inputHandler?: (input: string) => Promise<boolean> | boolean;
        killHandler?: () => Promise<void> | void;
    }): BackgroundTask {
        const id = params.taskId || `task_${params.taskType.replace(/[^a-zA-Z0-9]/g, '_')}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
        const abortController = new AbortController();

        const task: BackgroundTask = {
            taskId: id,
            taskType: params.taskType,
            status: 'running',
            description: params.description,
            command: params.command,
            port: params.port,
            baud: params.baud,
            startTime: Date.now(),
            logFile: params.logFile,
            output: '',
            abortController,
            inputHandler: params.inputHandler,
            killHandler: params.killHandler,
            metadata: params.metadata || {}
        };

        this.tasks.set(id, task);
        this.pruneOldTasks();
        return task;
    }

    /**
     * Executes a task with Antigravity-style waitMsBeforeAsync.
     * 
     * - If is_background is true or waitMsBeforeAsync is 0:
     *   Immediately returns { isAsync: true, task } and executes runner in background.
     * 
     * - If waitMsBeforeAsync > 0:
     *   Waits up to waitMsBeforeAsync ms for runner to resolve.
     *   - If runner completes within the window: returns { isAsync: false, result, task } (synchronous).
     *   - If runner exceeds the window: returns { isAsync: true, task } immediately (async ticket),
     *     and the runner continues to completion in the background.
     */
    async executeWithWait<T>(
        params: {
            taskId?: string;
            taskType: TaskType;
            description: string;
            command?: string;
            port?: string;
            baud?: number;
            logFile?: string;
            waitMsBeforeAsync?: number;
            isBackground?: boolean;
            metadata?: Record<string, any>;
            inputHandler?: (input: string) => Promise<boolean> | boolean;
            killHandler?: () => Promise<void> | void;
        },
        runner: (task: BackgroundTask, signal: AbortSignal) => Promise<T>
    ): Promise<{ isAsync: boolean; result?: T; task: BackgroundTask }> {
        const task = this.createTask(params);
        const waitMs = typeof params.waitMsBeforeAsync === 'number'
            ? Math.max(0, params.waitMsBeforeAsync)
            : (params.isBackground ? 0 : 30000); // default synchronous 30s unless background requested

        const runPromise = (async () => {
            try {
                const res = await runner(task, task.abortController.signal);
                if (task.status === 'running') {
                    this.completeTask(task.taskId, typeof res === 'string' ? res : JSON.stringify(res));
                }
                return res;
            } catch (err: any) {
                if (task.status === 'running') {
                    const errMsg = err?.message || String(err);
                    this.failTask(task.taskId, errMsg);
                }
                throw err;
            }
        })();

        // Immediate background execution
        if (params.isBackground || waitMs === 0) {
            // Detach runner in background
            runPromise.catch(() => {});
            return { isAsync: true, task };
        }

        // Race runner against waitMs before going async
        let timerId: any;
        const timeoutPromise = new Promise<{ isTimeout: true }>((resolve) => {
            timerId = setTimeout(() => resolve({ isTimeout: true }), waitMs);
        });

        try {
            const outcome = await Promise.race([
                runPromise.then(res => ({ isTimeout: false as const, res })),
                timeoutPromise
            ]);

            if (outcome.isTimeout) {
                // Runner is taking longer than waitMs: pivot cleanly to background task and prevent unhandled rejections
                runPromise.catch(() => {});
                return { isAsync: true, task };
            } else {
                clearTimeout(timerId);
                return { isAsync: false, result: (outcome as any).res, task };
            }
        } catch (err: any) {
            clearTimeout(timerId);
            return { isAsync: false, result: err?.message || String(err), task };
        }
    }

    /**
     * Mark task as completed with output.
     */
    completeTask(taskId: string, output: string, exitCode: number = 0): BackgroundTask | undefined {
        const task = this.tasks.get(taskId);
        if (!task || task.status !== 'running') return task;

        task.status = 'completed';
        task.endTime = Date.now();
        task.durationMs = task.endTime - task.startTime;
        task.output = output;
        task.exitCode = exitCode;

        this.notifyListeners(task);
        return task;
    }

    /**
     * Mark task as failed with error.
     */
    failTask(taskId: string, error: string, exitCode: number = 1): BackgroundTask | undefined {
        const task = this.tasks.get(taskId);
        if (!task || task.status !== 'running') return task;

        task.status = 'failed';
        task.endTime = Date.now();
        task.durationMs = task.endTime - task.startTime;
        task.error = error;
        task.exitCode = exitCode;
        if (!task.output) task.output = `Error: ${error}`;

        this.notifyListeners(task);
        return task;
    }

    /**
     * Cancels / kills a running task.
     */
    killTask(taskId: string): boolean {
        const task = this.tasks.get(taskId);
        if (!task || task.status !== 'running') return false;

        task.status = 'cancelled';
        task.endTime = Date.now();
        task.durationMs = task.endTime - task.startTime;
        task.error = 'Task was explicitly cancelled/killed';
        try {
            task.abortController.abort();
        } catch {}
        if (task.killHandler) {
            try {
                Promise.resolve(task.killHandler()).catch(() => {});
            } catch {}
        }

        this.notifyListeners(task);
        return true;
    }

    /**
     * Sends input to a running task (if inputHandler is registered).
     */
    async sendInput(taskId: string, input: string): Promise<boolean> {
        const task = this.tasks.get(taskId);
        if (!task || task.status !== 'running' || !task.inputHandler) return false;
        try {
            return await task.inputHandler(input);
        } catch {
            return false;
        }
    }

    /**
     * Gets a task by ID.
     */
    getTask(taskId: string): BackgroundTask | undefined {
        return this.tasks.get(taskId);
    }

    /**
     * Lists tasks by filter.
     */
    listTasks(filter: 'all' | 'running' | 'completed' = 'all'): BackgroundTask[] {
        const list: BackgroundTask[] = [];
        for (const task of this.tasks.values()) {
            if (filter === 'running' && task.status !== 'running') continue;
            if (filter === 'completed' && task.status !== 'completed' && task.status !== 'failed' && task.status !== 'cancelled') continue;
            list.push(task);
        }
        return list.sort((a, b) => b.startTime - a.startTime);
    }

    /**
     * Formats immediate acknowledgment for an asynchronous background task.
     */
    formatTaskAcknowledgment(task: BackgroundTask, note?: string): string {
        const parts = [
            `Status: RUNNING | Task ID: ${task.taskId}`,
            `type: ${task.taskType}`,
            task.port ? `port: ${task.port}${task.baud ? `@${task.baud}` : ''}` : null,
            task.command ? `cmd: "${task.command}"` : null,
            task.logFile ? `log: ${task.logFile}` : null,
            note ? `note: ${note}` : null
        ].filter(Boolean);

        return `[BACKGROUND TASK RUNNING] ${parts.join(' | ')}`;
    }

    /**
     * Formats status response for manage_task or status query.
     */
    formatTaskStatus(task: BackgroundTask, maxOutputLines: number = 20): string {
        const durationSec = ((task.durationMs || (Date.now() - task.startTime)) / 1000).toFixed(1);
        const header = [
            `Status: ${task.status.toUpperCase()} | Task ID: ${task.taskId}`,
            `type: ${task.taskType} | elapsed: ${durationSec}s`,
            task.port ? `port: ${task.port}${task.baud ? `@${task.baud}` : ''}` : null,
            task.command ? `cmd: "${task.command}"` : null,
            task.logFile ? `log: ${task.logFile}` : null,
        ].filter(Boolean).join(' | ');

        if (task.status === 'failed') {
            return `${header}\nError: ${task.error || 'Failed'}\n${task.output || '(no output)'}`;
        }

        const outLines = (task.output || '').split('\n').filter(l => l.trim().length > 0);
        let preview = '';
        if (outLines.length === 0) {
            preview = task.status === 'running' ? '(running...)' : '(no output)';
        } else if (outLines.length <= maxOutputLines) {
            preview = outLines.join('\n');
        } else {
            const head = outLines.slice(0, Math.floor(maxOutputLines / 2)).join('\n');
            const tail = outLines.slice(-Math.floor(maxOutputLines / 2)).join('\n');
            const omitted = outLines.length - maxOutputLines;
            preview = `${head}\n... [${omitted} lines omitted; log: ${task.logFile || 'saved'}] ...\n${tail}`;
        }

        return `${header}\n${preview}`;
    }

    /**
     * Formats completion notification block for reactive agent wake-up.
     */
    formatCompletionNotification(task: BackgroundTask): string {
        const durationSec = ((task.durationMs || 0) / 1000).toFixed(1);
        const statusLabel = task.status.toUpperCase();
        const outLines = (task.output || '').split('\n').filter(l => l.trim().length > 0);

        let preview = '';
        if (outLines.length === 0) {
            preview = task.status === 'completed' ? '(completed)' : `(failed: ${task.error || 'error'})`;
        } else if (outLines.length <= 12) {
            preview = outLines.join('\n');
        } else {
            const head = outLines.slice(0, 6).join('\n');
            const tail = outLines.slice(-6).join('\n');
            const omitted = outLines.length - 12;
            const logRef = task.logFile ? `log: ${task.logFile}` : 'omitted';
            preview = `${head}\n... [${omitted} lines omitted; ${logRef}] ...\n${tail}`;
        }

        return `\n<SYSTEM_NOTIFICATION>\n[TASK ${statusLabel}] Task ID: ${task.taskId} | type: ${task.taskType} | duration: ${durationSec}s${task.logFile ? ` | log: ${task.logFile}` : ''}\n${preview}\n</SYSTEM_NOTIFICATION>\n`;
    }

    onTaskCompleted(listener: TaskCompletionListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private notifyListeners(task: BackgroundTask) {
        for (const l of this.listeners) {
            try { l(task); } catch (e) { console.error('[BackgroundTaskManager] Listener error:', e); }
        }
    }

    private pruneOldTasks() {
        if (this.tasks.size <= this.maxHistory) return;
        const sorted = Array.from(this.tasks.entries())
            .filter(([_, t]) => t.status !== 'running')
            .sort((a, b) => a[1].startTime - b[1].startTime);

        while (this.tasks.size > this.maxHistory && sorted.length > 0) {
            const oldest = sorted.shift();
            if (oldest) this.tasks.delete(oldest[0]);
        }
    }
}

const existingInstance = (globalThis as any).__arcBackgroundTaskManagerInstance__;
export const backgroundTaskManager: BackgroundTaskManagerClass = existingInstance 
    ? Object.setPrototypeOf(existingInstance, BackgroundTaskManagerClass.prototype)
    : ((globalThis as any).__arcBackgroundTaskManagerInstance__ = new BackgroundTaskManagerClass());
