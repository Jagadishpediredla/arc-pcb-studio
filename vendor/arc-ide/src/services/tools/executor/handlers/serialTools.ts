import { localADK } from '../../../local_adk';
import { serialService, normalizePortPath, portsMatch } from '../../../SerialService';
import { backgroundTaskManager } from '../../../backgroundTaskManager';
import { usbpBridge } from '../../../adk/usbp_bridge';
import {
  safeInvoke,
  resolveWorkspacePath,
  requireArg,
  getIDEConfig
} from '../toolExecutorContext';
import {
  getActiveSessionLogsDir,
  detectActiveSketchPath,
  detectBaudRateFromSketch,
  getRememberedBaudRate,
  rememberBaudRate
} from './arduinoHelpers';
import { getNativeUsbDiagnosticHint } from '../../../arduino/boardConfigSync';

const AGENT_SERIAL_CONSUMER = 'agent-serial-tool';
const serialAutoCloseTimers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelAutoCloseForPort(port: string): void {
  const key = normalizePortPath(port);
  const existing = serialAutoCloseTimers.get(key);
  if (existing) {
    clearTimeout(existing);
    serialAutoCloseTimers.delete(key);
  }
}

function scheduleAutoCloseForPort(port: string, delayMs: number): void {
  const key = normalizePortPath(port);
  cancelAutoCloseForPort(key);
  const timer = setTimeout(async () => {
    serialAutoCloseTimers.delete(key);
    if (serialService.isFileLoggingActive(key)) return;
    console.log(`[ToolExecutor] Auto-releasing agent serial lease on ${key}...`);
    await serialService.disconnect(AGENT_SERIAL_CONSUMER, key);
  }, delayMs);
  serialAutoCloseTimers.set(key, timer);
}

async function waitForSerialWindow(
  port: string,
  snapshotIndex: number,
  durationMs: number,
  stopPattern: string,
  signal?: AbortSignal,
  currentTask?: any
): Promise<string[]> {
  const alreadyMatched = () => {
    if (!stopPattern) return false;
    return serialService.getLinesAfter(snapshotIndex, port).some(l => l.includes(stopPattern));
  };
  if (signal?.aborted || alreadyMatched()) {
    return serialService.getLinesAfter(snapshotIndex, port);
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    let sub: { dispose: () => void } | null = null;
    let progressInterval: ReturnType<typeof setInterval> | null = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (sub) { try { sub.dispose(); } catch {} }
      if (progressInterval) clearInterval(progressInterval);
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (signal) signal.removeEventListener('abort', finish);
      resolve();
    };

    if (signal) {
      signal.addEventListener('abort', finish, { once: true });
    }

    if (stopPattern) {
      sub = serialService.subscribeLines(port, (line) => {
        if (line.includes(stopPattern)) {
          finish();
        }
      });
    }

    if (currentTask) {
      progressInterval = setInterval(() => {
        const currentLines = serialService.getLinesAfter(snapshotIndex, port);
        currentTask.output = currentLines.join('\n');
      }, 1000);
    }

    deadlineTimer = setTimeout(finish, durationMs);
  });

  return serialService.getLinesAfter(snapshotIndex, port);
}

const SERIAL_TOOLS = new Set([
  'manage_serial'
]);

export function canHandleSerialTool(toolName: string): boolean {
  return SERIAL_TOOLS.has(toolName);
}

export async function handleSerialTool(toolName: string, args: any, execOptions?: { signal?: AbortSignal }): Promise<string> {
  if (toolName !== 'manage_serial') {
    return `Error: Unknown serial tool '${toolName}'.`;
  }

  // Per-port auto-close timers are cancelled after resolving target port.

  let action = String(args?.action || args?.command || args?.cmd || args?.args || "").toLowerCase();
  if (action === "open" || action === "start" || action === "connect") action = "read";
  
  if (action === "list" || action === "ports" || action === "list_ports" || action === "scan") {
    const ports = await localADK.listPorts();
    let activeBlePort = null;
    let bleName = '';
    try {
      const { arcBleClient } = await import('../../../ble/arc-ble-client');
      const bleDev = arcBleClient.getConnectedDevice();
      if (bleDev && arcBleClient.getIsConnected()) {
        activeBlePort = `ble://${bleDev.name}`;
        bleName = bleDev.name;
      }
    } catch {}

    const portLines = [];
    if (activeBlePort) {
      portLines.push(`- ${activeBlePort}: ARC Wireless Bluetooth Bridge (${bleName}) [Status: Connected]`);
    }
    if (ports && ports.length > 0) {
      ports.forEach(p => {
        const vid = String(p.vendorId || '').toLowerCase().replace(/^0x/, '');
        const pid = String(p.productId || '').toLowerCase().replace(/^0x/, '');
        let usbNote = '';
        if (vid === '303a' && pid === '4001') {
          usbNote = ' | Note: Espressif TinyUSB OTG CDC (running USB-OTG firmware; flashing over this port requires BOOT+RESET or UploadMode matching active USBMode)';
        } else if (vid === '303a' && pid === '1001') {
          usbNote = ' | Note: Espressif Hardware USB-Serial/JTAG (enable CDCOnBoot=cdc via manage_arduino_board set_config for Serial output)';
        }
        portLines.push(`- ${p.path}: ${p.manufacturer || 'Serial Device'}${p.vendorId ? ` [VID:${p.vendorId} PID:${p.productId}]` : ''}${usbNote}`);
      });
    }

    if (portLines.length === 0) {
      return "No physical hardware or wireless serial ports detected. Connect your ESP32 via USB or pair via Wireless BLE.";
    }
    const activeTasks = backgroundTaskManager.listTasks("running").filter(t => t.taskType === 'hardware_serial');
    const taskNote = activeTasks.length > 0
      ? `\n\nActive Background Serial Tasks (${activeTasks.length}): ${activeTasks.map(t => `${t.taskId} (${t.port || 'auto'})`).join(', ')}`
      : '';
    return `Available Serial Ports (${portLines.length}):\n` + portLines.join('\n') + taskNote;
  }

  if (action === "status" || action === "task_status") {
    const taskId = requireArg(args, "task_id") || requireArg(args, "taskId");
    if (!taskId) return "Error: manage_serial action='status' requires task_id.";
    const task = backgroundTaskManager.getTask(taskId);
    if (!task) return `Error: Serial task '${taskId}' not found.`;
    return backgroundTaskManager.formatTaskStatus(task);
  }

  if (action === "kill" || action === "task_kill" || action === "cancel") {
    const taskId = requireArg(args, "task_id") || requireArg(args, "taskId");
    if (!taskId || taskId.toLowerCase() === 'all') {
      const running = backgroundTaskManager.listTasks("running").filter(t => t.taskType === 'hardware_serial');
      if (running.length === 0) {
        return "Notice: No running hardware serial background tasks to cancel.";
      }
      let killed = 0;
      for (const t of running) {
        if (backgroundTaskManager.killTask(t.taskId)) killed++;
      }
      return `OK: Cancelled ${killed} running hardware serial task(s): ${running.map(t => t.taskId).join(', ')}.`;
    }
    const ok = backgroundTaskManager.killTask(taskId);
    return ok ? `OK: Serial task '${taskId}' cancelled.` : `Notice: Task '${taskId}' was not running or not found.`;
  }

  if (action === "list_tasks" || action === "tasks") {
    const tasks = backgroundTaskManager.listTasks().filter(t => t.taskType === 'hardware_serial');
    if (tasks.length === 0) return "No hardware serial background tasks found.";
    return `Hardware Serial Background Tasks (${tasks.length}):\n\n` + tasks.map(t => {
      const dur = ((t.durationMs || (Date.now() - t.startTime)) / 1000).toFixed(1);
      return `• [${t.status.toUpperCase()}] ID: ${t.taskId} | Port: ${t.port || 'auto'} | Elapsed: ${dur}s\n  Desc: ${t.description}${t.logFile ? `\n  Log: ${t.logFile}` : ''}`;
    }).join('\n\n');
  }

  if (!action || (action !== "read" && action !== "write" && action !== "write_read" && action !== "start_logging" && action !== "stop_logging")) {
    return "Error: manage_serial 'action' must be 'list', 'read', 'write', 'write_read', 'start_logging', 'stop_logging', 'status', 'kill', or 'list_tasks'.";
  }

  let resolvedPort = requireArg(args, "port");
  let autoPortLabel = "";
  if (!resolvedPort) {
    try {
      const stored = localStorage.getItem('arc-ide-project-config');
      if (stored) {
        const cfg = JSON.parse(stored);
        if (cfg.selectedPort) {
          resolvedPort = cfg.selectedPort;
          autoPortLabel = ` [Selected Port: ${resolvedPort}]`;
        }
      }
    } catch {}
  }
  if (!resolvedPort) {
    try {
      const { arcBleClient } = await import('../../../ble/arc-ble-client');
      const bleDev = arcBleClient.getConnectedDevice();
      if (bleDev && arcBleClient.getIsConnected()) {
        resolvedPort = `ble://${bleDev.name}`;
        autoPortLabel = ` [Auto: Wireless BLE ${resolvedPort}]`;
      }
    } catch {}
  }
  if (!resolvedPort) {
    // Fast path: check live SerialService discovery cache first (avoids 1-3s shell spawn latency)
    const cachedPorts = serialService.getCachedPorts().filter(p => p.path && !p.path.startsWith('ble://'));
    if (cachedPorts.length === 1) {
      resolvedPort = cachedPorts[0].path;
      autoPortLabel = ` [Auto: ${resolvedPort}]`;
    } else if (cachedPorts.length >= 2) {
      const list = cachedPorts.map(p => `${p.path} (${p.board || p.manufacturer || 'Serial Device'})`).join(', ');
      return `Error: Multiple devices connected. Specify 'port'. Detected: [${list}]`;
    }
  }
  if (!resolvedPort) {
    let detectedPortsRaw = "";
    try {
      const res = await localADK.runShellCommand(
        typeof process !== 'undefined' && process.platform === "win32"
          ? "arduino-cli.exe board list --format json"
          : "arduino-cli board list --format json"
      );
      detectedPortsRaw = res.stdout;
    } catch {}

    let hardwarePorts: Array<{ port: string; name: string }> = [];
    try {
      if (detectedPortsRaw) {
        const parsed = JSON.parse(detectedPortsRaw);
        const list = parsed.detected_ports || parsed || [];
        hardwarePorts = list
          .filter((item: any) => {
            const p = item.port || item;
            const proto = (p.protocol || p.protocol_label || "").toLowerCase();
            return proto.includes("serial") || proto.includes("usb");
          })
          .map((item: any) => {
            const p = item.port || item;
            return {
              port: p.address || p.port || "",
              name: p.label || item.matching_boards?.[0]?.name || "Serial Device",
            };
          })
          .filter((p: any) => Boolean(p.port));
      }
    } catch {}

    if (hardwarePorts.length === 0) {
      try {
        const spPorts = await localADK.listPorts();
        const usbPorts = spPorts.filter(p => !p.isBluetooth && (/usb/i.test(p.manufacturer || '') || /usb/i.test(p.path || '')));
        if (usbPorts.length > 0) {
          hardwarePorts = usbPorts.map(p => ({ port: p.path, name: p.manufacturer || 'Serial Device' }));
        } else if (spPorts.length > 0) {
          hardwarePorts = spPorts.filter(p => !p.isBluetooth).map(p => ({ port: p.path, name: p.manufacturer || 'Serial Device' }));
        }
      } catch {}
    }

    if (hardwarePorts.length === 0) {
      return "Error: No hardware devices detected. Connect a device and retry.";
    }
    if (hardwarePorts.length >= 2) {
      const list = hardwarePorts.map((p) => `${p.port} (${p.name})`).join(", ");
      return `Error: Multiple devices connected. Specify 'port'. Detected: [${list}]`;
    }
    resolvedPort = hardwarePorts[0].port;
    autoPortLabel = ` [Auto: ${resolvedPort}]`;
  }

  cancelAutoCloseForPort(resolvedPort);
  const wasAlreadyOpen = localADK.isMonitorActive(resolvedPort);

  let resolvedBaud = args?.baud_rate ? Number(args.baud_rate) : (args?.baudRate ? Number(args.baudRate) : (args?.baud ? Number(args.baud) : 0));
  if (isNaN(resolvedBaud)) resolvedBaud = 0;

  let autoBaudLabel = "";
  if (!resolvedBaud) {
    if (wasAlreadyOpen) {
      resolvedBaud = serialService.getSessionBaud(resolvedPort) || serialService.baud || 115200;
      autoBaudLabel = ` [Baud: ${resolvedBaud} - from active session]`;
    } else {
      const config = getIDEConfig();
      const board = args?.board || args?.fqbn || config.selectedBoardFQBN || config.selectedBoard;
      
      const remembered = getRememberedBaudRate(board, resolvedPort);
      
      let detectedFromSketch: number | null = null;
      let projectPath = "";
      const activeProjectRoot = await resolveWorkspacePath(".");
      const rawPath = args?.sketch || args?.sketch_path || args?.projectPath || args?.path || config.activeFile;
      if (rawPath) {
        const resolved = await resolveWorkspacePath(rawPath);
        if (await localADK.fileExists(resolved)) {
          projectPath = resolved;
        }
      }
      if (!projectPath) {
        projectPath = await detectActiveSketchPath(activeProjectRoot);
      }
      if (projectPath) {
        detectedFromSketch = await detectBaudRateFromSketch(projectPath);
      }

      if (remembered) {
        resolvedBaud = remembered;
        autoBaudLabel = ` [Baud: ${resolvedBaud} - remembered]`;
      } else if (detectedFromSketch) {
        resolvedBaud = detectedFromSketch;
        autoBaudLabel = ` [Baud: ${resolvedBaud} - detected from sketch]`;
      } else {
        const boardLower = String(board || "").toLowerCase();
        if (boardLower.includes("esp32") || boardLower.includes("esp8266") || boardLower.includes("s3") || boardLower.includes("c3")) {
          resolvedBaud = 115200;
          autoBaudLabel = ` [Baud: 115200 - auto-detected ESP board]`;
        } else {
          resolvedBaud = 115200;
          autoBaudLabel = ` [Baud: 115200 - default]`;
        }
      }
    }
  }

  if (resolvedBaud) {
    const config = getIDEConfig();
    const board = args?.board || args?.fqbn || config.selectedBoardFQBN || config.selectedBoard;
    rememberBaudRate(board, resolvedPort, resolvedBaud);
  }

  if (action === "write") {
    const rawData = args?.data ?? args?.value ?? args?.payload;
    if (rawData === null || rawData === undefined || String(rawData).trim() === "") {
      return "Error: manage_serial write requires 'data' (string or number).";
    }
    const dataStr = String(rawData);

    const conn = await serialService.connect(resolvedPort, resolvedBaud, AGENT_SERIAL_CONSUMER);
    if (!conn.success) {
      return `Error: ${conn.error || `Failed to open ${resolvedPort}. Check connection.`}`;
    }

    const ok = await usbpBridge.sendRaw(resolvedPort, dataStr, "ai");

    if (!wasAlreadyOpen && !args?.keep_open) {
      scheduleAutoCloseForPort(resolvedPort, 8000);
    }

    return ok
      ? `OK: Sent to ${resolvedPort}${autoPortLabel}${autoBaudLabel} -> '${dataStr}' (\\n appended by driver)`
      : `Error: Failed to send to ${resolvedPort}. Port may have disconnected.`;
  }

  const persistAndFormatSerialCapture = async (
    rawLines: string[],
    metaPrefix: string,
    emptyMessage: string
  ): Promise<string> => {
    // Strip ANSI escape sequences by default unless strip_ansi: false is requested, and deduplicate
    const stripAnsi = args?.strip_ansi !== false;
    const allLines: string[] = [];
    const usbpFrames: Record<string, string> = {};
    let idfLogCount = 0;
    let usbpFrameCount = 0;
    for (let i = 0; i < rawLines.length; i++) {
      let line = rawLines[i];
      if (stripAnsi) {
        line = line.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\[[0-9;]+m/g, '');
      }
      line = line.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
      if (!line.trim() && allLines.length === 0) continue;
      if (i > 0 && rawLines[i] === rawLines[i - 1]) continue;
      allLines.push(line);
      const trimmedLine = line.trim();
      const usbpMatch = trimmedLine.match(/^>([A-Za-z0-9_.-]+):(.*)$/);
      if (usbpMatch) {
        usbpFrames[usbpMatch[1]] = usbpMatch[2].trim();
        usbpFrameCount++;
      } else if (/^[IWEVD]\s*\(\d+\)\s+[^:]+:/.test(trimmedLine)) {
        idfLogCount++;
      }
    }
    const streamType = allLines.length === 0
      ? 'empty'
      : (usbpFrameCount > 0 && idfLogCount > 0
          ? 'mixed'
          : usbpFrameCount > 0
            ? 'usbp_frames'
            : idfLogCount > 0
              ? 'esp_idf_log'
              : 'raw_text');

    const totalCount = allLines.length;
    if (totalCount === 0) {
      return `${metaPrefix}]\n${emptyMessage}`;
    }

    let captureFilePath = "";
    try {
      const logsDir = await getActiveSessionLogsDir();
      const requestedFile = typeof args?.file === "string" && args.file.trim() ? args.file.trim() : "";
      const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const safePort = resolvedPort.replace(/[^a-zA-Z0-9_-]/g, "_");
      captureFilePath = requestedFile
        ? (await resolveWorkspacePath(requestedFile)).replace(/\\/g, "/")
        : `${logsDir}/serial_${safePort}_${ts}.log`;

      const payload = allLines.join("\n") + "\n";
      await safeInvoke("create_directory", { path: logsDir }).catch(() => {});
      await safeInvoke("write_file", { path: captureFilePath, content: payload });
    } catch (persistErr) {
      console.warn("[ToolExecutor] Failed to persist serial capture to session logs:", persistErr);
    }

    const fileTag = captureFilePath ? ` | Log: ${captureFilePath}` : "";
    const usbpSummary = usbpFrameCount > 0 ? ` | USBP: ${JSON.stringify(usbpFrames)}` : '';
    const header = `${metaPrefix} | Lines: ${totalCount} | Stream: ${streamType}${usbpSummary}${fileTag}]`;

    if (totalCount <= 12) {
      return `${header}\n${allLines.join("\n")}`;
    }

    const head = allLines.slice(0, 6).join("\n");
    const tail = allLines.slice(-6).join("\n");
    const omitted = totalCount - 12;
    return `${header}\n${head}\n... [${omitted} lines omitted; log: ${captureFilePath}] ...\n${tail}`;
  };

  if (action === "start_logging") {
    if (!localADK.isMonitorActive(resolvedPort)) {
      const opened = await localADK.startMonitor(resolvedPort, resolvedBaud);
      if (!opened) return `Error: Failed to open ${resolvedPort}. Check connection.`;
    }
    const logsDir = await getActiveSessionLogsDir();
    const requestedFile = typeof args?.file === "string" && args.file.trim() ? args.file.trim() : "";
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const safePort = resolvedPort.replace(/[^a-zA-Z0-9_-]/g, "_");
    const logPath = requestedFile
      ? (await resolveWorkspacePath(requestedFile)).replace(/\\/g, "/")
      : `${logsDir}/continuous_${safePort}_${ts}.log`;

    await serialService.startFileLogging(resolvedPort, logPath);

    const logTask = backgroundTaskManager.createTask({
      taskType: "hardware_serial",
      description: `Continuous background logging on ${resolvedPort} @ ${resolvedBaud}`,
      port: resolvedPort,
      baud: resolvedBaud,
      logFile: logPath,
      metadata: { loggingAction: "continuous" }
    });

    return `OK | action:start_logging | Task ID: ${logTask.taskId} | port:${resolvedPort}${autoPortLabel} | baud:${resolvedBaud}${autoBaudLabel} | file:${logPath} | status:streaming_active`;
  }

  if (action === "stop_logging") {
    const logResult = await serialService.stopFileLogging(resolvedPort);
    if (!logResult) {
      return `INFO: No active file logging was running on ${resolvedPort}.`;
    }

    const activeTasks = backgroundTaskManager.listTasks("running").filter(t => t.taskType === "hardware_serial" && portsMatch(t.port, resolvedPort));
    for (const t of activeTasks) {
      backgroundTaskManager.completeTask(t.taskId, `Continuous logging concluded. Total lines: ${logResult.totalLines}. File: ${logResult.filePath}`);
    }

    const content = await localADK.readFile(logResult.filePath);
    const lines = content.split('\n').filter(l => l.trim().length > 0);
    const count = lines.length;
    let preview = "";
    if (count <= 10) {
      preview = lines.join('\n');
    } else {
      const head = lines.slice(0, 5).join('\n');
      const tail = lines.slice(-5).join('\n');
      const omitted = count - 10;
      preview = `${head}\n... [${omitted} lines omitted; log: ${logResult.filePath}] ...\n${tail}`;
    }
    return `OK | action:stop_logging | port:${resolvedPort} | lines:${count} | file:${logResult.filePath}\n${preview}`;
  }

  if (action === "read") {
    const DEFAULT_DURATION_MS = 5000;
    const MAX_DURATION_MS = 600000;

    const isBackground = Boolean(args?.is_background ?? args?.run_in_background ?? args?.isBackground ?? false);
    const rawWaitMs = args?.wait_ms_before_async ?? args?.wait_ms;
    const hasWaitMs = typeof rawWaitMs === "number" || typeof rawWaitMs === "string";
    const waitMs = hasWaitMs ? Math.max(0, Number(rawWaitMs)) : (isBackground ? 0 : -1);

    const defaultDelay = 0;
    const delayMs = args?.delay_ms !== undefined ? Math.max(0, Number(args.delay_ms)) : defaultDelay;
    const durationMs = Math.max(100, Math.min(Number(args?.duration_ms ?? args?.timeout_ms ?? DEFAULT_DURATION_MS), MAX_DURATION_MS));

    const doCapture = async (signal?: AbortSignal, currentTask?: any) => {
      const conn = await serialService.connect(resolvedPort, resolvedBaud, AGENT_SERIAL_CONSUMER);
      if (!conn.success) {
        throw new Error(conn.error || `Failed to open ${resolvedPort}. Check connection.`);
      }

      if (delayMs > 0 && !signal?.aborted) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, delayMs);
          const onAbort = () => { clearTimeout(t); resolve(); };
          signal?.addEventListener('abort', onAbort, { once: true });
        });
      }
      if (signal?.aborted) throw new Error("Serial capture cancelled.");

      // Non-destructive monotonic cursor read with event-driven stop_pattern resolution.
      const snapshotIndex = serialService.getReadCursor(resolvedPort);
      const stopPattern = args?.stop_pattern ? String(args.stop_pattern).trim() : '';
      const windowLines = await waitForSerialWindow(
        resolvedPort,
        snapshotIndex,
        durationMs,
        stopPattern,
        signal,
        currentTask
      );

      if (!wasAlreadyOpen && !serialService.isFileLoggingActive(resolvedPort) && !args?.keep_open) {
        scheduleAutoCloseForPort(resolvedPort, 15000);
      }

      const metaPrefix = `[Port: ${resolvedPort}${autoPortLabel} | Baud: ${resolvedBaud}${autoBaudLabel} | Window: ${durationMs}ms (delay: ${delayMs}ms)`;
      const ideCfg = getIDEConfig();
      const usbHint = windowLines.length === 0
        ? getNativeUsbDiagnosticHint(args?.board || args?.fqbn || ideCfg.selectedBoardFQBN)
        : null;
      const emptyMsg = usbHint
        ? `(No serial data captured in this window)\n${usbHint}`
        : "(No serial data captured in this window)";
      return await persistAndFormatSerialCapture(
        windowLines,
        metaPrefix,
        emptyMsg
      );
    };

    if (isBackground || waitMs >= 0) {
      const logsDir = await getActiveSessionLogsDir();
      const safePort = resolvedPort.replace(/[^a-zA-Z0-9_-]/g, "_");
      const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const targetLog = typeof args?.file === "string" && args.file.trim()
        ? (await resolveWorkspacePath(args.file.trim())).replace(/\\/g, "/")
        : `${logsDir}/serial_${safePort}_${ts}.log`;

      const outcome = await backgroundTaskManager.executeWithWait(
        {
          taskType: "hardware_serial",
          description: `Serial data capture on ${resolvedPort} @ ${resolvedBaud} (${durationMs}ms)`,
          port: resolvedPort,
          baud: resolvedBaud,
          logFile: targetLog,
          waitMsBeforeAsync: waitMs,
          isBackground: isBackground
        },
        async (task, signal) => doCapture(signal, task)
      );

      if (outcome.isAsync) {
        return backgroundTaskManager.formatTaskAcknowledgment(
          outcome.task,
          `Serial monitor capture (${durationMs}ms) running in background.`
        );
      }
      return outcome.result || "(Serial capture completed)";
    }

    return await doCapture(execOptions?.signal);
  }

  if (action === "write_read") {
    const rawData = args?.data ?? args?.value ?? args?.payload;
    if (rawData === null || rawData === undefined || String(rawData).trim() === "") {
      return "Error: manage_serial write_read requires 'data' (the command to send).";
    }
    const dataStr = String(rawData);
    const DEFAULT_DURATION_MS = 3000;
    const MAX_DURATION_MS = 30000;

    const durationMs = Math.max(100, Math.min(Number(args?.duration_ms ?? args?.timeout_ms ?? DEFAULT_DURATION_MS), MAX_DURATION_MS));
    const isBackground = Boolean(args?.is_background ?? args?.run_in_background ?? args?.isBackground ?? false);
    const rawWaitMs = args?.wait_ms_before_async ?? args?.wait_ms;
    const hasWaitMs = typeof rawWaitMs === "number" || typeof rawWaitMs === "string";
    const waitMs = hasWaitMs ? Math.max(0, Number(rawWaitMs)) : (isBackground ? 0 : -1);

    const doWriteRead = async (signal?: AbortSignal, currentTask?: any) => {
      const conn = await serialService.connect(resolvedPort, resolvedBaud, AGENT_SERIAL_CONSUMER);
      if (!conn.success) {
        throw new Error(conn.error || `Failed to open ${resolvedPort}. Check connection.`);
      }

      // Capture monotonic cursor right before transmitting without wiping other consumers' buffers.
      const snapshotIndex = serialService.getReadCursor(resolvedPort);

      const ok = await usbpBridge.sendRaw(resolvedPort, dataStr, "ai");
      if (!ok) {
        if (!wasAlreadyOpen) await serialService.disconnect(AGENT_SERIAL_CONSUMER, resolvedPort);
        throw new Error(`Failed to send '${dataStr}' to ${resolvedPort}. Port may have disconnected.`);
      }

      const stopPattern = args?.stop_pattern ? String(args.stop_pattern).trim() : '';
      const responseLines = await waitForSerialWindow(
        resolvedPort,
        snapshotIndex,
        durationMs,
        stopPattern,
        signal,
        currentTask
      );

      if (!wasAlreadyOpen && !serialService.isFileLoggingActive(resolvedPort) && !args?.keep_open) {
        scheduleAutoCloseForPort(resolvedPort, 15000);
      }

      const metaPrefix = `[Port: ${resolvedPort}${autoPortLabel} | Baud: ${resolvedBaud}${autoBaudLabel} | Sent: '${dataStr}' | Window: ${durationMs}ms`;
      return await persistAndFormatSerialCapture(
        responseLines,
        metaPrefix,
        `(No response received in ${durationMs}ms)`
      );
    };

    if (isBackground || waitMs >= 0) {
      const outcome = await backgroundTaskManager.executeWithWait(
        {
          taskType: "hardware_serial",
          description: `Serial write_read on ${resolvedPort} @ ${resolvedBaud}: '${dataStr}'`,
          port: resolvedPort,
          baud: resolvedBaud,
          command: dataStr,
          waitMsBeforeAsync: waitMs,
          isBackground: isBackground
        },
        async (task, signal) => doWriteRead(signal, task)
      );

      if (outcome.isAsync) {
        return backgroundTaskManager.formatTaskAcknowledgment(
          outcome.task,
          `Serial write_read command sent; response capture running in background.`
        );
      }
      return outcome.result || "(write_read completed)";
    }

    return await doWriteRead(execOptions?.signal);
  }

  return "Error: manage_serial action must be 'list', 'read', 'write', 'write_read', 'start_logging', 'stop_logging', 'status', 'kill', or 'list_tasks'.";
}
