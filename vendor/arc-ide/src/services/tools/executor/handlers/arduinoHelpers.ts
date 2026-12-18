import { safeInvoke, resolveWorkspacePath } from '../toolExecutorContext';

export interface CapLogOptions {
  lineThreshold?: number;
  charThreshold?: number;
  headLines?: number;
  tailLines?: number;
  logPrefix?: string;
  instructionType?: string;
}

export async function getActiveSessionLogsDir(): Promise<string> {
  const activeSessionId = typeof window !== 'undefined'
    ? ((window as any).__arcActiveSessionId__ || localStorage.getItem('arc-active-session-id') || (typeof process !== 'undefined' ? process.env?.ARC_ACTIVE_SESSION_ID : '') || '')
    : ((typeof process !== 'undefined' ? process.env?.ARC_ACTIVE_SESSION_ID : '') || '');

  if (activeSessionId) {
    try {
      const logsDir = await safeInvoke<string>('session_get_logs_dir', { sessionId: activeSessionId });
      if (logsDir) return logsDir.replace(/\\/g, '/');
    } catch {}
  }

  const activeRoot = (await resolveWorkspacePath(".")).replace(/\\/g, "/").replace(/\/$/, "");
  return `${activeRoot}/.arc/logs`;
}

export async function persistAndCapLog(
  rawOutput: string,
  options?: CapLogOptions
): Promise<string> {
  const lineThreshold = options?.lineThreshold ?? 50;
  const charThreshold = options?.charThreshold ?? 8000;
  const headCount = options?.headLines ?? 15;
  const tailCount = options?.tailLines ?? 15;
  const prefix = options?.logPrefix ?? "output";

  const lines = rawOutput.split(/\r?\n/);
  if (lines.length <= lineThreshold && rawOutput.length <= charThreshold) {
    return rawOutput;
  }

  let logPath = "";
  try {
    const logsDir = await getActiveSessionLogsDir();
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const safePrefix = prefix.slice(0, 25).replace(/[^a-zA-Z0-9_-]/g, "_");
    logPath = `${logsDir}/${safePrefix}_${ts}.log`;
    await safeInvoke("create_directory", { path: logsDir }).catch(() => {});
    await safeInvoke("write_file", { path: logPath, content: rawOutput });
  } catch (err) {
    console.warn("[ToolExecutor] Failed to write capped log:", err);
  }

  const head = lines.slice(0, headCount).join("\n");
  const tail = lines.slice(-tailCount).join("\n");
  const omitted = lines.length - (headCount + tailCount);
  const logRef = logPath ? `log: ${logPath}` : "session logs";
  return `Lines: ${lines.length} (${(rawOutput.length / 1024).toFixed(1)}KB)\n\n${head}\n\n... [${omitted > 0 ? omitted : 'several'} lines omitted; ${logRef}] ...\n\n${tail}`;
}

export function sanitizeOutputText(text: string, activeProjectRoot?: string): string {
  if (!text) return "";
  
  let clean = text.replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, "");
  
  if (activeProjectRoot) {
    const normRoot = activeProjectRoot.replace(/\\/g, '/');
    const escapedRoot = normRoot.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
    const rootRegex = new RegExp(escapedRoot, 'gi');
    clean = clean.replace(/\\/g, '/').replace(rootRegex, '[project_root]');
  }
  
  clean = clean.replace(/[a-zA-Z]:\/Users\/[a-zA-Z0-9_\.\-]+/gi, '[user_home]');
  return clean;
}

export function extractCompilerErrors(log: string, activeProjectRoot?: string): string[] {
  const errors: string[] = [];
  const lines = log.split(/\r?\n/);
  for (const line of lines) {
    const cleanLine = sanitizeOutputText(line, activeProjectRoot).trim();
    if (
      cleanLine.includes(': error:') || 
      cleanLine.includes('fatal error:') || 
      cleanLine.startsWith('Error:') || 
      cleanLine.includes('undefined reference to') ||
      cleanLine.includes('ld returned 1 exit status')
    ) {
      errors.push(cleanLine);
    }
  }
  return errors;
}

export interface WorkspaceInoEntry {
  absPath: string;
  relPath: string;
  name: string;
}

export async function listWorkspaceInoFiles(rootDir: string): Promise<WorkspaceInoEntry[]> {
  if (!rootDir) return [];
  const normRoot = rootDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const results: WorkspaceInoEntry[] = [];
  const seen = new Set<string>();

  const isExcludedPath = (normPath: string) =>
    normPath.includes('/build/') ||
    normPath.includes('/.arc/') ||
    normPath.includes('/node_modules/') ||
    normPath.includes('/.git/');

  try {
    const files = await safeInvoke<any[]>("list_files_parallel", {
      path: rootDir,
      maxDepth: 5,
      max_depth: 5,
    });
    for (const f of files || []) {
      if (f.is_dir) continue;
      const name = String(f.name || f.path?.split(/[/\\]/).pop() || '');
      if (!name.toLowerCase().endsWith('.ino')) continue;
      const absPath = String(f.path || `${normRoot}/${name}`).replace(/\\/g, '/');
      if (isExcludedPath(absPath)) continue;
      const relPath = absPath.toLowerCase().startsWith(normRoot.toLowerCase() + '/')
        ? absPath.slice(normRoot.length + 1)
        : name;
      const key = absPath.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        results.push({ absPath: f.path || absPath, relPath, name });
      }
    }
  } catch {}

  return results;
}

export async function resolveTargetSketchPathForTool(
  explicitPath: string,
  activeProjectRoot: string
): Promise<{ resolvedPath: string; error?: string }> {
  const { localADK } = await import('../../../local_adk');
  const trimmed = String(explicitPath || '').trim();
  const workspaceInos = await listWorkspaceInoFiles(activeProjectRoot);
  const availableListStr = workspaceInos.length > 0
    ? ` Available .ino files in workspace: [${workspaceInos.map(f => f.relPath).join(', ')}].`
    : '';

  if (!trimmed) {
    return {
      resolvedPath: '',
      error: `Missing required parameter 'path'. You must explicitly pass the target .ino sketch file path in 'path' (e.g. "esp_blink.ino" or "tests/sensor_test.ino").${availableListStr}`,
    };
  }

  const resolved = await resolveWorkspacePath(trimmed);
  const normTrimmed = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
  const isInoRequest = normTrimmed.toLowerCase().endsWith('.ino');

  if (isInoRequest) {
    if (resolved && (await localADK.fileExists(resolved))) {
      return { resolvedPath: resolved };
    }
    if (await localADK.fileExists(trimmed)) {
      return { resolvedPath: trimmed };
    }
    // Search workspace .ino files by relative suffix or basename
    const lowerReq = normTrimmed.toLowerCase();
    const reqBase = lowerReq.split('/').pop() || lowerReq;
    const suffixMatches = workspaceInos.filter(
      f => f.relPath.toLowerCase() === lowerReq || f.relPath.toLowerCase().endsWith('/' + lowerReq)
    );
    if (suffixMatches.length === 1) {
      return { resolvedPath: suffixMatches[0].absPath };
    }
    const baseMatches = workspaceInos.filter(f => f.name.toLowerCase() === reqBase);
    if (baseMatches.length === 1) {
      return { resolvedPath: baseMatches[0].absPath };
    }
    if (baseMatches.length > 1) {
      return {
        resolvedPath: '',
        error: `Ambiguous sketch filename '${trimmed}' matches multiple .ino files: [${baseMatches.map(f => f.relPath).join(', ')}]. Please pass the exact relative path in 'path'.`,
      };
    }
    return {
      resolvedPath: '',
      error: `Sketch .ino file does not exist at path: '${trimmed}'.${availableListStr}`,
    };
  }

  // Non-.ino path: check if '<resolved>.ino' exists first
  if (resolved && (await localADK.fileExists(`${resolved}.ino`))) {
    return { resolvedPath: `${resolved}.ino` };
  }
  if (await localADK.fileExists(`${trimmed}.ino`)) {
    return { resolvedPath: `${trimmed}.ino` };
  }

  // Otherwise treat as a directory path and inspect .ino files inside it
  const targetDir = (resolved && (await localADK.fileExists(resolved)))
    ? resolved
    : ((await localADK.fileExists(trimmed)) ? trimmed : '');

  if (targetDir) {
    const dirInos = await listWorkspaceInoFiles(targetDir);
    const directInos = dirInos.filter(f => !f.relPath.includes('/'));
    if (directInos.length === 1) {
      return { resolvedPath: directInos[0].absPath };
    }
    if (directInos.length > 1) {
      return {
        resolvedPath: '',
        error: `Folder '${trimmed}' contains multiple .ino files (${directInos.map(f => f.name).join(', ')}). Please pass the exact target .ino file path in 'path'.`,
      };
    }
    if (dirInos.length === 1) {
      return { resolvedPath: dirInos[0].absPath };
    }
    if (dirInos.length > 1) {
      return {
        resolvedPath: '',
        error: `Folder '${trimmed}' contains multiple .ino files (${dirInos.map(f => f.relPath).join(', ')}). Please pass the exact target .ino file path in 'path'.`,
      };
    }
  }

  // Also check if normTrimmed matches a single .ino stem in the workspace
  const stemMatches = workspaceInos.filter(
    f => f.name.replace(/\.ino$/i, '').toLowerCase() === normTrimmed.toLowerCase()
  );
  if (stemMatches.length === 1) {
    return { resolvedPath: stemMatches[0].absPath };
  }

  return {
    resolvedPath: '',
    error: `Sketch file or folder does not exist or contains no .ino file at path: '${trimmed}'.${availableListStr}`,
  };
}

/**
 * Ensures that a target .ino file resides in an isolated folder whose name matches the .ino stem
 * (`<sketchStem>/<sketchStem>.ino`) with no other conflicting `.ino` files, as required by `arduino-cli`.
 * If the .ino file's parent directory has a different name or contains multiple .ino files,
 * stages the target .ino and companion `.h`/`.cpp` files into `<parentDir>/build/<sketchStem>/`.
 */
export async function stageArduinoSketchFolderIfNeeded(inoOrDirPath: string): Promise<string> {
  if (!inoOrDirPath) return inoOrDirPath;
  const norm = inoOrDirPath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!norm.toLowerCase().endsWith('.ino')) {
    return inoOrDirPath;
  }

  const parts = norm.split('/');
  const fileName = parts.pop() || 'sketch.ino';
  const sketchStem = fileName.replace(/\.ino$/i, '');
  const parentDir = parts.join('/') || '.';
  const parentDirName = parts[parts.length - 1] || '';

  try {
    const entries = await safeInvoke<any[]>("list_directory", { path: parentDir }).catch(() => []);
    const siblingInos = Array.isArray(entries)
      ? entries.filter(e => {
          const n = String(e?.name || e?.path?.split(/[/\\]/).pop() || '');
          const isDir = Boolean(e?.is_dir || e?.type === 'directory' || e?.type === 'folder');
          return !isDir && n.toLowerCase().endsWith('.ino');
        })
      : [];

    // Already in a matching folder with no other .ino files
    if (
      parentDirName.toLowerCase() === sketchStem.toLowerCase() &&
      siblingInos.length <= 1
    ) {
      return parentDir;
    }

    const stagedDir = `${parentDir}/build/${sketchStem}`;
    await safeInvoke("create_directory", { path: stagedDir }).catch(() => {});

    const writeIfChanged = async (targetPath: string, content: string) => {
      try {
        const existing = await safeInvoke<string>("read_file", { path: targetPath });
        if (existing === content) return;
      } catch {}
      await safeInvoke("write_file", { path: targetPath, content });
    };

    const inoContent = await safeInvoke<string>("read_file", { path: inoOrDirPath });
    await writeIfChanged(`${stagedDir}/${sketchStem}.ino`, inoContent);

    // Sync companion .h/.hpp/.cpp/.c/.s/.S/.tcc files from parentDir (excluding any other .ino files)
    const companionRe = /\.(cpp|c|h|hpp|s|S|tcc)$/;
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        const name = String(entry?.name || entry?.path?.split(/[/\\]/).pop() || '');
        const isDir = Boolean(entry?.is_dir || entry?.type === 'directory' || entry?.type === 'folder');
        if (isDir || !companionRe.test(name)) continue;
        try {
          const content = await safeInvoke<string>("read_file", { path: `${parentDir}/${name}` });
          await writeIfChanged(`${stagedDir}/${name}`, content);
        } catch {}
      }
    }

    // Prune any stale .ino files inside stagedDir that don't match `${sketchStem}.ino`
    try {
      const stagedEntries = await safeInvoke<any[]>("list_directory", { path: stagedDir }).catch(() => []);
      if (Array.isArray(stagedEntries)) {
        for (const se of stagedEntries) {
          const n = String(se?.name || se?.path?.split(/[/\\]/).pop() || '');
          if (n.toLowerCase().endsWith('.ino') && n.toLowerCase() !== `${sketchStem}.ino`.toLowerCase()) {
            await safeInvoke("delete_file", { path: `${stagedDir}/${n}` }).catch(() => {});
          }
        }
      }
    } catch {}

    return stagedDir;
  } catch {
    return inoOrDirPath;
  }
}

export async function detectActiveSketchPath(activeProjectRoot: string): Promise<string> {
  if (!activeProjectRoot) return "";
  try {
    const inoFiles = await listWorkspaceInoFiles(activeProjectRoot);
    if (inoFiles.length > 0) {
      const folderName = activeProjectRoot.split(/[\\/]/).pop()?.toLowerCase();
      const bestMatch = inoFiles.find(
        (f) => folderName && f.name.toLowerCase().startsWith(folderName)
      );
      const selected = bestMatch || inoFiles[0];
      return selected.absPath;
    }
  } catch {}
  return "";
}

export async function detectBaudRateFromSketch(sketchPath: string): Promise<number | null> {
  if (!sketchPath) return null;
  try {
    const resolved = await resolveWorkspacePath(sketchPath);
    if (!resolved) return null;
    const content = await safeInvoke<string>("read_file", { path: resolved });
    const match = content.match(/Serial\.begin\s*\(\s*(\d+)\s*\)/);
    if (match && match[1]) {
      return parseInt(match[1], 10);
    }
  } catch {}
  return null;
}

export function getRememberedBaudRate(board?: string, port?: string): number | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const stored = window.localStorage.getItem('arc_baud_history');
      if (stored) {
        const history = JSON.parse(stored);
        if (board && history[board]) return Number(history[board]);
        if (port && history[port]) return Number(history[port]);
      }
    }
  } catch (e) {
    console.error('[BaudHistory] Failed to read baud history:', e);
  }
  return null;
}

export function rememberBaudRate(board?: string, port?: string, baud?: number): void {
  if (!baud) return;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const stored = window.localStorage.getItem('arc_baud_history') || '{}';
      const history = JSON.parse(stored);
      if (board) history[board] = baud;
      if (port) history[port] = baud;
      window.localStorage.setItem('arc_baud_history', JSON.stringify(history));
      console.log(`[BaudHistory] Remembered baud rate ${baud} for board: ${board}, port: ${port}`);
    }
  } catch (e) {
    console.error('[BaudHistory] Failed to save baud history:', e);
  }
}


