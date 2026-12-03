/**
 * Shared security guards for in-process JS/TS agent script sandboxes
 * (ProgrammaticSandbox & Office headless run_script).
 */

export const SANDBOX_MAX_SCRIPT_BYTES = 32768;

/**
 * Host globals shadowed to `undefined` inside `AsyncFunction` parameter lists
 * so scripts cannot reach WebView/Tauri/DOM/network APIs even via indirect access.
 */
export const SANDBOX_SHADOWED_GLOBALS = [
  'window',
  'document',
  'globalThis',
  'self',
  'top',
  'parent',
  'frames',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  '__TAURI__',
  '__TAURI_INTERNALS__',
  '__TAURI_IPC__',
  'process',
  'require',
  'Function',
  'eval',
  'importScripts',
] as const;

const FORBIDDEN_PATTERNS: ReadonlyArray<{ pattern: RegExp; name: string }> = [
  { pattern: /\bprocess\b/, name: 'process' },
  { pattern: /\brequire\b/, name: 'require' },
  { pattern: /\bwindow\b/, name: 'window' },
  { pattern: /\bdocument\b/, name: 'document' },
  { pattern: /\bglobalThis\b/, name: 'globalThis' },
  { pattern: /\bself\b/, name: 'frame/global scope (self)' },
  { pattern: /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\b/, name: 'network API' },
  { pattern: /\b(?:localStorage|sessionStorage|indexedDB)\b/, name: 'browser storage' },
  { pattern: /\b__TAURI(?:_INTERNALS|_IPC)?__\b/, name: 'Tauri bridge' },
  { pattern: /\beval\b/, name: 'eval' },
  { pattern: /\bFunction\s*\(/, name: 'Function' },
  { pattern: /\bimport\s*\(/, name: 'dynamic import' },
  { pattern: /\bconstructor\s*(?:\.\s*constructor|\[\s*['"`]constructor['"`]\s*\])/, name: 'constructor escape' },
  { pattern: /\b__proto__\b/, name: '__proto__' },
];

/**
 * Strips comments and plain single/double-quoted string literals while keeping
 * template literal `${...}` interpolation expressions visible to the scanner.
 */
function stripCommentsQuotedStringsAndMemberProps(script: string): string {
  const noCommentsOrStrings = script
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '')
    .replace(/(["'])(?:\\.|(?!\1)[^\\\r\n])*\1/g, '""');
  // Strip property accesses (.top, ?.parent, .location, .window) and object keys (location: ...)
  // so only actual bare global identifier accesses are flagged by FORBIDDEN_PATTERNS.
  return noCommentsOrStrings
    .replace(/(?:\?\.|\.)\s*[A-Za-z_$][A-Za-z0-9_$]*/g, '.__prop__')
    .replace(/\b[A-Za-z_$][A-Za-z0-9_$]*\s*:(?!:)/g, '__key__:');
}

/**
 * Validates script byte size and checks for forbidden host/escape identifiers.
 * Returns an error string when blocked, or `null` when allowed.
 */
export function validateSandboxScript(
  script: string,
  maxBytes: number = SANDBOX_MAX_SCRIPT_BYTES
): string | null {
  const byteLength =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(script).length
      : script.length;
  if (byteLength > maxBytes) {
    return `SCRIPT_TOO_LARGE: script is ${byteLength} bytes (max ${maxBytes}). Split into smaller operations`;
  }

  const scannable = stripCommentsQuotedStringsAndMemberProps(script);
  for (const { pattern, name } of FORBIDDEN_PATTERNS) {
    const match = scannable.match(pattern);
    if (match) {
      return `Forbidden identifier ('${match[0]}'): Access to '${name}' is blocked for security in sandbox execution.`;
    }
  }
  return null;
}

/**
 * Races an async script promise against a hard timeout and always clears the timer.
 */
export async function runWithSandboxTimeout<T>(
  executionPromise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    const err = new Error('SCRIPT_ABORTED: script execution aborted by user');
    err.name = 'AbortError';
    throw err;
  }
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error(`SCRIPT_TIMEOUT: script execution timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  const racers: Array<Promise<T>> = [executionPromise, timeoutPromise];
  if (signal) {
    racers.push(new Promise<never>((_, reject) => {
      onAbort = () => {
        const err = new Error('SCRIPT_ABORTED: script execution aborted by user');
        err.name = 'AbortError';
        reject(err);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }));
  }

  try {
    return await Promise.race(racers);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}
