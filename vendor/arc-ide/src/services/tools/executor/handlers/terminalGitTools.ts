import { invoke } from '@tauri-apps/api/core';
import { localADK } from '../../../local_adk';
import { terminalService } from '../../../terminalService';
import { serialService } from '../../../SerialService';
import { backgroundTaskManager } from '../../../backgroundTaskManager';
import { agentLogger } from '../../../agentLogger';
import {
  safeInvoke,
  resolveWorkspacePath,
  requireArg,
  parseIntegerArg,
  getIDEConfig,
  formatShellOutput
} from '../toolExecutorContext';
import {
  getActiveSessionLogsDir,
  persistAndCapLog
} from './arduinoHelpers';
import {
  validateShellCommandSafety,
  validateGitCloneArgs
} from '../../../agents/core/ExecutionPolicyGuard';

interface NormalizedTerminalRunArgs {
  command: string;
  cwd?: string;
  shell?: string;
  terminalId: string;
  runInBackground: boolean;
  timeoutMs: number;
  outputMode: string;
}

function normalizeTerminalRunArgs(args: any): NormalizedTerminalRunArgs | { error: string } {
  let command = requireArg(args, 'command') || requireArg(args, 'cmd') || requireArg(args, 'args');
  if (!command) {
    return { error: 'Error: run_terminal_command requires command.' };
  }

  // Prevent runaway agents from searching host IDE internals and stalling for 10+ minutes
  if (/\b(?:grep|rg|findstr|Select-String|Get-ChildItem)\b/i.test(command) && /\b(?:src-tauri|node_modules|target)\b/i.test(command)) {
    return { error: 'Error: Searching host IDE internals (src-tauri, target, node_modules) is prohibited. Resolve schematic and routing constraints by adjusting block layout, component roles, or net stubs.' };
  }

  const runInBackground = Boolean(args?.run_in_background ?? args?.background ?? args?.isBackground ?? args?.is_background ?? false);
  const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const terminalId = requireArg(args, 'terminal_id') || requireArg(args, 'terminalId') || `job-${uniqueSuffix}`;
  const cwd = requireArg(args, 'cwd') || requireArg(args, 'working_directory') || undefined;
  
  let rawShell = requireArg(args, 'shell') || undefined;
  let shell: string | undefined = undefined;
  if (rawShell) {
    const s = String(rawShell).toLowerCase().trim();
    if (s === 'powershell' || s === 'pwsh' || s === 'powershell.exe') shell = 'powershell';
    else if (s === 'cmd' || s === 'cmd.exe') shell = 'cmd';
    else if (s === 'sh' || s === 'bash' || s.endsWith('/sh') || s.endsWith('/bash')) shell = 'sh';
    else shell = s;
  } else if ((typeof navigator !== 'undefined' && navigator.platform?.startsWith('Win')) || (typeof process !== 'undefined' && process.platform === 'win32')) {
    // On Windows, default to cmd.exe (10-30ms) unless PowerShell-specific syntax is detected
    const hasPowerShellSyntax = /^\s*(?:powershell|pwsh)\b|^\s*[&.]\s*["']|\$(?:[a-zA-Z_]|\{[^}]+\})|\b(?:Get|Set|New|Remove|Test|Start|Stop|Invoke|Select|Where|ForEach|Format|ConvertTo|ConvertFrom|Join|Resolve|Write|Out)-[A-Za-z]+\b|-(?:eq|ne|gt|lt|ge|le|match|notmatch|like|notlike|ErrorAction|NoProfile|LiteralPath)\b/i.test(command);
    shell = hasPowerShellSyntax ? 'powershell' : 'cmd';
  }

  // Unwrap redundant nested powershell -Command "..." when shell is already powershell
  if (shell === 'powershell') {
    const nestedPs = command.match(/^\s*(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\s+(?:(?:-NoProfile|-NonInteractive|-NoLogo|-ExecutionPolicy\s+\S+)\s+)*-(?:Command|c)\s+("([\s\S]*)"|'([\s\S]*)')\s*$/i);
    if (nestedPs) {
      const inner = nestedPs[2] !== undefined ? nestedPs[2].replace(/\\"/g, '"') : nestedPs[3];
      if (inner && inner.trim()) command = inner.trim();
    }
  }

  const outputMode = (requireArg(args, 'output_mode') || requireArg(args, 'outputMode') || 'full').toLowerCase().trim();

  return {
    command,
    cwd,
    shell,
    terminalId,
    runInBackground,
    timeoutMs: parseIntegerArg(args, 'timeout_ms', 'timeoutMs') || 30000,
    outputMode,
  };
}

async function waitForTerminalJob(jobId: string, timeoutMs: number): Promise<any | null> {
  const deadline = performance.now() + Math.max(timeoutMs, 0);
  for (;;) {
    const job = terminalService.getJob(jobId);
    if (!job) return null;
    if (job.status !== 'running') return job;
    const remaining = deadline - performance.now();
    if (remaining <= 0) return job;
    await new Promise((resolve) => setTimeout(resolve, Math.min(remaining, 80)));
  }
}

async function startTrackedTerminalJob(args: NormalizedTerminalRunArgs, cwd: string) {
  const jobId = args.terminalId;
  const task = backgroundTaskManager.createTask({
    taskId: jobId,
    taskType: 'terminal_command',
    description: `Terminal command: ${args.command.slice(0, 80)}`,
    command: args.command,
    inputHandler: async (input) => {
      await terminalService.write(jobId, input.endsWith('\n') ? input : `${input}\n`);
      return true;
    },
    killHandler: () => terminalService.kill(jobId),
  });
  await terminalService.startJob(args.command, jobId, cwd, args.shell);
  return task;
}

function cleanClixml(output: string): string {
  if (!output) return output;
  return output
    .replace(/#<\s*CLIXML[\s\S]*?(<\/Objs>|$)/gi, '')
    .trim();
}

function formatTerminalOutput(job: any, args: any): string {
  if (!job) return 'Error: Terminal job not found.';

  let output = cleanClixml(String(job.output || ''));
  const filter = requireArg(args, 'filter');
  if (filter) {
    try {
      const re = new RegExp(filter, 'i');
      output = output
        .split(/\r?\n/)
        .filter((line) => re.test(line))
        .join('\n');
    } catch {
      return `Error: Invalid filter regex '${filter}'.`;
    }
  }

  const lines = output.length > 0 ? output.split(/\r?\n/) : [];
  const outputLines = parseIntegerArg(args, 'output_lines', 'outputLines', 'lines');
  const headLimit = parseIntegerArg(args, 'head_limit', 'headLimit');
  const tailLimit = parseIntegerArg(args, 'tail_limit', 'tailLimit');

  let visibleLines: string[];
  if (headLimit !== null && headLimit > 0) {
    visibleLines = lines.slice(0, headLimit);
  } else if (tailLimit !== null && tailLimit > 0) {
    visibleLines = lines.slice(-tailLimit);
  } else if (outputLines === -1) {
    visibleLines = lines;
  } else {
    visibleLines = lines.slice(-(outputLines !== null && outputLines > 0 ? outputLines : 50));
  }

  const body = visibleLines.join('\n').trim() || '(no output yet)';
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

const TERMINAL_GIT_TOOLS = new Set([
  'run_terminal_command',
  'execute_command',
  'execute_async_command',
  'read_terminal_output',
  'get_command_status',
  'get_async_command_status',
  'send_terminal_input',
  'terminate_command',
  'read_global_terminal',
  'read_terminal_logs',
  'manage_git',
  'git_clone'
]);

export function canHandleTerminalGitTool(toolName: string): boolean {
  return TERMINAL_GIT_TOOLS.has(toolName);
}

export async function handleTerminalGitTool(toolName: string, args: any): Promise<string> {
  switch (toolName) {
    case 'run_terminal_command':
    case 'execute_command':
    case 'execute_async_command': {
      const normalized = normalizeTerminalRunArgs({
        ...args,
        run_in_background: toolName === 'execute_async_command'
          ? true
          : (args?.run_in_background ?? args?.background ?? args?.isBackground ?? args?.is_background),
      });
      if ('error' in normalized) return normalized.error;

      const cmdSafety = validateShellCommandSafety(normalized.command);
      if (!cmdSafety.allowed) {
        return `Error: Command execution blocked by security policy (${cmdSafety.reason}).`;
      }

      const resolvedCwd = normalized.cwd
        ? await resolveWorkspacePath(normalized.cwd)
        : await resolveWorkspacePath('.');

      const waitMsBeforeAsync = parseIntegerArg(args, 'wait_ms_before_async', 'waitMsBeforeAsync');

      // If wait_ms_before_async is explicitly specified on a non-background call, start as a tracked job
      // and wait up to waitMsBeforeAsync so it only spawns ONCE and transitions seamlessly to background if needed.
      if (!normalized.runInBackground && typeof waitMsBeforeAsync === 'number' && waitMsBeforeAsync > 0) {
        const bgTask = await startTrackedTerminalJob(normalized, resolvedCwd);
        const settledJob = await waitForTerminalJob(bgTask.taskId, waitMsBeforeAsync);
        if (settledJob && settledJob.status !== 'running') {
          const exitCode = typeof settledJob.exitCode === 'number' ? settledJob.exitCode : (settledJob.status === 'completed' ? 0 : 1);
          const statusLine = settledJob.status === 'completed'
            ? `Status: COMPLETED | Exit: ${exitCode}`
            : `Status: FAILED | Exit: ${exitCode}`;
          const cleanOutput = cleanClixml(settledJob.output) || '(no output)';
          if (normalized.outputMode === 'exit_code_only') return statusLine;
          return `${statusLine}\n\n${cleanOutput}`;
        }

        return backgroundTaskManager.formatTaskAcknowledgment(
          bgTask,
          `Command exceeded ${waitMsBeforeAsync}ms wait budget and continues in background.`
        );
      }

      const cmdLower = normalized.command.toLowerCase();
      const isFlashCommand = /\b(upload|esptool|flash|avrdude|picotool|teensy|bossac)\b/i.test(cmdLower);
      let wasMonitorActive = false;
      let activePort = "";
      let resolvedBaud = 115200;

      if (isFlashCommand && !normalized.runInBackground) {
        const portMatch = normalized.command.match(/\b(COM\d+|\/dev\/tty[a-zA-Z0-9_-]+)/i);
        const config = getIDEConfig();
        const port = portMatch ? portMatch[1] : config.selectedPort;
        activePort = port || "";
        if (port) {
          wasMonitorActive = serialService.isActive(port);
          resolvedBaud = serialService.baud || 115200;
          if (wasMonitorActive) {
            console.log(`[ToolExecutor] Temporarily disconnecting serial monitor on ${port} for terminal command '${normalized.command}'...`);
            await serialService.disconnectForce();
            await new Promise((resolve) => setTimeout(resolve, 200));
          }
        }
      }

      if (!normalized.runInBackground) {
        try {
          const result = await terminalService.runCommand(
            normalized.command,
            resolvedCwd,
            normalized.timeoutMs,
            normalized.shell,
          );

          if (isFlashCommand && wasMonitorActive && activePort) {
            console.log(`[ToolExecutor] Reconnecting serial monitor on ${activePort}...`);
            await serialService.connect(activePort, resolvedBaud, 'ui-monitor');
          }

          const statusLine = result.success
            ? `Status: COMPLETED | Exit: 0`
            : `Status: FAILED | Exit: ${result.exitCode}`;

          const cleanOutput = cleanClixml(result.output) || '(no output)';
          const lines = cleanOutput.split(/\r?\n/);

          // Handle explicit output_mode parameters
          if (normalized.outputMode === 'exit_code_only') {
            return statusLine;
          }

          if (normalized.outputMode === 'tail') {
            const tailCount = parseIntegerArg(args, 'tail_limit', 'output_lines') || 30;
            const tailSlice = lines.slice(-tailCount).join('\n');
            return `${statusLine} | Tail (${Math.min(tailCount, lines.length)}/${lines.length} lines)\n\n${tailSlice}`;
          }

          if (normalized.outputMode === 'summary') {
            if (lines.length > 20) {
              const head = lines.slice(0, 10).join('\n');
              const tail = lines.slice(-10).join('\n');
              const omitted = lines.length - 20;
              return `${statusLine} | Summary: ${lines.length} lines (${(cleanOutput.length / 1024).toFixed(1)}KB)\n\n${head}\n\n... [${omitted} lines omitted] ...\n\n${tail}`;
            }
          }

          const LINE_THRESHOLD = 50;
          const CHAR_THRESHOLD = 8000;

          if (lines.length > LINE_THRESHOLD || cleanOutput.length > CHAR_THRESHOLD) {
            let logPath = "";
            try {
              const logsDir = await getActiveSessionLogsDir();
              const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
              const cmdSlug = normalized.command.slice(0, 20).replace(/[^a-zA-Z0-9_-]/g, "_");
              logPath = `${logsDir}/terminal_${cmdSlug}_${ts}.log`;
              await safeInvoke("create_directory", { path: logsDir }).catch(() => {});
              await safeInvoke("write_file", { path: logPath, content: cleanOutput });
            } catch (logErr) {
              console.warn("[ToolExecutor] Failed to write terminal log:", logErr);
            }

            const head = lines.slice(0, 15).join("\n");
            const tail = lines.slice(-15).join("\n");
            const omitted = lines.length - 30;
            const logRef = logPath ? `log: ${logPath}` : "session logs";
            return `${statusLine} | Lines: ${lines.length} (${(cleanOutput.length / 1024).toFixed(1)}KB)\n\n${head}\n\n... [${omitted > 0 ? omitted : 'several'} lines omitted; ${logRef}] ...\n\n${tail}`;
          }

          return `${statusLine}\n\n${cleanOutput}`;
        } catch (err: any) {
          if (isFlashCommand && wasMonitorActive && activePort) {
            console.log(`[ToolExecutor] Restoring serial monitor on ${activePort} after error...`);
            await serialService.connect(activePort, resolvedBaud, 'ui-monitor');
          }

          const msg = String(err?.message ?? err ?? 'Unknown error');
          return `Error: ${msg}`;
        }
      }

      const bgTask = await startTrackedTerminalJob(normalized, resolvedCwd);
      if (bgTask.status !== 'running') {
        return backgroundTaskManager.formatTaskStatus(bgTask);
      }
      return backgroundTaskManager.formatTaskAcknowledgment(
        bgTask,
        `Background terminal process started.`
      );
    }

    case 'read_terminal_output':
    case 'get_command_status':
    case 'get_async_command_status': {
      const rtJobId = requireArg(args, 'job_id') || requireArg(args, 'jobId') || requireArg(args, 'task_id') || requireArg(args, 'taskId');
      if (!rtJobId) return `Error: ${toolName} requires job_id.`;
      const waitSecs = parseIntegerArg(args, 'wait_seconds', 'waitSeconds', 'timeout_seconds', 'timeoutSeconds');
      const rtJob = waitSecs && waitSecs > 0
        ? await waitForTerminalJob(rtJobId, waitSecs * 1000)
        : terminalService.getJob(rtJobId);
      if (rtJob) return formatTerminalOutput(rtJob, args);

      // Fallback: check BackgroundTaskManager for async arduino_cli / compile / serial task IDs (task_*)
      let bgTask = backgroundTaskManager.getTask(rtJobId);
      if (bgTask) {
        if (bgTask.status === 'running' && waitSecs && waitSecs > 0) {
          const deadline = Date.now() + Math.min(waitSecs, 120) * 1000;
          while (bgTask && bgTask.status === 'running' && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 300));
            bgTask = backgroundTaskManager.getTask(rtJobId);
          }
        }
        return backgroundTaskManager.formatTaskStatus(bgTask || backgroundTaskManager.getTask(rtJobId)!);
      }
      return `Error: Terminal job '${rtJobId}' not found.`;
    }

    case 'send_terminal_input':
    case 'terminate_command': {
      const siJobId = requireArg(args, 'job_id') || requireArg(args, 'jobId') || requireArg(args, 'task_id') || requireArg(args, 'taskId');
      if (!siJobId) return 'Error: send_terminal_input requires job_id.';
      const siJob = terminalService.getJob(siJobId);
      if (!siJob) return `Error: Terminal job '${siJobId}' not found.`;

      if (toolName === 'terminate_command' || args?.terminate === true) {
        if (siJob.status !== 'running') return `Job '${siJobId}' is already ${siJob.status}.`;
        await terminalService.kill(siJob.terminalId);
        return `OK: Job '${siJobId}' terminated.`;
      }

      const input = requireArg(args, 'input') || requireArg(args, 'data') || '';
      if (!input) return 'Error: send_terminal_input requires non-empty input.';
      await terminalService.write(siJob.terminalId, input.endsWith('\n') ? input : `${input}\n`);

      const waitMs = parseIntegerArg(args, 'wait_ms', 'waitMs');
      if (waitMs && waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 10000)));
        const updatedJob = terminalService.getJob(siJobId);
        const latest = formatTerminalOutput(updatedJob || siJob, args);
        return `OK: Sent input to job '${siJobId}'.\n\n${latest}`;
      }

      return `OK: Sent input to job '${siJobId}'.`;
    }

    case 'read_global_terminal':
    case 'read_terminal_logs': {
      const tab = (requireArg(args, 'tab') || 'terminal').toLowerCase();
      const limit = parseIntegerArg(args, 'output_lines') || 50;
      
      let content = '';
      let header = `### Global Terminal Snapshot: ${tab.toUpperCase()}\n`;

      if (tab === 'serial') {
        const lines = serialService.getBufferedLines();
        content = lines.slice(-limit).join('\n');
        if (content.length === 0) content = "(No serial data in buffer)";
      } 
      else if (tab === 'output') {
        const logs = agentLogger.getLogs();
        const visible = logs.slice(-limit);
        content = visible.map(l => `[${l.timestamp.slice(11, 19)}] [${l.level}] [${l.category}] ${l.message}`).join('\n');
        if (content.length === 0) content = "(No output logs in buffer)";
      }
      else {
        const terminalId = terminalService.getActiveTerminalId();
        if (!terminalId) {
          content = "Error: No active terminal session found.";
        } else {
          const buffer = terminalService.getBuffer(terminalId);
          const lines = buffer.split('\n');
          content = lines.slice(-limit).join('\n');
          header += `Active Terminal ID: ${terminalId}\n`;
        }
      }

      return `${header}\n${content}`;
    }

    case 'manage_git': {
      const action = String(args?.action || "").toLowerCase();
      const resolvedPath = await resolveWorkspacePath(".");

      try {
        switch (action) {
          case "status": {
            const statusTree = await invoke<any>("git_status", { projectPath: resolvedPath });
            return JSON.stringify(statusTree, null, 2);
          }
          case "log": {
            let limit = args?.limit ? parseInt(args.limit, 10) : 5; 
            if (isNaN(limit) || limit > 10) limit = 5;
            const logs = await invoke<any>("git_log", { projectPath: resolvedPath, limit });
            const compactLogs = logs.map((l: any) => ({
              hash: l.hash.substring(0, 7),
              message: l.message.split('\n')[0],
              stats: l.stats,
            }));
            return JSON.stringify(compactLogs, null, 2);
          }
          case "diff": {
            const pathArg = args?.path;
            if (!pathArg) return "Error: manage_git 'diff' requires 'path'.";
            
            const revision = args?.revision || "HEAD";
            
            const rawDiff = (revision === "HEAD" || revision === "")
              ? await invoke<string>("git_diff", { projectPath: resolvedPath, filePath: pathArg })
              : await invoke<string>("git_diff_commits", { projectPath: resolvedPath, fromHash: revision, toHash: "HEAD", filePath: pathArg });
            
            if (!rawDiff || !rawDiff.trim()) return "(No changes)";
            const safePath = String(pathArg).slice(0, 15).replace(/[^a-zA-Z0-9_-]/g, "_");
            return await persistAndCapLog(rawDiff, {
              logPrefix: `git_diff_${safePath}`,
              instructionType: "Git diff output"
            });
          }
          case "restore": {
            const pathArg = args?.path;
            if (!pathArg) return "Error: manage_git 'restore' requires 'path'.";
            const resolvedFile = await resolveWorkspacePath(pathArg);
            await invoke("git_restore", { 
              projectPath: resolvedPath, 
              filePath: resolvedFile,
              revision: args?.revision || null 
            });
            return `OK: Restored ${pathArg} to ${args?.revision || "HEAD"}`;
          }
          default:
            return "Error: manage_git action must be status, log, diff, or restore.";
        }
      } catch (e: any) {
        return `Error running manage_git ${action}: ${e?.message || e}`;
      }
    }

    case 'git_clone': {
      const repoUrl = String(args?.url || '').trim();
      const folderName = String(args?.folderName || args?.path || '').trim();
      const gitSafety = validateGitCloneArgs(repoUrl, folderName || undefined);
      if (!gitSafety.valid) {
        return `Error: ${gitSafety.reason}`;
      }
      const targetDir = folderName ? await resolveWorkspacePath(folderName) : '';
      const resolvedRoot = await resolveWorkspacePath('.');
      const cloneCmd = targetDir
        ? `git clone "${repoUrl}" "${targetDir}"`
        : `git clone "${repoUrl}"`;
      const res = await terminalService.runCommand(cloneCmd, resolvedRoot, 120000);
      return formatShellOutput(res);
    }

    default:
      return `Error: Unknown terminal/git tool '${toolName}'.`;
  }
}
