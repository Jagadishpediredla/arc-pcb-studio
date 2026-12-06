import { invoke } from '@tauri-apps/api/core';
import { localADK } from '../../local_adk';
import { artifactManager } from '../../ArtifactManager';
import { useFileZustandStore } from '../../../store/FileStore';

export async function flushIdeDirtyBuffersBeforeTool(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arc-flush-editor-buffer'));
    }
    if (typeof useFileZustandStore?.getState?.().saveAllDirty === 'function') {
      await useFileZustandStore.getState().saveAllDirty();
    }
  } catch (err) {
    console.warn('[tool_executor] Failed to flush dirty buffers before file tool:', err);
  }
}

export async function getRealNodeFs() {
  if (typeof process !== 'undefined') {
    if (typeof (process as any).getBuiltinModule === 'function') {
      try {
        const fs = (process as any).getBuiltinModule('fs');
        const path = (process as any).getBuiltinModule('path');
        if (fs && path) return { fs, path };
      } catch {}
    }
    if ((process as any).mainModule?.require) {
      try {
        const fs = (process as any).mainModule.require('fs');
        const path = (process as any).mainModule.require('path');
        if (fs && path) return { fs, path };
      } catch {}
    }
  }
  try {
    const req = (globalThis as any).require;
    if (typeof req === 'function') return { fs: req('fs'), path: req('path') };
    throw new Error('require unavailable');
  } catch {
    const mod = await import('node:module');
    const createReq = (mod as any).createRequire || (mod as any).default?.createRequire;
    if (typeof createReq === 'function') {
      const req = createReq(process.cwd());
      return { fs: req('fs'), path: req('path') };
    }
    throw new Error('Node fs could not be resolved');
  }
}

export async function safeInvoke<T>(cmd: string, args?: Record<string, any>): Promise<T> {
  const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
  if (hasTauri) {
    return await invoke<T>(cmd, args);
  }

  // Headless Node / Vitest / Web runtime fallback
  if (typeof process !== 'undefined' && process.versions?.node) {
    const { fs, path } = await getRealNodeFs();

    if (cmd === 'read_file_smart') {
      const filePath = args?.path || '';
      if (!fs.existsSync(filePath)) {
        throw new Error(`File '${filePath}' not found`);
      }
      const raw = fs.readFileSync(filePath, 'utf8');
      const lines = raw.split(/\r?\n/);
      const total_lines = lines.length;
      if (args?.outline) {
        const outlineItems: string[] = [];
        lines.forEach((line, idx) => {
          const trimmed = line.trim();
          if (/^#+\s+/.test(trimmed)) {
            outlineItems.push(`  [heading] ${trimmed} (line ${idx + 1})`);
          } else if (/^(?:export\s+)?(?:async\s+)?function\s+(\w+)/.test(trimmed) || /^(?:void|int|bool|float|double|String|uint\w+_t)\s+(\w+)\s*\(/.test(trimmed)) {
            outlineItems.push(`  [function] ${trimmed.split('{')[0].trim()} (line ${idx + 1})`);
          } else if (/^(?:export\s+)?(?:class|struct|interface|enum)\s+(\w+)/.test(trimmed)) {
            outlineItems.push(`  [type] ${trimmed.split('{')[0].trim()} (line ${idx + 1})`);
          }
        });
        const outlineContent = outlineItems.length > 0
          ? `=== STRUCTURAL OUTLINE ===\n${outlineItems.join('\n')}\n==========================\n\n[SUGGESTION: TARGETED READ]: Structural outline displayed (${total_lines} lines total). Use read_file with 'start_line' and 'end_line' to inspect specific details.`
          : `[File: ${filePath} | ${total_lines} lines]\nNo structural symbols/headings found for outline.`;
        return {
          content: outlineContent,
          total_lines,
          range: null
        } as unknown as T;
      }

      const start = args?.start_line ? Math.max(1, args.start_line) : 1;
      const end = args?.end_line ? Math.min(total_lines, args.end_line) : total_lines;
      const sliced = (args?.start_line || args?.end_line) ? lines.slice(start - 1, end).join('\n') : raw;
      return {
        content: sliced,
        total_lines,
        range: (args?.start_line || args?.end_line) ? [start, end] : null
      } as unknown as T;
    }

    if (cmd === 'read_file') {
      const filePath = args?.path || '';
      if (!fs.existsSync(filePath)) {
        throw new Error(`File '${filePath}' not found`);
      }
      return fs.readFileSync(filePath, 'utf8') as unknown as T;
    }

    if (cmd === 'write_file') {
      const filePath = args?.path || '';
      const dir = path.dirname(filePath);
      if (dir && !fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(filePath, args?.content || '', 'utf8');
      return 'File written successfully' as unknown as T;
    }

    if (cmd === 'delete_file') {
      const filePath = args?.path || '';
      if (filePath && fs.existsSync(filePath)) {
        fs.rmSync(filePath, { recursive: true, force: true });
      }
      return 'File deleted successfully' as unknown as T;
    }

    if (cmd === 'edit_file') {
      const filePath = args?.path || '';
      if (!fs.existsSync(filePath)) {
        throw new Error(`File '${filePath}' not found`);
      }
      let content = fs.readFileSync(filePath, 'utf8');
      const edits = args?.edits || [];
      for (const edit of edits) {
        if (edit.replace_all) {
          content = content.split(edit.old_str).join(edit.new_str);
        } else {
          content = content.replace(edit.old_str, edit.new_str);
        }
      }
      fs.writeFileSync(filePath, content, 'utf8');
      return `Successfully applied ${edits.length} edits` as unknown as T;
    }

    if (cmd === 'list_files_parallel' || cmd === 'list_directory' || cmd === 'list_files_recursive') {
      const dirPath = args?.path || '.';
      if (!fs.existsSync(dirPath)) {
        throw new Error(`Directory '${dirPath}' does not exist`);
      }
      const stat = fs.statSync(dirPath);
      if (!stat.isDirectory()) {
        throw new Error(`Path '${dirPath}' is a file, not a directory`);
      }
      const maxDepth = typeof args?.max_depth === 'number' ? args.max_depth : (args?.recursive ? 5 : 1);
      const entries: Array<{ name: string; is_dir: boolean; size: number; extension: string; path: string }> = [];

      function walkDir(current: string, currentDepth: number) {
        if (currentDepth > maxDepth) return;
        let dirents: any[] = [];
        try {
          dirents = fs.readdirSync(current, { withFileTypes: true });
        } catch { return; }

        for (const d of dirents) {
          if (d.name.startsWith('.') && d.name !== '.') continue;
          if (['node_modules', '.git', 'dist', 'build', '.tauri', '.pnpm'].includes(d.name)) continue;
          const full = path.join(current, d.name);
          const isDir = d.isDirectory();
          let size = 0;
          try {
            if (!isDir) size = fs.statSync(full).size;
          } catch {}
          entries.push({
            name: d.name,
            is_dir: isDir,
            size,
            extension: isDir ? '' : path.extname(d.name).replace(/^\./, ''),
            path: full.replace(/\\/g, '/')
          });
          if (isDir && currentDepth < maxDepth) {
            walkDir(full, currentDepth + 1);
          }
        }
      }

      walkDir(dirPath, 1);
      return entries as unknown as T;
    }

    if (cmd === 'get_file_read_metadata') {
      const filePath = args?.path || '';
      const exists = fs.existsSync(filePath);
      if (!exists) {
        return { exists: false, is_dir: false, size_bytes: 0, extension: '' } as unknown as T;
      }
      const stat = fs.statSync(filePath);
      return {
        exists: true,
        is_dir: stat.isDirectory(),
        size_bytes: stat.size,
        extension: path.extname(filePath).replace(/^\./, ''),
        modified_ms: stat.mtimeMs
      } as unknown as T;
    }

    if (cmd === 'get_file_outline') {
      const filePath = args?.path || '';
      if (!fs.existsSync(filePath)) {
        throw new Error(`File '${filePath}' not found`);
      }
      const raw = fs.readFileSync(filePath, 'utf8');
      const lines = raw.split(/\r?\n/);
      const outline: string[] = [];
      const SYMBOL_REGEX = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:class|function|interface|type|enum|struct|union|void|int|bool|const|let|var|def)\s+([A-Za-z0-9_$]+)/;
      const ARDUINO_FN_REGEX = /^(?:void|int|bool|long|float|double|char|uint\d+_t)\s+([A-Za-z0-9_$]+)\s*\([^)]*\)\s*\{?/;
      const PYTHON_DEF_REGEX = /^\s*(?:async\s+)?def\s+([A-Za-z0-9_]+)\s*\([^)]*\)\s*:/;
      const PYTHON_CLASS_REGEX = /^\s*class\s+([A-Za-z0-9_]+)/;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('#')) continue;

        const match = line.match(SYMBOL_REGEX) || line.match(ARDUINO_FN_REGEX) || line.match(PYTHON_DEF_REGEX) || line.match(PYTHON_CLASS_REGEX);
        if (match) {
          outline.push(`Line ${i + 1}: ${trimmed.replace(/\{$/, '').trim()}`);
        }
      }

      if (outline.length === 0) {
        return `File '${filePath}' (${lines.length} lines): No high-level class, function, or interface symbols detected.` as unknown as T;
      }
      return `File Outline for '${filePath}' (${outline.length} symbols, ${lines.length} lines total):\n` + outline.join('\n') as unknown as T;
    }

    if (cmd === 'create_directory') {
      const dirPath = args?.path || '';
      if (dirPath && !fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }
      return true as unknown as T;
    }

    if (cmd === 'session_get_logs_dir' || cmd === 'session_get_upload_dir' || cmd === 'session_get_scratch_dir' || cmd === 'session_get_artifacts_dir') {
      const sessId = args?.sessionId || (typeof process !== 'undefined' ? process.env?.ARC_ACTIVE_SESSION_ID : '') || 'default_session';
      const homedir = process.env.USERPROFILE || process.env.HOME || '.';
      const sessRoot = path.join(homedir, '.arc', 'sessions', sessId);
      const sub = cmd === 'session_get_logs_dir' ? 'logs' 
                : cmd === 'session_get_upload_dir' ? 'user_uploaded'
                : cmd === 'session_get_scratch_dir' ? 'scratch'
                : 'chat_artifacts';
      const targetDir = path.join(sessRoot, sub);
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      return targetDir.replace(/\\/g, '/') as unknown as T;
    }

    if (cmd === 'session_provision') {
      const sessId = args?.sessionId || (typeof process !== 'undefined' ? process.env?.ARC_ACTIVE_SESSION_ID : '') || 'default_session';
      const homedir = process.env.USERPROFILE || process.env.HOME || '.';
      const sessRoot = path.join(homedir, '.arc', 'sessions', sessId);
      const subdirs = ['chat_artifacts', 'scratch', 'user_uploaded', 'logs'];
      for (const sub of subdirs) {
        const d = path.join(sessRoot, sub);
        if (!fs.existsSync(d)) {
          fs.mkdirSync(d, { recursive: true });
        }
      }
      return sessRoot.replace(/\\/g, '/') as unknown as T;
    }
  }

  return await invoke<T>(cmd, args);
}

export const getIDEConfig = (): any => {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('arc-ide-project-config') : null;
    const raw = stored ? JSON.parse(stored) : {};
    const parsed = raw && typeof raw === 'object' && !Array.isArray(raw.widgets) ? raw : {};
    const w = typeof window !== 'undefined' ? (window as any) : {};
    const selectedBoardFQBN =
      parsed.selectedBoardFQBN ||
      w.__arcSelectedBoardFQBN__ ||
      (typeof localStorage !== 'undefined' ? (localStorage.getItem('arc-selected-board-fqbn') || localStorage.getItem('arc-last-fqbn') || localStorage.getItem('aura-selected-fqbn')) : '') ||
      '';
    const selectedBoard =
      parsed.selectedBoardName ||
      parsed.selectedBoard ||
      w.__arcSelectedBoard__ ||
      (typeof localStorage !== 'undefined' ? (localStorage.getItem('arc-selected-board') || localStorage.getItem('arc-last-board') || localStorage.getItem('aura-selected-board')) : '') ||
      '';
    const selectedPort =
      parsed.selectedPort ||
      w.__arcConnectedPort__ ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('arc-connected-port') : '') ||
      '';
    return {
      ...parsed,
      ...(selectedBoard ? { selectedBoard } : {}),
      ...(selectedBoardFQBN ? { selectedBoardFQBN } : {}),
      ...(selectedPort ? { selectedPort } : {}),
    };
  } catch {
    return {};
  }
};

let cachedSystemHomeDir = '';
export async function getSystemHomeDir(): Promise<string> {
  if (cachedSystemHomeDir) return cachedSystemHomeDir;
  try {
    const h = await invoke<string>('get_home_dir');
    if (h) {
      cachedSystemHomeDir = h.replace(/\\/g, '/').replace(/\/+$/, '');
      return cachedSystemHomeDir;
    }
  } catch {}
  if (typeof process !== 'undefined' && process.env?.USERPROFILE) {
    cachedSystemHomeDir = process.env.USERPROFILE.replace(/\\/g, '/').replace(/\/+$/, '');
    return cachedSystemHomeDir;
  }
  return '';
}

let cachedBundledResourceDir: string | null | undefined = undefined;

async function getBundledResourceDir(): Promise<string> {
  if (cachedBundledResourceDir !== undefined) {
    return cachedBundledResourceDir || '';
  }
  try {
    if (typeof window !== 'undefined' && ((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__)) {
      const { resourceDir } = await import('@tauri-apps/api/path');
      const dir = (await resourceDir()) || '';
      cachedBundledResourceDir = dir.replace(/\\/g, '/').replace(/\/+$/, '');
      return cachedBundledResourceDir;
    }
  } catch {}
  cachedBundledResourceDir = '';
  return '';
}

async function resolveBundledDocumentationPath(relDocPath: string, home: string): Promise<string | null> {
  const cleanRel = relDocPath.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\\/g, '/');
  if (!cleanRel.startsWith('documentation/')) return null;

  const candidates: string[] = [];
  // 1. Active workspace override (if the open project has its own documentation/)
  const activeProj = (artifactManager.getProjectPath() || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (activeProj) {
    candidates.push(`${activeProj}/${cleanRel}`);
  }
  // 2. User-scoped ~/.arc/documentation/ override/cache
  if (home) {
    candidates.push(`${home}/.arc/${cleanRel}`);
  }
  // 3. Shipped Tauri binary resource_dir (_up_/documentation/... from "../documentation/**/*" in tauri.conf.json)
  const resDir = await getBundledResourceDir();
  if (resDir) {
    candidates.push(`${resDir}/_up_/${cleanRel}`);
    candidates.push(`${resDir}/${cleanRel}`);
    // Dev mode: target/debug -> src-tauri -> repo root
    const parts = resDir.split('/').filter(Boolean);
    for (let up = 1; up <= 3; up++) {
      if (parts.length > up) {
        const prefix = (resDir.startsWith('/') ? '/' : '') + parts.slice(0, parts.length - up).join('/');
        candidates.push(`${prefix}/${cleanRel}`);
      }
    }
  }
  // 4. Dev/test process cwd fallback
  try {
    const cwd = (await localADK.getCurrentDirectory() || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (cwd) {
      candidates.push(`${cwd}/${cleanRel}`);
    }
  } catch {}
  if (typeof process !== 'undefined' && process.cwd) {
    const pcwd = process.cwd().replace(/\\/g, '/').replace(/\/+$/, '');
    if (pcwd) {
      candidates.push(`${pcwd}/${cleanRel}`);
    }
  }

  for (const cand of candidates) {
    try {
      if (await localADK.fileExists(cand)) {
        return cand;
      }
    } catch {}
  }
  return null;
}

export async function resolveWorkspacePath(inputPath: string | null | undefined, options?: { checkVaultFallback?: boolean }): Promise<string> {
  if (!inputPath) return "";

  const home = await getSystemHomeDir();

  // 1. Home directory expansion (~/...)
  if (inputPath === '~' || inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    if (home) {
      const suffix = inputPath === '~' ? '' : inputPath.slice(1);
      return `${home}${suffix}`.replace(/\\/g, '/');
    }
  }

  // 2. Already absolute path (drive letter or leading slash)
  if (/^[a-zA-Z]:[\\/]/.test(inputPath) || inputPath.startsWith("/")) {
    const norm = inputPath.replace(/\\/g, '/');
    if (options?.checkVaultFallback === false) {
      return norm;
    }
    try {
      if (await localADK.fileExists(norm)) {
        return norm;
      }
    } catch {}

    // Self-healing: if an absolute path points to a file that does not exist in the project,
    // only check global vaults if the file type could plausibly be in a vault (docs, pdfs, sheets)
    const baseName = norm.split('/').pop() || '';
    const isVaultCandidate = /\.(pdf|json|yaml|yml|md|txt|png|jpe?g)$/i.test(baseName) || norm.includes('memex') || norm.includes('datasheet') || norm.includes('skill');
    if (home && baseName && isVaultCandidate && (norm.includes('/projects/') || norm.includes('/workspace/'))) {
      const vaultCandidates = [
        `${home}/.arc/memex/yt/${baseName}`,
        `${home}/.arc/datasheets/pdfs/${baseName}`,
        `${home}/.arc/memex/capsules/${baseName}`,
        `${home}/.arc/memex/datasheets/${baseName}`,
        `${home}/.arc/memex/${baseName}`,
        `${home}/.arc/datasheets/${baseName}`,
        `${home}/.arc/skills/${baseName}`
      ];
      for (const cand of vaultCandidates) {
        try {
          if (await localADK.fileExists(cand)) {
            return cand;
          }
        } catch {}
      }
    }

    return norm;
  }

  // 2b. Bundled app documentation/ sub-guides (shipped in Tauri resource_dir/_up_/documentation/**)
  const normDocInput = inputPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normDocInput.startsWith('documentation/')) {
    const bundledDoc = await resolveBundledDocumentationPath(normDocInput, home);
    if (bundledDoc) {
      return bundledDoc;
    }
  }

  // 3. Known global prefixes (.arc/skills, skills/, .arc/memex, memex/, .arc/datasheets, datasheets/)
  if (home) {
    const prefixMap: [string, string][] = [
      ['.arc/skills/', `${home}/.arc/skills/`],
      ['skills/', `${home}/.arc/skills/`],
      ['.arc/memex/', `${home}/.arc/memex/`],
      ['memex/', `${home}/.arc/memex/`],
      ['.arc/datasheets/', `${home}/.arc/datasheets/`],
      ['datasheets/', `${home}/.arc/datasheets/`],
      ['.arc/', `${home}/.arc/`],
    ];

    for (const [prefix, replacement] of prefixMap) {
      if (inputPath.startsWith(prefix)) {
        const sub = inputPath.slice(prefix.length);
        const cand = `${replacement}${sub}`.replace(/\\/g, '/');
        try {
          if (await localADK.fileExists(cand)) {
            return cand;
          }
        } catch {}
      }
    }
  }
  
  try {
      let rootOffset = (typeof window !== 'undefined' ? ((window as any).__arcEcadProjectRoot__ || (window as any).__arcActiveProjectPath__ || '') : '').trim();
      if (!rootOffset) {
          rootOffset = artifactManager.getProjectPath()?.trim() || '';
      }

      if (!rootOffset && typeof window !== 'undefined') {
          rootOffset = ((window as any).__ARC_WORKSPACE__ || '').trim();
      }

      if (!rootOffset && typeof localStorage !== 'undefined') {
          rootOffset = (localStorage.getItem('arc-active-project') || localStorage.getItem('projectPath') || '').trim();
      }

      if (!rootOffset) {
          rootOffset = (await localADK.getCurrentDirectory() || '').trim();
      }

      if (!rootOffset && typeof process !== 'undefined' && process.cwd) {
          rootOffset = process.cwd();
      }

      if (!rootOffset) {
          const sketchbookPath = (await localADK.getSketchbookPath() || '').trim();
          if (sketchbookPath) {
              const isBareName = !inputPath.includes('/') && !inputPath.includes('\\');
              if (isBareName) {
                  return '';
              }
              rootOffset = sketchbookPath;
          }
      }

      if (rootOffset) {
          const cleanRoot = rootOffset.replace(/\\/g, '/').replace(/\/+$/, '');
          if (inputPath === '.' || inputPath === './' || inputPath === '.\\') return cleanRoot;

          const lowerPath = inputPath.toLowerCase();
          if (lowerPath === 'task.md' || lowerPath === 'implementation_plan.md' || lowerPath === 'walkthrough.md') {
              const sessionId = artifactManager.getSessionId();
              if (sessionId) {
                  try {
                      const sessionArtifactDir = await invoke<string>('artifact_get_session_dir', {
                          projectRoot: cleanRoot || null,
                          sessionId
                      });
                      if (sessionArtifactDir) {
                          const sessionPath = `${sessionArtifactDir.replace(/\\/g, '/')}/${inputPath}`;
                          if (await localADK.fileExists(sessionPath)) {
                              return sessionPath;
                          }
                      }
                  } catch (e) {
                      console.error('[ToolExecutor] Failed to resolve session artifact path:', e);
                  }
              }
          }

          let cleanInput = inputPath.replace(/^[\/\\]+/, '').replace(/^\.\//, '').replace(/^\.\\/, '').replace(/\\/g, '/');
          if (cleanInput.startsWith('others/circuit/')) {
              const stripped = cleanInput.slice('others/circuit/'.length);
              const isCircuitRoot = typeof window !== 'undefined' && Boolean((window as any).__arcEcadProjectRoot__);
              if (isCircuitRoot || cleanRoot.toLowerCase().includes('/circuits/') || cleanRoot.toLowerCase().includes('/pcb-studio-projects/')) {
                  cleanInput = stripped;
              }
          }
          const candidateProjectFile = `${cleanRoot}/${cleanInput}`;

          // If file exists in active project, use it!
          try {
            if (await localADK.fileExists(candidateProjectFile)) {
              return candidateProjectFile;
            }
          } catch {}

          // 4b. Session Media Uploads: check active session user_uploaded folder
          if (home && (cleanInput.includes('media_') || /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(cleanInput))) {
            const activeSession = artifactManager.getSessionId() || (typeof window !== 'undefined' ? (window as any).__arcActiveSessionId__ : '');
            if (activeSession) {
              const sessionUploadPath = `${home}/.arc/sessions/${activeSession}/user_uploaded/${cleanInput}`.replace(/\\/g, '/');
              try {
                if (await localADK.fileExists(sessionUploadPath)) {
                  return sessionUploadPath;
                }
              } catch {}
            }
          }

          // 5. Fallback: Check global vaults only for plausible vault documents/datasheets/skills
          const isVaultExt = /\.(pdf|json|yaml|yml|md|txt|png|jpe?g)$/i.test(cleanInput) || cleanInput.startsWith('memex') || cleanInput.startsWith('datasheet') || cleanInput.startsWith('skill');
          if (home && isVaultExt) {
            const vaultCandidates = [
              `${home}/.arc/memex/yt/${cleanInput}`,
              `${home}/.arc/datasheets/pdfs/${cleanInput}`,
              `${home}/.arc/memex/capsules/${cleanInput}`,
              `${home}/.arc/memex/datasheets/${cleanInput}`,
              `${home}/.arc/memex/${cleanInput}`,
              `${home}/.arc/datasheets/${cleanInput}`,
              `${home}/.arc/skills/${cleanInput}`
            ];
            for (const cand of vaultCandidates) {
              try {
                if (await localADK.fileExists(cand)) {
                  return cand;
                }
              } catch {}
            }
          }

          return candidateProjectFile;
      }
  } catch (e) {
      console.warn("[ToolExecutor] resolveWorkspacePath exception:", e);
  }
  
  return inputPath;
}

export function requireArg(args: any, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = args?.[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

export function parseIntegerArg(args: any, ...keys: string[]): number | null {
  for (const key of keys) {
    const value = args?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Math.trunc(value);
    }
    if (typeof value === 'string' && value.trim().length > 0) {
      const parsed = Number.parseInt(value.trim(), 10);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return null;
}

export function formatToolError(prefix: string, error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  return `${prefix}: ${msg}`;
}

export function toWorkspaceDisplayPath(resolvedPath: string, requestedPath?: string | null): string {
  const requested = String(requestedPath || '').trim();
  if (requested) return requested;

  const projectRoot = String(artifactManager.getProjectPath() || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const normalizedPath = String(resolvedPath || '').replace(/\\/g, '/');
  if (projectRoot && normalizedPath.toLowerCase().startsWith((projectRoot + '/').toLowerCase())) {
    return normalizedPath.slice(projectRoot.length + 1);
  }
  return normalizedPath;
}

const BLOCKED_READ_PATHS = new Set<string>([
  '/etc/shadow',
  '/etc/gshadow',
  '/etc/sudoers',
  'c:/windows/system32/config/sam',
  'c:/windows/system32/config/system',
]);

const SENSITIVE_SYSTEM_PATTERNS = [
  /\/windows\/system32/i,
  /\/windows\/syswow64/i,
  /\/etc\/shadow/i,
  /\/etc\/passwd/i,
  /\/\.ssh\//i,
  /\/\.gnupg\//i,
  /\/\.aws\//i,
  /\/\.azure\//i,
  /\/\.kube\//i,
  /\/\.config\/gcloud/i,
];

export function isBlockedReadPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/').toLowerCase();
  if (BLOCKED_READ_PATHS.has(normalized)) return true;
  for (const pattern of SENSITIVE_SYSTEM_PATTERNS) {
    if (pattern.test(normalized)) return true;
  }
  return false;
}

export function getLiveIdeEyesState() {
  if (typeof window === 'undefined') {
    return {
      mode: 'agent',
      command_panel_open: true,
      active_tile: 'code',
      active_view: 'files',
      active_file: null,
      selected_board: null,
      selected_board_fqbn: null,
      connected_port: null,
      terminal_tab: 'terminal'
    };
  }
  const w = window as any;
  const fileStore = w.__arcFileStore__ || (typeof useFileZustandStore !== 'undefined' ? (useFileZustandStore as any).getState?.() : null);
  const mode = w.__arcMode__ || 'agent';
  const isCommandPanelOpen = Boolean(w.__arcCommandPanelOpen__ ?? (localStorage.getItem('arc-agent-show-command-panel') === 'true'));
  const activeTile = w.__arcActiveTile__ || (mode === 'agent' ? 'code' : 'editor');
  const activeView = w.__arcActiveView__ || 'files';
  const activeFile = w.__arcActiveFile__ || fileStore?.activeFile || null;
  const selectedBoard = w.__arcSelectedBoard__ || localStorage.getItem('arc-selected-board') || null;
  const selectedBoardFQBN = w.__arcSelectedBoardFQBN__ || localStorage.getItem('arc-selected-board-fqbn') || null;
  const connectedPort = w.__arcConnectedPort__ || localStorage.getItem('arc-connected-port') || null;
  const terminalTab = w.__arcTerminalTab__ || 'terminal';
  const availableControlPanels = Array.isArray(w.__arcAvailableControlPanels__) ? w.__arcAvailableControlPanels__ : [];
  const selectedControlPanel = w.__arcSelectedControlPanel__ || null;

  return {
    mode,
    command_panel_open: isCommandPanelOpen,
    active_tile: activeTile,
    active_view: activeView,
    active_file: activeFile,
    selected_board: selectedBoard,
    selected_board_fqbn: selectedBoardFQBN,
    connected_port: connectedPort,
    terminal_tab: terminalTab,
    control_panel: {
      selected: selectedControlPanel,
      available: availableControlPanels
    }
  };
}

export function toMessage(
  success: boolean,
  successMsg: string,
  failureMsg: string,
): string {
  return success ? successMsg : failureMsg;
}

export function formatShellOutput(res: any): string {
  if (!res) return "Error: No output from command.";
  const stdout = String(res.stdout || '').trim();
  const stderr = String(res.stderr || '').trim();
  
  if (res.success) {
    if (stdout && stderr) return `${stdout}\n\nWarnings/Info:\n${stderr}`;
    return stdout || stderr || "(success: no output)";
  }
  
  const errorMsg = stderr || stdout || "Command failed with unknown error";
  return `Error: ${errorMsg}`;
}

