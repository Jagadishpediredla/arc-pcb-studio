/**
 * ExecutionPolicyGuard — Production Security, Sandbox, Path & Error Policy Engine
 *
 * ARCHITECTURE CONTRACT (MANDATORY FOR ALL FUTURE TOOLS, SUB-AGENTS & MCP SERVERS):
 * Modeled after OpenAI Codex CLI (`codex-rs` execpolicy / sandbox rules) and Anthropic
 * Claude Code (`PreToolUse` / `PostToolUse` safety hooks).
 *
 * Every filesystem mutation, shell execution, git clone, script sandbox evaluation,
 * browser navigation, and MCP tool response MUST pass through these guards.
 * Pure TypeScript + Zod v4 (zero Node/Electron native dependencies).
 */

import { z } from 'zod';

export const ExecutionPolicyConfigSchema = z.object({
  allowExternalHttpUrls: z.boolean().default(true),
  blockProtectedWriteTargets: z.boolean().default(true),
  blockDestructiveShellCommands: z.boolean().default(true),
  maxMcpResponseChars: z.number().int().min(4096).max(500000).default(100000),
});

export type ExecutionPolicyConfig = z.infer<typeof ExecutionPolicyConfigSchema>;

export const DEFAULT_EXECUTION_POLICY: ExecutionPolicyConfig =
  ExecutionPolicyConfigSchema.parse({});

const PROTECTED_WRITE_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /(?:^|\/)\.git\/hooks(?:\/|$)/i, reason: 'Git hook scripts (.git/hooks) cannot be modified by agent tools' },
  { pattern: /(?:^|\/)\.git\/config$/i, reason: 'Git repository config (.git/config) is protected against agent tampering' },
  { pattern: /(?:^|\/)\.git\/head$/i, reason: 'Git HEAD pointer is protected' },
  { pattern: /(?:^|\/)\.arc\/mcp\.json$/i, reason: 'MCP server configuration (~/.arc/mcp.json) must be managed via MCP settings/tools, not raw file writes' },
  { pattern: /(?:^|\/)\.ssh(?:\/|$)/i, reason: 'SSH key directory (~/.ssh) is protected' },
  { pattern: /(?:^|\/)\.gnupg(?:\/|$)/i, reason: 'GPG keyring directory (~/.gnupg) is protected' },
  { pattern: /(?:^|\/)\.aws(?:\/|$)/i, reason: 'AWS credentials directory (~/.aws) is protected' },
  { pattern: /(?:^|\/)\.azure(?:\/|$)/i, reason: 'Azure credentials directory (~/.azure) is protected' },
  { pattern: /(?:^|\/)\.kube(?:\/|$)/i, reason: 'Kubernetes credentials (~/.kube) are protected' },
  { pattern: /(?:^|\/)\.config\/gcloud(?:\/|$)/i, reason: 'Google Cloud credentials are protected' },
  { pattern: /(?:^|\/)windows\/(?:system32|syswow64)(?:\/|$)/i, reason: 'Windows OS system directory is protected' },
  { pattern: /^\/(?:etc|usr|bin|sbin|boot|sys|proc|dev)(?:\/|$)/i, reason: 'System root directory is protected' },
  { pattern: /^\/system(?:\/|$)/i, reason: 'macOS System directory is protected' },
];

/**
 * Checks whether a resolved filesystem path is protected against mutating file operations
 * (write_file, edit_file, apply_patch, delete_file).
 */
export function isBlockedWritePath(resolvedPath: string): { blocked: boolean; reason?: string } {
  const normalized = String(resolvedPath || '').replace(/\\/g, '/').trim().toLowerCase();
  if (!normalized) {
    return { blocked: false };
  }
  for (const rule of PROTECTED_WRITE_PATTERNS) {
    if (rule.pattern.test(normalized)) {
      return { blocked: true, reason: rule.reason };
    }
  }
  return { blocked: false };
}

const DESTRUCTIVE_SHELL_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bformat\s+[a-z]:/i, reason: 'Disk format command is blocked' },
  { pattern: /\brmdir\s+\/s\s+\/q\s+[c-z]:\\/i, reason: 'Recursive drive deletion is blocked' },
  { pattern: /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+(?:\/(?:\s|$|\*)|~\/?(?:\s|$|\*)|\*)/i, reason: 'Recursive deletion targeting root, home, or wildcard is blocked' },
  { pattern: /\bremove-item\b[^\n]*-recurse[^\n]*(?:-force)?\s+["']?(?:[c-z]:\\|\/|~)/i, reason: 'Recursive PowerShell deletion targeting root/home is blocked' },
  { pattern: /\bdd\s+[^\n]*of=\/dev\/(?:sd|nvme|hd|vd|mmcblk|disk)/i, reason: 'Raw block-device write via dd is blocked' },
  { pattern: /\bmkfs(?:\.[a-z0-9]+)?\b/i, reason: 'Filesystem creation (mkfs) is blocked' },
  { pattern: /\bdiskpart\b/i, reason: 'diskpart partition utility is blocked' },
  { pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'Fork bomb pattern is blocked' },
  { pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|ash|dash)\b/i, reason: 'Piped remote script execution (curl|sh) is blocked' },
  { pattern: /\b(?:irm|invoke-restmethod|iwr|invoke-webrequest)\b[^\n|]*\|\s*(?:iex|invoke-expression)\b/i, reason: 'Piped PowerShell remote execution (irm|iex) is blocked' },
  { pattern: /\bchmod\s+-r\s+777\s+\/(?:\s|$)/i, reason: 'Recursive chmod 777 on root (/) is blocked' },
];

/**
 * Validates a terminal command against critical destructive / remote-code-execution patterns.
 */
export function validateShellCommandSafety(command: string): { allowed: boolean; reason?: string } {
  const cmd = String(command || '').trim();
  if (!cmd) {
    return { allowed: false, reason: 'Command must be a non-empty string' };
  }
  for (const rule of DESTRUCTIVE_SHELL_PATTERNS) {
    if (rule.pattern.test(cmd)) {
      return { allowed: false, reason: `${rule.reason}: "${cmd.slice(0, 120)}"` };
    }
  }
  return { allowed: true };
}

const SAFE_GIT_REMOTE_RE = /^(?:https?:\/\/|ssh:\/\/|git:\/\/|git@[a-zA-Z0-9._-]+:)/i;
const UNSAFE_GIT_CHARS_RE = /[\r\n\0;|`$><&"']/;
const UNSAFE_GIT_FLAGS_RE = /(?:^|\s)(?:--upload-pack|-u|--config|-c|--template|ext::)/i;

/**
 * Prevents command injection, newline smuggling, and ext::/upload-pack abuse in `git_clone`.
 */
export function validateGitCloneArgs(url: string, folderName?: string): { valid: boolean; reason?: string } {
  const repoUrl = String(url || '').trim();
  if (!repoUrl) {
    return { valid: false, reason: 'git_clone requires url.' };
  }
  if (UNSAFE_GIT_CHARS_RE.test(repoUrl) || UNSAFE_GIT_FLAGS_RE.test(repoUrl)) {
    return { valid: false, reason: 'Invalid characters or disallowed git flags in repository URL.' };
  }
  if (!SAFE_GIT_REMOTE_RE.test(repoUrl)) {
    return { valid: false, reason: 'Repository URL must use https://, http://, ssh://, git://, or git@host: syntax.' };
  }
  if (folderName) {
    const cleanFolder = String(folderName).trim();
    if (UNSAFE_GIT_CHARS_RE.test(cleanFolder) || cleanFolder.startsWith('-') || cleanFolder.includes('..')) {
      return { valid: false, reason: 'Invalid characters or path traversal in target folder name.' };
    }
  }
  return { valid: true };
}

/**
 * Ensures browser / web navigation URLs use safe protocols and contain no control bytes.
 */
export function validateSafeHttpUrl(rawUrl: string): { valid: boolean; url?: string; reason?: string } {
  const url = String(rawUrl || '').trim();
  if (!url) {
    return { valid: false, reason: 'URL must be a non-empty string.' };
  }
  if (/[\r\n\0]/.test(url)) {
    return { valid: false, reason: 'URL contains forbidden control characters.' };
  }
  const lower = url.toLowerCase();
  if (
    lower.startsWith('https://') ||
    lower.startsWith('http://') ||
    lower.startsWith('browser://') ||
    lower === 'about:blank'
  ) {
    return { valid: true, url };
  }
  return {
    valid: false,
    reason: `Blocked unsafe URL protocol in '${url.slice(0, 60)}'. Only http:// and https:// URLs are permitted.`,
  };
}

const SCRIPT_FORBIDDEN_IDENTIFIERS: Array<{ pattern: RegExp; name: string }> = [
  { pattern: /\bprocess\b/, name: 'process' },
  { pattern: /\brequire\b/, name: 'require' },
  { pattern: /\bwindow\b/, name: 'window' },
  { pattern: /\bdocument\b/, name: 'document' },
  { pattern: /\bglobalThis\b/, name: 'globalThis' },
  { pattern: /\bself\b/, name: 'self' },
  { pattern: /\bReflect\b/, name: 'Reflect' },
  { pattern: /\bProxy\b/, name: 'Proxy' },
  { pattern: /\beval\s*\(/, name: 'eval' },
  { pattern: /\bFunction\s*\(/, name: 'Function' },
  { pattern: /\bimport\s*\(/, name: 'dynamic import()' },
  { pattern: /\bwith\s*\(/, name: 'with()' },
  { pattern: /\.constructor\b|\[\s*["']constructor["']\s*\]/, name: 'constructor escape' },
  { pattern: /\b__proto__\b/, name: '__proto__' },
  { pattern: /\b(?:getPrototypeOf|setPrototypeOf)\b/, name: 'Object prototype reflection' },
];

/**
 * Static sandbox escape detector for `ProgrammaticSandbox` (JS/TS scripts).
 * Strips comments and string literals first so valid source/markdown text inside strings
 * does not trigger false positives, while blocking prototype/constructor/reflection escapes.
 */
export function validateScriptSecurity(script: string): { safe: boolean; blockedIdentifier?: string; error?: string } {
  const codeWithoutStrings = String(script || '')
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    .replace(/(["'`])(?:\\.|(?!\1)[^\\\r\n])*\1/g, '""');

  for (const rule of SCRIPT_FORBIDDEN_IDENTIFIERS) {
    if (rule.pattern.test(codeWithoutStrings)) {
      return {
        safe: false,
        blockedIdentifier: rule.name,
        error: `Forbidden identifier: Access to '${rule.name}' is blocked for security in sandbox execution.`,
      };
    }
  }
  return { safe: true };
}

const EXPLICIT_ERROR_PREFIXES = [
  'error:',
  'error executing',
  'failed:',
  'failed to ',
  'syntaxerror:',
  'typeerror:',
  'referenceerror:',
  '[error]',
  'uncaught ',
  'exception:',
  'error (kicad_',
];

/**
 * Accurate tool-error detector that avoids false positives on normal `read_file` /
 * `explore_codebase` / terminal output that happens to contain words like "error:" or "timeout"
 * inside source code or logs.
 */
export function isExplicitToolErrorText(rawText: string): boolean {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  for (const prefix of EXPLICIT_ERROR_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return true;
    }
  }

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (parsed.success === false || parsed.ok === false || parsed.isError === true) return true;
        if (typeof parsed.text === 'string' && /^error executing [^:]+:/i.test(parsed.text.trim())) return true;
        if (typeof parsed.status === 'string' && parsed.status.toLowerCase() === 'error') return true;
        if (
          parsed.error !== undefined &&
          parsed.error !== null &&
          parsed.error !== false &&
          parsed.error !== 0 &&
          parsed.error !== ''
        ) {
          return true;
        }
      }
    } catch {
      // Non-JSON or partial JSON: rely on explicit prefix check above
    }
  }

  return false;
}

/**
 * Codex-style Head (40%) + Tail (55%) truncation guard for large MCP / tool payloads.
 */
export function truncateMiddleText(
  text: string,
  maxChars: number = DEFAULT_EXECUTION_POLICY.maxMcpResponseChars,
  label: string = 'OUTPUT'
): { text: string; truncated: boolean } {
  const raw = String(text || '');
  if (raw.length <= maxChars) {
    return { text: raw, truncated: false };
  }
  const headChars = Math.max(256, Math.floor(maxChars * 0.4));
  const tailChars = Math.max(256, Math.floor(maxChars * 0.55));
  const omitted = Math.max(0, raw.length - headChars - tailChars);
  const marker = `\n\n... [ARC ${label} TRUNCATED: ${omitted} middle chars omitted of ${raw.length} total — Head + Tail preserved] ...\n\n`;
  return {
    text: raw.slice(0, headChars) + marker + raw.slice(raw.length - tailChars),
    truncated: true,
  };
}
