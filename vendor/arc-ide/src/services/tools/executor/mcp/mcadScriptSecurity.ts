/**
 * mcadScriptSecurity.ts — Path Policy, Python Sandbox Validation & Safe Execution Helpers for MCAD
 *
 * Ensures all build123d / OpenCASCADE invocations:
 * - Pass ExecutionPolicyGuard path checks (blocking protected system/git/ssh targets)
 * - Block unsafe Python imports/escapes before execution
 * - Pass script/file inputs via Base64-encoded JSON/Python payloads (zero shell/string injection)
 * - Track the latest compiled model path for inspect / section / features / viewer STEP tessellation
 */

import { terminalService } from '../../../terminalService';
import { binaryManager } from '../../../toolchain/binaryManager';
import { localADK } from '../../../local_adk';
import { isBlockedWritePath } from '../../../agents/core/ExecutionPolicyGuard';

export const ALLOWED_MCAD_INPUT_EXTS = new Set(['.step', '.stp', '.stl', '.glb', '.gltf', '.brep']);
export const ALLOWED_MCAD_EXPORT_EXTS = new Set(['step', 'stp', 'stl', 'glb', 'gltf', 'dxf', 'svg', 'obj']);

let lastActiveMcadModelPath: string | null = null;

export function setLastActiveMcadModelPath(filePath: string | null): void {
  if (filePath && filePath.trim()) {
    lastActiveMcadModelPath = filePath.replace(/\\/g, '/').trim();
  }
}

export function getLastActiveMcadModelPath(): string | null {
  return lastActiveMcadModelPath;
}

export function getNodeFs(): any | null {
  try {
    if (typeof process !== 'undefined') {
      if ((process as any).getBuiltinModule) return (process as any).getBuiltinModule('fs');
      if ((process as any).mainModule?.require) return (process as any).mainModule.require('fs');
    }
    if (typeof window === 'undefined' || !(window as any)?.__TAURI__) {
      const req = (globalThis as any).require;
      if (typeof req === 'function') return req('fs');
    }
  } catch {}
  return null;
}

export async function resolveMcadHomeDir(): Promise<string> {
  try {
    const { toolDirectoryService } = await import('../../toolDirectoryService');
    const h = await toolDirectoryService.getHomeDir();
    if (h && h !== '/') return h.replace(/\\/g, '/').replace(/\/+$/, '');
  } catch {}
  const env = typeof process !== 'undefined' && process.env ? process.env : {};
  const fallback = env.USERPROFILE || env.HOME || '';
  if (fallback) return fallback.replace(/\\/g, '/').replace(/\/+$/, '');
  return '/tmp';
}

export async function getMcadOutputDir(requestedDir?: string): Promise<{ ok: boolean; dir?: string; error?: string }> {
  let raw = requestedDir ? String(requestedDir).trim() : '';
  if (!raw) {
    try {
      const { resolveActiveProjectRoot } = await import('../../../agents/specialists/picoFirmwareContext');
      const projectRoot = resolveActiveProjectRoot();
      if (projectRoot) {
        raw = `${projectRoot}/others/3d/enclosures`;
      }
    } catch {}
  }
  if (!raw) {
    const home = await resolveMcadHomeDir();
    raw = `${home}/.arc/mcad_output`;
  }
  const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized) {
    return { ok: false, error: 'Output directory path cannot be empty.' };
  }
  const guard = isBlockedWritePath(normalized);
  if (guard.blocked) {
    return { ok: false, error: `Blocked unsafe output directory: ${guard.reason}` };
  }
  const nodeFs = getNodeFs();
  if (nodeFs) {
    if (!nodeFs.existsSync(normalized)) {
      try {
        nodeFs.mkdirSync(normalized, { recursive: true });
      } catch {}
    }
  } else {
    await localADK.createDirectory(normalized).catch(() => {});
  }
  return { ok: true, dir: normalized };
}

export function validateMcadFilePath(filePath: string, requireWriteCheck = false): { valid: boolean; normalized: string; error?: string } {
  const clean = String(filePath || '').replace(/\\/g, '/').trim();
  if (!clean) {
    return { valid: false, normalized: '', error: 'File path is required.' };
  }
  if (/[\r\n\0]/.test(clean)) {
    return { valid: false, normalized: clean, error: 'File path contains invalid control characters.' };
  }
  if (requireWriteCheck) {
    const guard = isBlockedWritePath(clean);
    if (guard.blocked) {
      return { valid: false, normalized: clean, error: `Blocked write path: ${guard.reason}` };
    }
  }
  return { valid: true, normalized: clean };
}

export async function resolveExistingModelPath(rawPath?: string): Promise<{ ok: boolean; path?: string; error?: string }> {
  const candidate = String(rawPath || '').trim();
  const normalizedCandidate =
    !candidate || candidate === 'active_assembly' || candidate === 'active_model'
      ? (lastActiveMcadModelPath || '')
      : candidate.replace(/\\/g, '/');

  if (!normalizedCandidate) {
    // Check default output directory for the latest .step/.stl file if any exists on disk
    const home = await resolveMcadHomeDir();
    const outDir = `${home}/.arc/mcad_output`;
    const nodeFs = getNodeFs();
    if (nodeFs && nodeFs.existsSync(outDir)) {
      const files = nodeFs.readdirSync(outDir)
        .filter((f: string) => /\.(step|stp|stl)$/i.test(f))
        .map((f: string) => {
          const full = `${outDir}/${f}`;
          return { full, mtime: nodeFs.statSync(full).mtimeMs };
        })
        .sort((a: any, b: any) => b.mtime - a.mtime);
      if (files.length > 0) {
        return { ok: true, path: files[0].full };
      }
    }
    return { ok: false, error: 'No CAD model path specified and no active built model was found. Build or open a .step/.stl model first.' };
  }

  const check = validateMcadFilePath(normalizedCandidate, false);
  if (!check.valid) return { ok: false, error: check.error };
  const nodeFs = getNodeFs();
  if (nodeFs && (check.normalized.startsWith('/') || /^[a-zA-Z]:/.test(check.normalized))) {
    if (!nodeFs.existsSync(check.normalized)) {
      return { ok: false, error: `Model file not found: ${check.normalized}` };
    }
  }
  return { ok: true, path: check.normalized };
}

const PYTHON_FORBIDDEN_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bimport\s+subprocess\b|\bfrom\s+subprocess\s+import\b/, reason: 'subprocess module is blocked' },
  { pattern: /\bimport\s+socket\b|\bfrom\s+socket\s+import\b/, reason: 'socket module is blocked' },
  { pattern: /\bimport\s+ctypes\b|\bfrom\s+ctypes\s+import\b/, reason: 'ctypes module is blocked' },
  { pattern: /\bimport\s+importlib\b|\bfrom\s+importlib\s+import\b/, reason: 'importlib is blocked' },
  { pattern: /\bimport\s+shutil\b|\bfrom\s+shutil\s+import\b/, reason: 'shutil module is blocked' },
  { pattern: /\bimport\s+pty\b|\bfrom\s+pty\s+import\b/, reason: 'pty module is blocked' },
  { pattern: /\bos\s*\.\s*(?:system|popen|exec\w*|spawn\w*|remove|unlink|rmdir)\b/, reason: 'os process/deletion calls are blocked' },
  { pattern: /\b__import__\s*\(/, reason: '__import__ is blocked' },
  { pattern: /\beval\s*\(/, reason: 'eval() is blocked' },
  { pattern: /\bexec\s*\(/, reason: 'exec() is blocked' },
  { pattern: /\b__subclasses__\b|\b__globals__\b|\b__builtins__\b/, reason: 'dunder frame/builtin reflection is blocked' },
];

/**
 * Strips Python comments and string literals before scanning for sandbox escape patterns.
 */
export function validateMcadPythonScript(script: string): { safe: boolean; error?: string } {
  const raw = String(script || '');
  if (!raw.trim()) {
    return { safe: false, error: 'Python script cannot be empty.' };
  }
  const stripped = raw
    .replace(/#[^\n]*/g, '')
    .replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, '""')
    .replace(/(["'])(?:\\.|(?!\1)[^\\\r\n])*\1/g, '""');

  for (const rule of PYTHON_FORBIDDEN_PATTERNS) {
    if (rule.pattern.test(stripped)) {
      return {
        safe: false,
        error: `Blocked unsafe Python construct in MCAD script (${rule.reason}).`,
      };
    }
  }
  return { safe: true };
}

export function encodeUtf8Base64(text: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(text, 'utf-8').toString('base64');
  }
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

/**
 * Writes a Python script to a temp path and runs it cleanly with build123d without CLI string escaping hazards.
 */
export async function runMcadPythonScript(
  pythonSource: string,
  tag: string
): Promise<{ success: boolean; json?: any; rawOutput: string; error?: string }> {
  const dirRes = await getMcadOutputDir();
  if (!dirRes.ok || !dirRes.dir) {
    return { success: false, rawOutput: '', error: dirRes.error || 'Failed to prepare MCAD working directory.' };
  }

  const cleanTag = tag.replace(/[^a-zA-Z0-9_-]/g, '_');
  const scriptPath = `${dirRes.dir}/_arc_run_${cleanTag}_${Date.now()}.py`;
  const nodeFs = getNodeFs();

  if (nodeFs) {
    nodeFs.writeFileSync(scriptPath, pythonSource, 'utf-8');
  } else {
    await localADK.saveFile(scriptPath, pythonSource);
  }

  try {
    const runner = await binaryManager.resolveMcadRunner();
    const isWin = typeof process !== 'undefined' ? process.platform === 'win32' : (typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent));
    const nativeScriptPath = isWin ? scriptPath.replace(/\//g, '\\') : scriptPath;
    const quotedScript = nativeScriptPath.includes(' ') ? `"${nativeScriptPath}"` : nativeScriptPath;
    const cmdPrefix = runner.command.includes(' ') ? `"${runner.command}"` : runner.command;
    const execCmd = runner.isUv
      ? `${cmdPrefix} run --python 3.12 --with cadquery-ocp-novtk --with build123d python ${quotedScript}`
      : `${cmdPrefix} ${quotedScript}`;

    const res = await terminalService.runCommand(execCmd);
    const stdout = (res.stdout || '').trim();
    const stderr = (res.stderr || '').trim();

    if (!res.success && !stdout) {
      return {
        success: false,
        rawOutput: stderr,
        error: stderr || 'MCAD Python runner failed with no output.',
      };
    }

    const lines = stdout.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!.trim();
      if (line.startsWith('{') && line.endsWith('}')) {
        try {
          const parsed = JSON.parse(line);
          if (parsed && typeof parsed === 'object') {
            if (parsed.error) {
              return {
                success: false,
                json: parsed,
                rawOutput: stdout,
                error: `${parsed.error}${parsed.traceback ? `\n${parsed.traceback}` : ''}`,
              };
            }
            return { success: true, json: parsed, rawOutput: stdout };
          }
        } catch {}
      }
    }

    return {
      success: res.success,
      rawOutput: stdout || stderr,
      error: res.success ? undefined : (stderr || stdout || 'MCAD Python script exited with error.'),
    };
  } finally {
    // Best-effort cleanup of temporary runner script
    if (nodeFs) {
      try { nodeFs.unlinkSync(scriptPath); } catch {}
    } else {
      await localADK.deleteFile(scriptPath).catch(() => {});
    }
  }
}

/**
 * Shared Python helper snippet embedded in scripts to import any supported CAD file cleanly.
 */
export const PYTHON_LOAD_CAD_HELPER = `
def _arc_load_solid(b3d, path):
    import os
    if not os.path.exists(path):
        raise FileNotFoundError(f"CAD model not found: {path}")
    lower = path.lower()
    if lower.endswith('.step') or lower.endswith('.stp'):
        return b3d.import_step(path)
    if lower.endswith('.stl'):
        return b3d.import_stl(path)
    if lower.endswith('.brep'):
        return b3d.import_brep(path)
    raise ValueError(f"Unsupported CAD kernel format for analysis: {path} (expected .step, .stp, .stl, or .brep)")
`;

/**
 * Tessellates a local .step/.stp CAD file into a cached .glb (or .stl fallback) for Three.js WebGL preview.
 */
export async function convertStepToViewerAsset(stepPath: string): Promise<{ ok: boolean; assetPath?: string; error?: string }> {
  const check = validateMcadFilePath(stepPath, false);
  if (!check.valid) return { ok: false, error: check.error };

  const dirRes = await getMcadOutputDir();
  if (!dirRes.ok || !dirRes.dir) return { ok: false, error: dirRes.error };

  const baseName = check.normalized.split('/').pop()?.replace(/\.(step|stp)$/i, '') || 'model';
  const safeBase = baseName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const glbOut = `${dirRes.dir}/_viewer_${safeBase}.glb`;
  const stlOut = `${dirRes.dir}/_viewer_${safeBase}.stl`;
  const payloadB64 = encodeUtf8Base64(JSON.stringify({ inputPath: check.normalized, glbOut, stlOut }));

  const py = `
import base64, json, os, sys
try:
    import build123d as b3d
except Exception as e:
    print(json.dumps({"error": f"Failed to import build123d: {e}"}))
    sys.exit(1)

cfg = json.loads(base64.b64decode("${payloadB64}").decode("utf-8"))
${PYTHON_LOAD_CAD_HELPER}
try:
    solid = _arc_load_solid(b3d, cfg["inputPath"])
    exported = None
    try:
        if hasattr(b3d, "export_gltf"):
            b3d.export_gltf(solid, cfg["glbOut"], binary=True)
            exported = cfg["glbOut"]
        elif hasattr(solid, "export_gltf"):
            solid.export_gltf(cfg["glbOut"], binary=True)
            exported = cfg["glbOut"]
    except Exception:
        exported = None

    if not exported or not os.path.exists(exported):
        b3d.export_stl(solid, cfg["stlOut"])
        exported = cfg["stlOut"]

    print(json.dumps({"status": "success", "asset_path": exported}))
except Exception as e:
    import traceback
    print(json.dumps({"error": str(e), "traceback": traceback.format_exc()}))
`;

  const res = await runMcadPythonScript(py, `tessellate_${safeBase}`);
  if (!res.success || !res.json?.asset_path) {
    return { ok: false, error: res.error || 'Failed to tessellate STEP file for 3D viewer.' };
  }
  return { ok: true, assetPath: String(res.json.asset_path) };
}
