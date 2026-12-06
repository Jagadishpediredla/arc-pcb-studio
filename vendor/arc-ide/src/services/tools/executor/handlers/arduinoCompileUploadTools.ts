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
import { mergePersistedBoardOptions } from '../../../arduino/boardConfigSync';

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
            const isWin = typeof navigator !== 'undefined'
              ? /win/i.test(navigator.platform || navigator.userAgent)
              : (typeof process !== 'undefined' && process.platform === 'win32');
            const rmCmd = isWin
              ? `rmdir /S /Q "${checkedBuildPath.replace(/\//g, '\\')}"`
              : `rm -rf "${checkedBuildPath}"`;
            await localADK.runShellCommand(rmCmd);
            buildCleaned = !(await localADK.fileExists(checkedBuildPath));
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
        
      const rawBoard = requireArg(args, "board") || requireArg(args, "fqbn") || config.selectedBoardFQBN || config.selectedBoard;
      const board = rawBoard ? mergePersistedBoardOptions(rawBoard, true, 'manage_arduino_sketch') : '';
      
      if (!board) {
        return JSON.stringify({
          status: "failed",
          success: false,
          error: `compile_sketch requires 'board' (FQBN, e.g. "esp32:esp32:esp32") or a selected board in the IDE. Sketch: '${projectPath}'`,
          log: `Error: Missing board FQBN.`
        });
      }

      if (typeof window !== 'undefined' && (window as any).__runCompilerProcess) {
        if (args?.clean_build || args?.clean || args?.cleanBuild) {
          try {
            const cleanSketchDir = projectPath.toLowerCase().endsWith('.ino')
              ? projectPath.replace(/[\\/][^\\/]+$/, '')
              : projectPath;
            // Wipe SuperCache + per-FQBN build cache via native Tauri command so clean_build never hits stale cache
            await safeInvoke('clean_build_cache', {
              projectPath: cleanSketchDir,
              fqbn: board || undefined,
              cleanGlobal: false,
            }).catch(() => {});
            const buildDirToClear = `${cleanSketchDir}/build`;
            if (await localADK.fileExists(buildDirToClear)) {
              const isWin = typeof navigator !== 'undefined'
                ? /win/i.test(navigator.platform || navigator.userAgent)
                : (typeof process !== 'undefined' && process.platform === 'win32');
              const rmCmd = isWin
                ? `powershell -NoProfile -Command "Remove-Item -LiteralPath '${buildDirToClear.replace(/'/g, "''")}' -Recurse -Force -ErrorAction SilentlyContinue"`
                : `rm -rf "${buildDirToClear}"`;
              await localADK.runShellCommand(rmCmd);
            }
          } catch {}
        }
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
        let exportDirResolved = '';
        if (runRes.success && isExportAction) {
          try {
            const sketchDir = projectPath.endsWith('.ino') ? projectPath.replace(/[\\/][^\\/]+$/, '') : projectPath;
            const rawOutputDir = args?.output_dir ? String(args.output_dir).trim() : '';
            const targetBuildDir = rawOutputDir || `${sketchDir}/build`;
            exportDirResolved = (await resolveWorkspacePath(targetBuildDir)).replace(/\\/g, '/');

            const fqbnBaseParts = String(runRes.fqbn || board || '').split(':').slice(0, 3).filter(Boolean);
            const fqbnUnderscorePrefix = fqbnBaseParts.length === 3 ? fqbnBaseParts.join('_').toLowerCase() : '';
            const fqbnDotPrefix = fqbnBaseParts.length === 3 ? fqbnBaseParts.join('.').toLowerCase() : '';

            const pickBestBuildSubdir = async (dirPath: string): Promise<string> => {
              try {
                const topEntries = await safeInvoke<Array<{ name: string; isDir?: boolean; is_dir?: boolean; modifiedAt?: number }>>('list_directory', { path: dirPath });
                if (!Array.isArray(topEntries) || topEntries.length === 0) return dirPath;
                const dirs = topEntries.filter(e => Boolean(e.isDir ?? e.is_dir) && e.name && !e.name.startsWith('.'));
                if (dirs.length === 0) return dirPath;
                const matching = (fqbnUnderscorePrefix || fqbnDotPrefix)
                  ? dirs.filter(d => {
                      const lower = d.name.toLowerCase();
                      return (fqbnUnderscorePrefix && lower.startsWith(fqbnUnderscorePrefix))
                        || (fqbnDotPrefix && lower.startsWith(fqbnDotPrefix));
                    })
                  : [];
                const pool = matching.length > 0 ? matching : dirs;
                pool.sort((a, b) => Number(b.modifiedAt || 0) - Number(a.modifiedAt || 0));
                return `${dirPath}/${pool[0].name}`;
              } catch {
                return dirPath;
              }
            };

            const collectBinaries = async (dirPath: string, preferNewestSubdir = false): Promise<Array<{ file: string; path: string; size_bytes?: number }>> => {
              const found: Array<{ file: string; path: string; size_bytes?: number }> = [];
              if (!dirPath) return found;
              const scanDir = preferNewestSubdir ? await pickBestBuildSubdir(dirPath) : dirPath;
              try {
                const entries = await safeInvoke<Array<{ name: string; path: string; is_dir?: boolean; size?: number }>>('list_files_parallel', {
                  path: scanDir,
                  maxDepth: 5,
                  max_depth: 5
                });
                if (Array.isArray(entries)) {
                  const seen = new Set<string>();
                  for (const e of entries) {
                    if (!e.is_dir && /\.(bin|hex|elf|uf2|map)$/i.test(e.name || '')) {
                      const key = e.name.toLowerCase();
                      if (seen.has(key)) continue;
                      seen.add(key);
                      found.push({
                        file: e.name,
                        path: String(e.path || `${scanDir}/${e.name}`).replace(/\\/g, '/'),
                        ...(typeof e.size === 'number' ? { size_bytes: e.size } : {})
                      });
                    }
                  }
                }
              } catch {}
              return found;
            };

            const sourceDir = String(runRes.buildDir || `${sketchDir}/build`).replace(/\\/g, '/');
            let sourceBins = await collectBinaries(sourceDir, true);
            if (sourceBins.length === 0 && sourceDir !== `${sketchDir}/build`) {
              sourceBins = await collectBinaries(`${sketchDir}/build`, true);
            }
            if (sourceBins.length === 0) {
              // Run explicit export-binaries pass if SuperCache skipped emitting binaries into staging build dir
              const stagedTarget = await stageArduinoSketchFolderIfNeeded(projectPath);
              await localADK.compile(stagedTarget, runRes.fqbn || board, {
                exportBinaries: true,
                outputDir: exportDirResolved,
                clean: false
              });
              sourceBins = await collectBinaries(exportDirResolved);
            } else if (rawOutputDir && exportDirResolved.toLowerCase() !== sourceDir.toLowerCase()) {
              await safeInvoke('create_directory', { path: exportDirResolved }).catch(() => {});
              const copied: Array<{ file: string; path: string; size_bytes?: number }> = [];
              const isWin = typeof navigator !== 'undefined' ? /win/i.test(navigator.platform || navigator.userAgent) : (typeof process !== 'undefined' && process.platform === 'win32');
              if (isWin && sourceBins.length > 0) {
                const destDirWin = exportDirResolved.replace(/\//g, '\\');
                const psLines = [
                  `New-Item -ItemType Directory -Force -Path '${destDirWin.replace(/'/g, "''")}' | Out-Null`,
                  ...sourceBins.map(b => {
                    const srcWin = b.path.replace(/\//g, '\\').replace(/'/g, "''");
                    const dstWin = `${destDirWin}\\${b.file}`.replace(/'/g, "''");
                    return `Copy-Item -LiteralPath '${srcWin}' -Destination '${dstWin}' -Force`;
                  })
                ];
                const cpRes = await localADK.runShellCommand(psLines.join('; '));
                if (cpRes.success) {
                  for (const b of sourceBins) {
                    copied.push({ file: b.file, path: `${exportDirResolved}/${b.file}`, size_bytes: b.size_bytes });
                  }
                }
              } else {
                for (const b of sourceBins) {
                  const destPath = `${exportDirResolved}/${b.file}`;
                  const cpRes = await localADK.runShellCommand(`cp -f "${b.path}" "${destPath}"`);
                  if (cpRes.success) {
                    copied.push({ file: b.file, path: destPath, size_bytes: b.size_bytes });
                  }
                }
              }
              sourceBins = copied.length > 0 ? copied : sourceBins;
            }
            exportedBinaries = sourceBins;
          } catch (exportErr) {
            console.warn('[ToolExecutor] export_bin binary collection warning:', exportErr);
          }
        }

        const isCacheHit = /0ms instant rebuild|SuperCache|Cached binary ready/i.test(cleanCompilerLog);
        const appBinEntry = exportedBinaries.find(b => /\.ino\.bin$/i.test(b.file));
        const responseObj: any = {
          status: runRes.success ? "success" : "failed",
          success: runRes.success,
          path: projectPath,
          board: friendlyBoard,
          boardName: friendlyBoard,
          fqbn: runRes.fqbn || board,
          duration: runRes.duration,
          cache_hit: isCacheHit,
          flash: flashData,
          ...(flashData ? { flash_footprint_bytes: flashData.used } : {}),
          ...(appBinEntry?.size_bytes ? { app_image_bytes: appBinEntry.size_bytes } : {}),
          ram: ramData,
          log: cleanCompilerLog,
          ...(isExportAction ? { output_dir: exportDirResolved || runRes.buildDir, exported_binaries: exportedBinaries } : {})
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

      const rawUploadBoard = requireArg(args, "board") || requireArg(args, "fqbn") || config.selectedBoardFQBN || config.selectedBoard;
      const board = rawUploadBoard ? mergePersistedBoardOptions(rawUploadBoard, true, 'manage_arduino_sketch') : '';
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
