import { localADK } from '../../../local_adk';
import { parseCompileOutput } from '../../../../utils/compileOutputParser';
import { serialService } from '../../../SerialService';
import {
  safeInvoke,
  resolveWorkspacePath,
  requireArg,
  getIDEConfig,
  getRealNodeFs,
  flushIdeDirtyBuffersBeforeTool
} from '../toolExecutorContext';
import {
  resolveTargetSketchPathForTool,
  stageArduinoSketchFolderIfNeeded,
  sanitizeOutputText,
  extractCompilerErrors,
  persistAndCapLog
} from './arduinoHelpers';

let serialAutoCloseTimeout: ReturnType<typeof setTimeout> | null = null;

const ARDUINO_COMPILE_UPLOAD_TOOLS = new Set([
  'manage_arduino_sketch',
  'compile_sketch',
  'compile_arduino_sketch',
  'upload_arduino_sketch',
  'upload_sketch'
]);

export function canHandleArduinoCompileUploadTool(toolName: string): boolean {
  return ARDUINO_COMPILE_UPLOAD_TOOLS.has(toolName);
}

export async function handleArduinoCompileUploadTool(toolName: string, args: any): Promise<string> {
  switch (toolName) {
    case 'manage_arduino_sketch': {
      const action = String(args?.action || args?.command || args?.cmd || args?.args || "compile").toLowerCase();
      if (action === "upload") return await handleArduinoCompileUploadTool("upload_arduino_sketch", args);
      if (action === "export_bin" || action === "export_binaries" || action === "export") {
        return await handleArduinoCompileUploadTool("compile_arduino_sketch", { ...args, export_binaries: true });
      }
      if (action === "clean") {
        const rawPath =
          requireArg(args, "path") ||
          requireArg(args, "sketch") ||
          requireArg(args, "sketch_path") ||
          requireArg(args, "projectPath") ||
          requireArg(args, "sketchName");
        const activeProjectRoot = await resolveWorkspacePath(".");
        await flushIdeDirtyBuffersBeforeTool();
        const { resolvedPath, error: resolveErr } = await resolveTargetSketchPathForTool(rawPath, activeProjectRoot);
        if (!resolvedPath) {
          return JSON.stringify({
            status: "failed",
            success: false,
            action: "clean",
            error: resolveErr || "Missing required parameter 'path'. Specify the target .ino sketch path.",
          });
        }
        const cli = typeof process !== 'undefined' && process.platform === "win32" ? "arduino-cli.exe" : "arduino-cli";
        await localADK.runShellCommand(`${cli} cache clean`);
        let buildCleaned = false;
        let checkedBuildPath = "";
        const sketchDir = resolvedPath.toLowerCase().endsWith('.ino')
          ? resolvedPath.replace(/[\\/][^\\/]+$/, '')
          : resolvedPath;
        checkedBuildPath = `${sketchDir}/build`;
        if (await localADK.fileExists(checkedBuildPath)) {
          try {
            const { fs } = await getRealNodeFs();
            if (fs?.rmSync) {
              fs.rmSync(checkedBuildPath, { recursive: true, force: true });
              buildCleaned = true;
            }
          } catch {}
        }
        return JSON.stringify({
          status: "success",
          action: "clean",
          path: resolvedPath,
          cache_cleaned: true,
          build_folder_cleaned: buildCleaned,
          message: buildCleaned 
            ? `Arduino compilation cache and local build directory '${checkedBuildPath}' cleaned.` 
            : "Arduino compilation cache cleaned. (No local build/ directory was present)"
        });
      }
      return await handleArduinoCompileUploadTool("compile_arduino_sketch", args);
    }

    case 'compile_sketch':
    case 'compile_arduino_sketch': {
      const explicitPath =
        requireArg(args, "path") ||
        requireArg(args, "sketch") ||
        requireArg(args, "sketch_path") ||
        requireArg(args, "projectPath") ||
        requireArg(args, "sketchName") ||
        requireArg(args, "file_path") ||
        requireArg(args, "file");

      const config = getIDEConfig();
      const activeProjectRoot = await resolveWorkspacePath(".");

      await flushIdeDirtyBuffersBeforeTool();

      const { resolvedPath: projectPath, error: pathError } = await resolveTargetSketchPathForTool(
        explicitPath,
        activeProjectRoot
      );

      if (!projectPath) {
        return JSON.stringify({
          status: "failed",
          success: false,
          error: pathError || `Missing required parameter 'path'. Specify the target .ino file path to compile.`,
          log: `Error: ${pathError || "Missing required parameter 'path'."}`
        });
      }
        
      const board = requireArg(args, "board") || requireArg(args, "fqbn") || config.selectedBoardFQBN || config.selectedBoard;
      
      if (!board) {
        return JSON.stringify({
          status: "failed",
          success: false,
          error: `compile_sketch requires 'board' (FQBN, e.g. "esp32:esp32:esp32") or a selected board in the IDE. Sketch: '${projectPath}'`,
          log: `Error: Missing board FQBN.`
        });
      }

      if (typeof window !== 'undefined' && (window as any).__runCompilerProcess) {
        const runRes = await (window as any).__runCompilerProcess('verify', false, {
          sketch: projectPath,
          board,
          initiator: 'ai',
          hidePopup: true,
        });
        const friendlyBoard = runRes.success
          ? (runRes.boardName || runRes.board || config.selectedBoard || board)
          : (runRes.boardName || board);

        const flashData = runRes.flash ? {
          used: Number(runRes.flash.used || 0),
          total: Number(runRes.flash.total || runRes.flash.max || 0),
          max: Number(runRes.flash.max || runRes.flash.total || 0),
          percent: Number(runRes.flash.percent ?? (runRes.flash.max ? Math.round((runRes.flash.used / runRes.flash.max) * 100) : 0)),
          formatted: `${runRes.flash.used} / ${runRes.flash.max || runRes.flash.total} bytes (${runRes.flash.percent ?? 0}%)`
        } : undefined;
        const ramData = runRes.ram ? {
          used: Number(runRes.ram.used || 0),
          total: Number(runRes.ram.total || runRes.ram.max || 0),
          max: Number(runRes.ram.max || runRes.ram.total || 0),
          percent: Number(runRes.ram.percent ?? (runRes.ram.max ? Math.round((runRes.ram.used / runRes.ram.max) * 100) : 0)),
          formatted: `${runRes.ram.used} / ${runRes.ram.max || runRes.ram.total} bytes (${runRes.ram.percent ?? 0}%)`
        } : undefined;

        let cleanCompilerLog = runRes.log || runRes.error || (runRes.success ? "Compilation successful." : "Compilation failed.");
        if (typeof cleanCompilerLog === 'string') {
          const lines = cleanCompilerLog.split('\n');
          const filtered = lines.filter((l: string) => !l.startsWith('[SYSTEM] Device connected:') && !l.startsWith('[PORT] Selected:'));
          cleanCompilerLog = filtered.length > 0 ? filtered.join('\n').trim() : (runRes.success ? "Compilation successful." : "Compilation failed.");
          if (cleanCompilerLog.length > 4000) {
            cleanCompilerLog = cleanCompilerLog.slice(-4000);
          }
        }

        const isExportAction = Boolean(args?.export_binaries || args?.export_bin || args?.exportBinaries || args?.action === 'export_bin' || args?.action === 'export_binaries' || args?.action === 'export');
        let exportedBinaries: Array<{ file: string; path: string; size_bytes?: number }> = [];
        if (runRes.success && isExportAction) {
          try {
            const sketchDir = projectPath.endsWith('.ino') ? projectPath.replace(/[\\/\\][^\\/\\]+$/, '') : projectPath;
            const targetBuildDir = args?.output_dir || `${sketchDir}/build`;
            const resolvedBuildDir = await resolveWorkspacePath(targetBuildDir);
            const { fs } = await getRealNodeFs();
            if (fs?.readdirSync && fs?.statSync) {
              const findBins = (dir: string) => {
                if (!fs.existsSync(dir)) return;
                const entries = fs.readdirSync(dir, { withFileTypes: true });
                for (const e of entries) {
                  const full = `${dir}/${e.name}`.replace(/\\\\/g, '/');
                  if (e.isDirectory()) {
                    findBins(full);
                  } else if (/\.(bin|hex|elf|uf2)$/i.test(e.name)) {
                    try {
                      const stat = fs.statSync(full);
                      exportedBinaries.push({ file: e.name, path: full, size_bytes: stat.size });
                    } catch {
                      exportedBinaries.push({ file: e.name, path: full });
                    }
                  }
                }
              };
              findBins(resolvedBuildDir);
            }
          } catch {}
        }

        const responseObj: any = {
          status: runRes.success ? "success" : "failed",
          success: runRes.success,
          path: projectPath,
          board: friendlyBoard,
          boardName: friendlyBoard,
          fqbn: runRes.fqbn || board,
          duration: runRes.duration,
          flash: flashData,
          ram: ramData,
          log: cleanCompilerLog,
          ...(exportedBinaries.length > 0 ? { exported_binaries: exportedBinaries } : {})
        };
        return JSON.stringify(responseObj);
      }
      
      try {
        const sketchCode = await localADK.readFile(projectPath);
        if (sketchCode) {
          const LibDetector = await import('../../../library_detector');
          const res = await LibDetector.detectMissingLibraries(sketchCode, board);
          for (const lib of res.missingLibraries) {
            console.log(`[ToolExecutor] Pre-compile auto-installing missing library: ${lib.libraryName}`);
            await LibDetector.installLibrary(lib.libraryName, lib.header);
          }
        }
      } catch (e) {
        console.warn('[ToolExecutor] Library pre-flight check:', e);
      }

      const exportBinaries = Boolean(args?.export_binaries || args?.export_bin || args?.exportBinaries || args?.action === 'export_bin' || args?.action === 'export_binaries');
      const cleanBuild = Boolean(args?.clean_build || args?.clean || args?.cleanBuild);

      const stagedCompileTarget = await stageArduinoSketchFolderIfNeeded(projectPath);
      const startTime = Date.now();
      const result = await localADK.compile(stagedCompileTarget, board, { exportBinaries, outputDir: args?.output_dir, clean: cleanBuild });
      const duration = Date.now() - startTime;

      const stats = parseCompileOutput(result.log);
      const cleanLog = sanitizeOutputText(result.log, activeProjectRoot);
      if (typeof window !== 'undefined') {
        try {
          window.dispatchEvent(new CustomEvent('compiler-progress-update', {
            detail: {
              active: true,
              operation: 'verify',
              stage: result.success ? 'success' : 'error',
              board: board || 'Arduino Board',
              port: args?.port,
              sketchName: projectPath.split(/[/\\]/).pop() || 'sketch.ino',
              elapsedSeconds: Math.floor(duration / 1000),
              progressPercent: result.success ? 100 : 50,
              currentStep: result.success ? 'Compilation Successful' : 'Compilation Failed',
              durationMs: duration,
              errorSummary: !result.success ? cleanLog.slice(0, 200) : undefined,
              flashStats: stats?.flash,
              ramStats: stats?.ram,
            }
          }));
        } catch {}
      }
      
      const responseObj: any = {
        status: result.success ? "success" : "failed",
        success: result.success,
        path: projectPath,
        board: board,
        duration: duration,
      };

      if (result.success) {
        if (stats) {
          responseObj.flash = {
            used: stats.flash.used,
            max: stats.flash.max,
            total: stats.flash.max,
            percent: stats.flash.percent,
            formatted: stats.flash.formatted,
          };
          responseObj.ram = {
            used: stats.ram.used,
            max: stats.ram.max,
            total: stats.ram.max,
            percent: stats.ram.percent,
            formatted: stats.ram.formatted,
          };
          responseObj.summary = `Memory: Flash ${stats.flash.formatted} (${stats.flash.percent}%), RAM ${stats.ram.formatted} (${stats.ram.percent}%)`;
        }
        responseObj.log = responseObj.summary ? `${responseObj.summary}. Compilation successful.` : "Compilation successful";
      } else {
        responseObj.errors = extractCompilerErrors(result.log, activeProjectRoot);
        const boardSlug = String(board || "sketch").slice(0, 15).replace(/[^a-zA-Z0-9_-]/g, "_");
        responseObj.log = await persistAndCapLog(cleanLog, {
          logPrefix: `compile_err_${boardSlug}`,
          instructionType: "Compiler log"
        });
      }

      return JSON.stringify(responseObj);
    }

    case 'upload_arduino_sketch':
    case 'upload_sketch': {
      const config = getIDEConfig();
      const explicitPath =
        requireArg(args, "path") ||
        requireArg(args, "sketch") ||
        requireArg(args, "sketch_path") ||
        requireArg(args, "projectPath") ||
        requireArg(args, "sketchName") ||
        requireArg(args, "file_path") ||
        requireArg(args, "file");

      const activeProjectRoot = await resolveWorkspacePath(".");

      await flushIdeDirtyBuffersBeforeTool();

      const { resolvedPath: projectPath, error: pathError } = await resolveTargetSketchPathForTool(
        explicitPath,
        activeProjectRoot
      );

      if (!projectPath) {
        return JSON.stringify({
          status: "failed",
          success: false,
          error: pathError || `Missing required parameter 'path'. Specify the target .ino file path to upload.`,
          log: `Error: ${pathError || "Missing required parameter 'path'."}`
        });
      }

      const board = requireArg(args, "board") || requireArg(args, "fqbn") || config.selectedBoardFQBN || config.selectedBoard;
      let port = requireArg(args, "port");

      try {
        const { arcBleClient } = await import('../../../ble/arc-ble-client');
        if (arcBleClient.getIsConnected()) {
          const bleDev = arcBleClient.getConnectedDevice();
          if (bleDev) {
            port = `ble://${bleDev.name}`;
          }
        }
      } catch {}

      if (!port) {
        port = config.selectedPort;
      }

      if (!port) {
        try {
          const spPorts = await localADK.listPorts();
          const valid = spPorts.filter(p => !p.isBluetooth);
          if (valid.length === 1) {
            port = valid[0].path;
          }
        } catch {}
      }
      
      if (!projectPath || !board || (!port && !(typeof window !== 'undefined' && (window as any).__runCompilerProcess))) {
        return `Error: upload_arduino_sketch missing required parameters:
- Sketch: ${projectPath ? 'OK' : 'MISSING (Specify target .ino file in path)'}
- Board: ${board ? 'OK' : 'MISSING (Select a board or specify fqbn)'}
- Port: ${port ? 'OK' : 'MISSING (Select a port or specify port)'}`;
      }

      if (typeof window !== 'undefined' && (window as any).__runCompilerProcess) {
        const explicitPort = requireArg(args, "port");
        const runRes = await (window as any).__runCompilerProcess('upload', false, {
          sketch: projectPath,
          board,
          ...(explicitPort ? { port: explicitPort } : (port ? { port } : {})),
          initiator: 'ai',
          hidePopup: true,
        });

        const friendlyBoard = runRes.boardName || runRes.board || config.selectedBoard || board;
        const flashData = runRes.flash ? {
          used: Number(runRes.flash.used || 0),
          total: Number(runRes.flash.total || runRes.flash.max || 0),
          max: Number(runRes.flash.max || runRes.flash.total || 0),
          percent: Number(runRes.flash.percent ?? (runRes.flash.max ? Math.round((runRes.flash.used / runRes.flash.max) * 100) : 0)),
          formatted: `${runRes.flash.used} / ${runRes.flash.max || runRes.flash.total} bytes (${runRes.flash.percent ?? 0}%)`
        } : undefined;
        const ramData = runRes.ram ? {
          used: Number(runRes.ram.used || 0),
          total: Number(runRes.ram.total || runRes.ram.max || 0),
          max: Number(runRes.ram.max || runRes.ram.total || 0),
          percent: Number(runRes.ram.percent ?? (runRes.ram.max ? Math.round((runRes.ram.used / runRes.ram.max) * 100) : 0)),
          formatted: `${runRes.ram.used} / ${runRes.ram.max || runRes.ram.total} bytes (${runRes.ram.percent ?? 0}%)`
        } : undefined;

        const responseObj: any = {
          status: runRes.success ? "success" : "failed",
          success: runRes.success,
          path: projectPath,
          board: friendlyBoard,
          boardName: friendlyBoard,
          fqbn: runRes.fqbn || board,
          port: runRes.port || port,
          duration: runRes.duration,
          flash: flashData,
          ram: ramData,
          log: runRes.log || runRes.error || (runRes.success ? `Uploaded successfully to ${runRes.port || port}.` : `Upload failed to ${runRes.port || port}.`)
        };
        return JSON.stringify(responseObj);
      }
      
      if (serialAutoCloseTimeout) {
        clearTimeout(serialAutoCloseTimeout);
        serialAutoCloseTimeout = null;
      }

      try {
        const sketchCode = await localADK.readFile(projectPath);
        if (sketchCode) {
          const LibDetector = await import('../../../library_detector');
          const res = await LibDetector.detectMissingLibraries(sketchCode, board);
          for (const lib of res.missingLibraries) {
            console.log(`[ToolExecutor] Pre-upload auto-installing missing library: ${lib.libraryName}`);
            await LibDetector.installLibrary(lib.libraryName, lib.header);
          }
        }
      } catch (e) {
        console.warn('[ToolExecutor] Library pre-flight check:', e);
      }

      const stagedUploadTarget = await stageArduinoSketchFolderIfNeeded(projectPath);
      const startTime = Date.now();
      const wasMonitorActive = serialService.isActive(port);
      const resolvedBaud = serialService.baud || 115200;
      if (wasMonitorActive) {
        console.log(`[ToolExecutor] Temporarily disconnecting serial monitor on ${port} for upload...`);
        await serialService.disconnectForce();
        await new Promise((resolve) => setTimeout(resolve, 200));
      }

      const result = await localADK.upload(stagedUploadTarget, board, port);
      const duration = Date.now() - startTime;

      if (wasMonitorActive) {
        console.log(`[ToolExecutor] Reconnecting serial monitor on ${port}...`);
        await serialService.connect(port, resolvedBaud, 'ui-monitor');
      }

      const stats = parseCompileOutput(result.log);
      const cleanLog = sanitizeOutputText(result.log, activeProjectRoot);
      if (typeof window !== 'undefined') {
        try {
          window.dispatchEvent(new CustomEvent('compiler-progress-update', {
            detail: {
              active: true,
              operation: 'verify',
              stage: result.success ? 'success' : 'error',
              board: board || 'Arduino Board',
              port: args?.port,
              sketchName: projectPath.split(/[/\\]/).pop() || 'sketch.ino',
              elapsedSeconds: Math.floor(duration / 1000),
              progressPercent: result.success ? 100 : 50,
              currentStep: result.success ? 'Compilation Successful' : 'Compilation Failed',
              durationMs: duration,
              errorSummary: !result.success ? cleanLog.slice(0, 200) : undefined,
              flashStats: stats?.flash,
              ramStats: stats?.ram,
            }
          }));
        } catch {}
      }
      
      const responseObj: any = {
        status: result.success ? "success" : "failed",
        success: result.success,
        board: board,
        port: port,
        duration: duration,
      };

      if (result.success) {
        if (stats) {
          responseObj.flash = {
            used: stats.flash.used,
            max: stats.flash.max,
            total: stats.flash.max,
            percent: stats.flash.percent,
            formatted: stats.flash.formatted,
          };
          responseObj.ram = {
            used: stats.ram.used,
            max: stats.ram.max,
            total: stats.ram.max,
            percent: stats.ram.percent,
            formatted: stats.ram.formatted,
          };
          responseObj.summary = `Memory: Flash ${stats.flash.formatted} (${stats.flash.percent}%), RAM ${stats.ram.formatted} (${stats.ram.percent}%)`;
        }
        responseObj.log = responseObj.summary ? `${responseObj.summary}. Upload successful.` : "Upload successful";
      } else {
        responseObj.errors = extractCompilerErrors(result.log, activeProjectRoot);
        const boardSlug = String(board || "sketch").slice(0, 15).replace(/[^a-zA-Z0-9_-]/g, "_");
        responseObj.log = await persistAndCapLog(cleanLog, {
          logPrefix: `upload_err_${boardSlug}`,
          instructionType: "Upload log"
        });
      }

      return JSON.stringify(responseObj);
    }

    default:
      return `Error: Unknown Arduino compile/upload tool '${toolName}'.`;
  }
}
