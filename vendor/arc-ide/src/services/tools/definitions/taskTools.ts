import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolResult, ToolRegistry } from '../toolRegistry';
import { transientMemory } from '../../agent/TransientMemory';
import { artifactManager } from '../../ArtifactManager';

// =============================================================================
// 1. MANAGE TODOS (New "Trae-style" Tool)
// =============================================================================

export interface TodoItem {
    id: string;
    content: string;
    status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
    priority?: 'high' | 'medium' | 'low';
}

export class ManageTodosTool implements ICopilotTool<{}> {
    static toolName = ToolName.ManageTodos;
    readonly toolName = ToolName.ManageTodos;
    readonly description = 'Manage a structured todo list for the current session. Use this to break down complex tasks and track progress. Updates are persistent for the session.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: {
                type: 'string',
                description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Updating todo checklist', 'Marking task complete'."
            },
            action: {
                type: 'string',
                enum: ['create', 'update_status', 'list'],
                description: 'Action to perform'
            },
            todos: {
                type: 'array',
                items: {
                    type: 'object',
                    description: 'Todo item details',
                    properties: {
                        id: { type: 'string', description: 'Unique ID of the todo' },
                        content: { type: 'string', description: 'Task content' },
                        status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'cancelled'], description: 'Status of the todo' },
                        priority: { type: 'string', enum: ['high', 'medium', 'low'], description: 'Priority of the todo' }
                    },
                    required: ['id']
                },
                description: 'List of todo items'
            }
        },
        required: ['title', 'action']
    };

    private todoList: Map<string, TodoItem> = new Map();

    async invoke(input: { title?: string, action: string, todos?: TodoItem[] }): Promise<ToolResult> {
        try {
            let output = '';
            if (input.action === 'create' || input.action === 'update_status') {
                if (!input.todos) return { content: 'Error: No todos provided', isError: true };

                for (const item of input.todos) {
                    if (input.action === 'create') {
                        this.todoList.set(item.id, {
                            id: item.id,
                            content: item.content || 'No content',
                            status: item.status || 'pending',
                            priority: item.priority || 'medium'
                        });
                    } else {
                        const existing = this.todoList.get(item.id);
                        if (existing) {
                            if (item.status) existing.status = item.status;
                            if (item.content) existing.content = item.content;
                            if (item.priority) existing.priority = item.priority;
                            this.todoList.set(item.id, existing);
                        }
                    }
                }
                output = `✓ Processed ${input.todos.length} items`;
            }

            // Render list
            const sorted = Array.from(this.todoList.values()).sort((a, b) => (a.status === 'completed' ? 1 : -1));
            const rendered = sorted.map(t => `[${t.status === 'completed' ? 'x' : ' '}] ${t.id}: ${t.content}`).join('\n');

            return { content: `${output}\n\nTODOS:\n${rendered || '(empty)'}` };
        } catch (e: any) {
            return { content: `Error: ${e.message}`, isError: true };
        }
    }
}

// =============================================================================
// 2. TASK BOUNDARY (Core Agentic Tool)
// =============================================================================

export class TaskBoundaryTool implements ICopilotTool<{}> {
    static toolName = ToolName.TaskBoundary;
    readonly toolName = ToolName.TaskBoundary;
    readonly description = 'CRITICAL: Call this at the start of every step to update status. Sets the current task name, status, and summary.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: {
                type: 'string',
                description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Setting task boundary', 'Updating task progress'."
            },
            TaskName: { type: 'string', description: 'Current high-level task name' },
            TaskStatus: { type: 'string', description: 'Current activity (e.g. "Reading file...")' },
            TaskSummary: { type: 'string', description: 'Summary of progress so far' },
            Mode: { type: 'string', enum: ['PLANNING', 'EXECUTION', 'VERIFICATION'], description: 'Current mode' },
            PredictedTaskSize: { type: 'integer', description: 'Estimated steps remaining' }
        },
        required: ['title', 'TaskName', 'TaskStatus', 'TaskSummary', 'Mode', 'PredictedTaskSize']
    };

    async invoke(input: any): Promise<ToolResult> {
        // In a real implementation, this would update the UI state
        // For now, we log it to console and transient memory
        console.log(`[TaskBoundary] ${input.TaskName} - ${input.TaskStatus}`);
        return { content: `Task Updated: ${input.TaskName}` };
    }
}

// =============================================================================
// 3. SAVE TASK / PLAN (Artifact Management)
// =============================================================================

export class SaveTaskTool implements ICopilotTool<{}> {
    static toolName = ToolName.SaveTask;
    readonly toolName = ToolName.SaveTask;
    readonly description = 'Create or update the task.md artifact file which tracks the project checklist.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: {
                type: 'string',
                description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Saving task checklist'."
            },
            content: { type: 'string', description: 'Full content for task.md' }
        },
        required: ['title', 'content']
    };

    async invoke(input: { title?: string, content: string }): Promise<ToolResult> {
        try {
            await artifactManager.saveTask(input.content, 'Updated by Agent');
            return { content: 'Success: task.md artifact updated on disk.' };
        } catch (e: any) {
            console.error('SaveTaskTool Error:', e);
            return { content: `Error saving task: ${e.message}`, isError: true };
        }
    }
}

export class SavePlanTool implements ICopilotTool<{}> {
    static toolName = ToolName.SavePlan;
    readonly toolName = ToolName.SavePlan;
    readonly description = 'Create or update the implementation_plan.md artifact file.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: {
                type: 'string',
                description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Saving implementation plan'."
            },
            content: { type: 'string', description: 'Full content for implementation_plan.md' }
        },
        required: ['title', 'content']
    };

    async invoke(input: { title?: string, content: string }): Promise<ToolResult> {
        try {
            await artifactManager.saveImplementationPlan(input.content, 'Updated by Agent');
            return { content: 'Success: implementation_plan.md artifact updated on disk.' };
        } catch (e: any) {
            console.error('SavePlanTool Error:', e);
            return { content: `Error saving plan: ${e.message}`, isError: true };
        }
    }
}

// =============================================================================
// 4. MANAGE TASK (Antigravity-Style Background Task Control)
// =============================================================================

export class ManageTaskTool implements ICopilotTool<{}> {
    static toolName = ToolName.ManageTask;
    readonly toolName = ToolName.ManageTask;
    readonly description = 'Manage background tasks. Use this tool to list running tasks or interact with tasks that were sent to the background (serial captures, terminal commands, arduino-cli jobs, sub-agents). Actions: "list", "status", "kill", "send_input".';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: {
                type: 'string',
                description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Checking background tasks', 'Stopping serial monitor'."
            },
            action: {
                type: 'string',
                enum: ['list', 'status', 'kill', 'send_input'],
                description: 'The action to perform: "list" (list running tasks), "status" (check task status, duration, log file), "kill" (cancel task), "send_input" (send input to a running task)'
            },
            task_id: {
                type: 'string',
                description: 'The task ID to manage. Required for "status", "kill", or "send_input".'
            },
            taskId: {
                type: 'string',
                description: 'Alias for task_id'
            },
            input: {
                type: 'string',
                description: 'The input string to send to the task. Required when action is "send_input".'
            },
            wait_ms: {
                type: 'integer',
                description: '[status] Optional milliseconds to wait for task completion before returning status.'
            },
            wait_seconds: {
                type: 'integer',
                description: '[status] Alias for wait_ms in seconds.'
            },
            filter: {
                type: 'string',
                enum: ['all', 'running', 'completed'],
                description: 'Filter when action is "list" (default: "all")'
            }
        },
        required: ['title', 'action']
    };

    async invoke(input: {
        action: 'list' | 'status' | 'kill' | 'send_input';
        task_id?: string;
        taskId?: string;
        input?: string;
        wait_ms?: number;
        wait_seconds?: number;
        filter?: 'all' | 'running' | 'completed';
    }): Promise<ToolResult> {
        const { backgroundTaskManager } = await import('../../backgroundTaskManager');
        let id = input.task_id || input.taskId;
        const action = input.action;

        if (action === 'list') {
            const list = backgroundTaskManager.listTasks(input.filter || 'all');
            if (list.length === 0) {
                return { content: `No background tasks found (filter: ${input.filter || 'all'}).` };
            }
            const rendered = list.map(t => {
                const dur = ((t.durationMs || (Date.now() - t.startTime)) / 1000).toFixed(1);
                return `• [${t.status.toUpperCase()}] ID: ${t.taskId} | Type: ${t.taskType} | Elapsed: ${dur}s\n  Desc: ${t.description}${t.port ? ` | Port: ${t.port}` : ''}${t.logFile ? `\n  Log: ${t.logFile}` : ''}`;
            }).join('\n\n');
            return { content: `Active & Recent Background Tasks (${list.length}):\n\n${rendered}` };
        }

        // Auto-heal missing ID for single active/recent task
        if (!id && (action === 'status' || action === 'kill' || action === 'send_input')) {
            const running = backgroundTaskManager.listTasks('running');
            if (running.length === 1) {
                id = running[0].taskId;
            } else if (running.length === 0) {
                const all = backgroundTaskManager.listTasks('all');
                if (all.length > 0) id = all[0].taskId;
            }
        }

        if (action === 'status') {
            if (!id) return { content: 'Error: manage_task action="status" requires task_id.', isError: true };
            let task = backgroundTaskManager.getTask(id);
            if (!task) return { content: `Error: Task '${id}' not found.`, isError: true };

            const waitMs = Number(input.wait_ms ?? (input.wait_seconds ? Number(input.wait_seconds) * 1000 : 0));
            if (waitMs > 0 && task.status === 'running') {
                const startWait = Date.now();
                while (Date.now() - startWait < waitMs && task.status === 'running') {
                    await new Promise(r => setTimeout(r, 100));
                    task = backgroundTaskManager.getTask(id);
                    if (!task) break;
                }
            }
            if (!task) return { content: `Error: Task '${id}' not found.`, isError: true };
            return { content: backgroundTaskManager.formatTaskStatus(task) };
        }

        if (action === 'kill') {
            if (!id) return { content: 'Error: manage_task action="kill" requires task_id.', isError: true };
            const ok = backgroundTaskManager.killTask(id);
            return {
                content: ok ? `OK: Task '${id}' has been cancelled/terminated.` : `Notice: Task '${id}' was not running or not found.`
            };
        }

        if (action === 'send_input') {
            if (!id) return { content: 'Error: manage_task action="send_input" requires task_id.', isError: true };
            if (input.input === undefined || input.input === null) return { content: 'Error: send_input requires "input" field.', isError: true };
            const ok = await backgroundTaskManager.sendInput(id, input.input);
            return {
                content: ok ? `OK: Input sent to task '${id}'.` : `Error: Failed to send input to task '${id}'. Task may not accept input or is not running.`
            };
        }

        return { content: `Error: Unknown action '${action}'. Valid actions: list, status, kill, send_input.`, isError: true };
    }
}

// Register all tools
ToolRegistry.registerToolClass(ManageTodosTool);
ToolRegistry.registerToolClass(TaskBoundaryTool);
ToolRegistry.registerToolClass(SaveTaskTool);
ToolRegistry.registerToolClass(SavePlanTool);
ToolRegistry.registerToolClass(ManageTaskTool);

