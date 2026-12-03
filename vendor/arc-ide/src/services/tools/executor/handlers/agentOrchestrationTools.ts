import { CANONICAL_AGENTS, CANONICAL_SPECIALIST_IDS } from '../../../agents/canonicalAgentNames';
import { CANONICAL_MCP_SERVER_NAMES } from '../../../mcp/mcpServerNames';
import { backgroundTaskManager } from '../../../backgroundTaskManager';
import { requireArg } from '../toolExecutorContext';

const AGENT_ORCHESTRATION_TOOLS = new Set([
  'manage_task',
  'run_script',
  'update_plan',
  'manage_subagents',
  'call_specialist_agent',
  'search_specialist_tools',
  'get_specialist_tool_schema',
  'spawn_subagent_job',
  'check_job_status',
  'list_active_jobs',
  'cancel_job',
  'list_available_agents'
]);

export function canHandleAgentOrchestrationTool(toolName: string): boolean {
  return AGENT_ORCHESTRATION_TOOLS.has(toolName);
}

export async function handleAgentOrchestrationTool(
  toolName: string,
  args: any,
  executeToolFn?: (name: string, a: any, opts?: { signal?: AbortSignal }) => Promise<string>,
  execOptions?: { signal?: AbortSignal }
): Promise<string> {
  const signal = execOptions?.signal;
  const runTool = executeToolFn || (async (n: string, a: any, opts?: { signal?: AbortSignal }) => {
    const { executeTool } = await import('../../../tool_executor');
    return await executeTool(n, a, opts || execOptions);
  });

  switch (toolName) {
    case 'manage_task': {
      let rawAction = String(args?.action || "list").toLowerCase().trim();
      if (rawAction === "check" || rawAction === "get" || rawAction === "task_status" || rawAction === "info") rawAction = "status";
      if (rawAction === "stop" || rawAction === "cancel" || rawAction === "terminate" || rawAction === "task_kill") rawAction = "kill";
      if (rawAction === "all" || rawAction === "show" || rawAction === "tasks" || rawAction === "list_tasks") rawAction = "list";
      if (rawAction === "write" || rawAction === "input" || rawAction === "send") rawAction = "send_input";
      const action = rawAction;

      let taskId = requireArg(args, "task_id") || requireArg(args, "taskId") || requireArg(args, "id") || requireArg(args, "job_id") || requireArg(args, "jobId");

      if (action === "list") {
        const filter = (args?.filter || "all") as any;
        const list = backgroundTaskManager.listTasks(filter);
        if (list.length === 0) return `No background tasks found (filter: ${filter}).`;
        return `Active & Recent Background Tasks (${list.length}):\n\n` + list.map(t => {
          const dur = ((t.durationMs || (Date.now() - t.startTime)) / 1000).toFixed(1);
          return `• [${t.status.toUpperCase()}] ID: ${t.taskId} | Type: ${t.taskType} | Elapsed: ${dur}s\n  Desc: ${t.description}${t.port ? ` | Port: ${t.port}` : ''}${t.logFile ? `\n  Log: ${t.logFile}` : ''}`;
        }).join('\n\n');
      }

      if (!taskId && (action === "status" || action === "kill" || action === "send_input")) {
        const running = backgroundTaskManager.listTasks("running");
        if (running.length > 0) {
          taskId = running[0].taskId;
        } else {
          const all = backgroundTaskManager.listTasks("all");
          if (all.length > 0) taskId = all[0].taskId;
        }
      }

      if (action === "status") {
        if (!taskId) return "Error: manage_task action='status' requires task_id (no active background tasks found to auto-resolve).";
        let task = backgroundTaskManager.getTask(taskId);
        if (!task) return `Error: Task '${taskId}' not found. Use manage_task(action='list') to see active task IDs.`;

        const waitMs = Number(args?.wait_ms ?? (args?.wait_seconds ? Number(args.wait_seconds) * 1000 : 0));
        if (waitMs > 0 && task.status === 'running') {
          const startWait = Date.now();
          while (Date.now() - startWait < waitMs && task.status === 'running') {
            if (signal?.aborted) break;
            await new Promise(r => setTimeout(r, 100));
            task = backgroundTaskManager.getTask(taskId);
            if (!task) break;
          }
        }
        if (!task) return `Error: Task '${taskId}' not found.`;
        return backgroundTaskManager.formatTaskStatus(task);
      }

      if (action === "kill") {
        if (!taskId) return "Error: manage_task action='kill' requires task_id.";
        const ok = backgroundTaskManager.killTask(taskId);
        return ok ? `OK: Task '${taskId}' has been cancelled/terminated.` : `Notice: Task '${taskId}' was not running or not found.`;
      }

      if (action === "send_input") {
        if (!taskId) return "Error: manage_task action='send_input' requires task_id.";
        const inputVal = args?.input;
        if (inputVal === undefined || inputVal === null) return "Error: send_input requires 'input' field.";
        const ok = await backgroundTaskManager.sendInput(taskId, String(inputVal));
        return ok ? `OK: Input sent to task '${taskId}'.` : `Error: Failed to send input to task '${taskId}'.`;
      }

      return `Error: Unknown action '${action}'. Valid actions: list, status, kill, send_input.`;
    }

    case 'run_script': {
      const script = requireArg(args, "script") || args?.code || "";
      if (!script) return "Error: run_script requires 'script'.";
      const { ProgrammaticSandbox } = await import("../../../agents/orchestration/ProgrammaticSandbox");
      const sandbox = new ProgrammaticSandbox({
        executor: {
          executeTool: runTool,
          hasTool: (_name: string) => true,
          getAvailableTools: () => []
        }
      });
      return await sandbox.executeToolCall({
        script,
        language: args?.language,
        timeout_seconds: args?.timeout_seconds || args?.timeout,
        signal
      });
    }

    case 'manage_subagents': {
      try {
        const { getGlobalSubAgentDispatcher } = await import("../../../agents/orchestration/SubAgentDispatcher");
        const dispatcher = getGlobalSubAgentDispatcher({
          executor: {
            executeTool: runTool,
            hasTool: (_name: string) => true,
            getAvailableTools: () => []
          }
        });
        const res = await dispatcher.executeOrchestrationTool("manage_subagents", args, signal);
        if (res && typeof res === 'object' && typeof res.formatted_report === 'string') {
          return res.formatted_report;
        }
        return typeof res === "string" ? res : JSON.stringify(res, null, 2);
      } catch (err: any) {
        return `Error in manage_subagents: ${err?.message || String(err)}`;
      }
    }

    case 'call_specialist_agent': {
      const specialist = String(args?.specialist || args?.agent_id || args?.agent || "SHOPPEE").toUpperCase();
      const intent = String(args?.intent || "TASK").toUpperCase();
      const message = String(args?.message || args?.prompt || args?.task || "");
      const images = Array.isArray(args?.images) ? args.images : undefined;
      try {
        const { getGlobalSubAgentDispatcher } = await import("../../../agents/orchestration/SubAgentDispatcher");
        const dispatcher = getGlobalSubAgentDispatcher({
          executor: {
            executeTool: runTool,
            hasTool: (_name: string) => true,
            getAvailableTools: () => []
          }
        });
        const res = await dispatcher.callSpecialistAgent(
          specialist as any,
          intent,
          message,
          [],
          Boolean(args?.is_async),
          images,
          signal
        );
        return typeof res === "string" ? res : JSON.stringify(res, null, 2);
      } catch (err: any) {
        return `Error in specialist agent '${specialist}': ${err?.message || String(err)}`;
      }
    }

    case 'search_specialist_tools':
    case 'get_specialist_tool_schema':
    case 'spawn_subagent_job':
    case 'check_job_status':
    case 'list_active_jobs':
    case 'cancel_job': {
      try {
        const { getGlobalSubAgentDispatcher } = await import("../../../agents/orchestration/SubAgentDispatcher");
        const dispatcher = getGlobalSubAgentDispatcher({
          executor: {
            executeTool: runTool,
            hasTool: (_name: string) => true,
            getAvailableTools: () => []
          }
        });
        const res = await dispatcher.executeOrchestrationTool(toolName, args, signal);
        if (res && typeof res === 'object' && typeof res.formatted_report === 'string') {
          return res.formatted_report;
        }
        return typeof res === "string" ? res : JSON.stringify(res, null, 2);
      } catch (err: any) {
        return `Error in orchestration tool '${toolName}': ${err?.message || String(err)}`;
      }
    }

    case 'update_plan': {
      try {
        const { syncPlanToTaskArtifact } = await import('../../../taskPlanSync');
        const res = await syncPlanToTaskArtifact(args);
        return JSON.stringify(res, null, 2);
      } catch (err: any) {
        return `Error updating plan: ${err?.message || String(err)}`;
      }
    }

    case 'list_available_agents':
      const subAgentsList = CANONICAL_SPECIALIST_IDS.map((id) => `${id} (${CANONICAL_AGENTS[id].description})`).join(', ');
      return `Available Sub-Agents: ${subAgentsList}. MCP Servers: ${CANONICAL_MCP_SERVER_NAMES.join(', ')}.`;

    default:
      return `Error: Unknown agent orchestration tool '${toolName}'.`;
  }
}
