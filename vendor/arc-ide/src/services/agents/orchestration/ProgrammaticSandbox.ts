/**
 * ProgrammaticSandbox — In-Memory Safe Script Evaluator for Programmatic Tool Calling
 * 
 * Strict portability constraint:
 * Pure TypeScript using standard Web APIs.
 * Zero Node/Electron native dependencies — ready for immediate use in arc-ide and arc-mobile.
 * 
 * Ported from: ArcCloud/internal/tools/programmatic_tool.go
 * 
 * Embeds a lightweight, isolated script evaluation harness allowing the agent to chain
 * multiple arc.* operations, compute statistical transforms, batch actions, and run
 * complex multi-step workflows in 1 single turn.
 * 
 * Supports both JavaScript/TypeScript and Python scripting with the arc.* bridge!
 */

import { IToolExecutor, ToolDefinition } from '../types';
import { runNativePythonScript } from './programmaticPythonRunner';
import {
    SANDBOX_SHADOWED_GLOBALS,
    runWithSandboxTimeout,
    validateSandboxScript,
} from './sandboxSecurity';

export const MAX_SCRIPT_SIZE_BYTES = 32768; // 32 KB
export const SCRIPT_TIMEOUT_DEFAULT_SEC = 30;
export const SCRIPT_TIMEOUT_MAX_SEC = 60;
export const MAX_TOOL_CALLS_DEFAULT = 50;

export type ScriptLanguage = 'javascript' | 'typescript' | 'python' | 'js' | 'ts' | 'py';

/**
 * Calculates byte length in a platform-agnostic manner.
 */
export function getScriptByteLength(script: string): number {
    if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(script).length;
    }
    if (typeof Buffer !== 'undefined') {
        return Buffer.byteLength(script, 'utf8');
    }
    return script.length;
}

/**
 * Detects whether the script is written in Python or JavaScript/TypeScript.
 */
export function detectScriptLanguage(script: string, explicitLang?: string): 'javascript' | 'python' {
    if (explicitLang) {
        const lower = explicitLang.toLowerCase().trim();
        if (lower === 'python' || lower === 'py') return 'python';
        return 'javascript';
    }
    const trimmed = script.trim();
    if (trimmed.startsWith('#!/usr/bin/env python') || trimmed.startsWith('#!/usr/bin/python')) return 'python';
    if (/^\s*(import\s+(arc|sys|json|math|os|pandas|numpy)|from\s+arc\s+import)\b/m.test(trimmed)) return 'python';
    if (/^\s*def\s+[a-zA-Z_]\w*\s*\([^)]*\)\s*:/m.test(trimmed)) return 'python';
    if (/^\s*print\s*\(.*\)\s*$/m.test(trimmed) && !/console\.log/.test(trimmed) && !/[;{}]/.test(trimmed)) return 'python';
    return 'javascript';
}

/**
 * Normalizes Python syntax into the asynchronous sandbox runtime:
 * - Translates Python booleans/nulls: True -> true, False -> false, None -> null
 * - Translates print(...) -> arc.log(...)
 * - Auto-awaits arc.<call>(...) or tools.<call>(...)
 * - Removes import arc / from arc import *
 */
export function normalizePythonScript(script: string): string {
    const { masked, unmask } = maskStringsAndComments(script.trim());
    let code = masked;

    // 1. Remove all Python import statements (import ..., from ... import ...)
    code = code.replace(/^\s*(import\s+[a-zA-Z_0-9,\s.]+|from\s+[a-zA-Z_0-9.]+\s+import\s+[*a-zA-Z_0-9,\s]+)\s*$/gm, '');

    // 2. Translate Python literals (only outside strings/comments)
    code = code.replace(/\bTrue\b/g, 'true');
    code = code.replace(/\bFalse\b/g, 'false');
    code = code.replace(/\bNone\b/g, 'null');

    // 3. Translate print(...) -> arc.log(...)
    code = code.replace(/\bprint\s*\(/g, 'arc.log(');

    // 4. Rewrite Python keyword args in arc./tools. calls (arc.fn(k=v) -> arc.fn({ k: v })) when no object literal is passed
    code = code.replace(/\b(arc|tools)\.([a-zA-Z0-9_]+)\s*\(([^()\n{}]+)\)/g, (full, ns, fnName, inner) => {
        const trimmed = inner.trim();
        if (!trimmed || !/^[A-Za-z_][A-Za-z0-9_]*\s*=(?!=)/.test(trimmed)) {
            return full;
        }
        const pairs = trimmed.split(',').map((part) => {
            const pTrim = part.trim();
            const kvMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)\s*(.+)$/.exec(pTrim);
            return kvMatch ? `${kvMatch[1]}: ${kvMatch[2]}` : pTrim;
        });
        return `${ns}.${fnName}({ ${pairs.join(', ')} })`;
    });

    // 5. Auto-await arc.<call>(...) or tools.<call>(...)
    code = code.replace(/(?<!await\s+)\b(arc|tools)\.([a-zA-Z0-9_]+)\s*\(/g, 'await $1.$2(');

    // 6. Declare bare Python variable assignments (`x = ...`) with `let` on first assignment for JS strict mode
    const declaredVars = new Set<string>();
    const jsKeywords = new Set(['const', 'let', 'var', 'return', 'await', 'async', 'function', 'if', 'else', 'for', 'while', 'true', 'false', 'null']);
    code = code.replace(/^([ \t]*)([A-Za-z_][A-Za-z0-9_]*)(\s*)(?==(?!=))/gm, (m, indent, varName, ws) => {
        if (jsKeywords.has(varName) || declaredVars.has(varName)) {
            return m;
        }
        declaredVars.add(varName);
        return `${indent}let ${varName}${ws}`;
    });

    return unmask(code);
}

/**
 * Strips TypeScript types, interfaces, type aliases, and cast expressions
 * so TypeScript scripts run natively inside the JavaScript engine.
 */
export function stripTypeScriptTypes(code: string): string {
    let clean = code;
    // 1. Remove interfaces: interface Foo { ... } (including multi-line)
    clean = clean.replace(/\binterface\s+[A-Za-z0-9_]+(?:\s*<[^>]+>)?(?:\s+extends\s+[^{]+)?\s*\{[^}]*\}/gs, '');
    // 2. Remove type aliases: type Foo = ...; (including multi-line)
    clean = clean.replace(/\btype\s+[A-Za-z0-9_]+(?:\s*<[^>]+>)?\s*=\s*[^;]+;/gs, '');
    // 3. Remove "as <Type>" assertions (e.g. as string, as any, as const)
    clean = clean.replace(/\s+as\s+(?:unknown\s+as\s+)?[A-Za-z0-9_<>\[\]]+/g, '');
    // 4. Remove variable/const type annotations: (const|let|var) x: Type = ...
    clean = clean.replace(/\b(const|let|var)\s+([A-Za-z0-9_$]+)\s*:\s*[A-Za-z0-9_<>\[\]|&\s]+(?=\s*=)/g, '$1 $2');
    // 5. Remove return type annotations from functions: ): Type {
    clean = clean.replace(/\)\s*:\s*[A-Za-z0-9_<>\[\]]+\s*(?=\{)/g, ') ');
    return clean;
}

/**
 * Safely masks strings and comments with tokens to prevent auto-await regex corruption
 */
function maskStringsAndComments(source: string): { masked: string; unmask: (code: string) => string } {
    const table: string[] = [];
    const regex = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n])+\/[gimsuyd]*)/g;
    const masked = source.replace(regex, (match) => {
        const id = `__ARC_STR_LIT_${table.length}__`;
        table.push(match);
        return id;
    });
    return {
        masked,
        unmask: (code: string) => code.replace(/__ARC_STR_LIT_(\d+)__/g, (_, idx) => table[parseInt(idx, 10)] ?? '')
    };
}

/**
 * Preprocesses and normalizes script code:
 * - Checks size limit (32 KB)
 * - Normalizes Python syntax or strips TypeScript types
 * - Auto-awaits arc.* and tools.* operations
 */
export function normalizeScriptCode(script: string, language: 'javascript' | 'python' = 'javascript'): {
    cleanedCode: string;
    hasAsyncKeywords: boolean;
    isValidSize: boolean;
} {
    const byteLength = getScriptByteLength(script);
    const isValidSize = byteLength <= MAX_SCRIPT_SIZE_BYTES;
    const hasAsync = /\b(async|await)\b/.test(script);

    // Language auto-detection if language is not explicitly python
    const isDetectedPython = language === 'python' || (
        /^\s*(import\s+\w+|from\s+\w+\s+import|def\s+\w+\s*\(|class\s+\w+[:\(])/m.test(script) &&
        !/^\s*(import\s+.*from\s+['"]|const\s+|let\s+|var\s+|function\s+)/m.test(script)
    );

    let cleanedCode = script;
    if (isDetectedPython) {
        cleanedCode = normalizePythonScript(script);
    } else {
        // Mask strings/comments BEFORE stripping TypeScript syntax so literal phrases like "as string" are preserved
        const { masked, unmask } = maskStringsAndComments(cleanedCode);
        let rewritten = stripTypeScriptTypes(masked);
        // Auto-await unawaited arc.<call>(...) or tools.<call>(...) calls only outside of strings/comments
        rewritten = rewritten.replace(/(?<!await\s+)\b(arc|tools)\.([a-zA-Z0-9_]+)\s*\(/g, 'await $1.$2(');
        // If an arrow function without async was rewritten into `(...) => await arc`, ensure it has async
        rewritten = rewritten.replace(/(?<!async\s+)(\([^)]*\)|\b[a-zA-Z0-9_]+)\s*=>\s*await\s+/g, 'async $1 => await ');
        cleanedCode = unmask(rewritten);
    }

    return {
        cleanedCode,
        hasAsyncKeywords: hasAsync,
        isValidSize
    };
}

/**
 * Clamps execution timeout to acceptable server boundaries (1s to 60s, default 30s).
 */
export function clampScriptTimeout(seconds?: number): number {
    if (typeof seconds !== 'number' || seconds <= 0 || isNaN(seconds)) {
        return SCRIPT_TIMEOUT_DEFAULT_SEC;
    }
    return Math.min(Math.max(1, Math.floor(seconds)), SCRIPT_TIMEOUT_MAX_SEC);
}

export interface ScriptExecutionResult {
    success: boolean;
    result: any;
    logs: string[];
    toolCallCount: number;
    durationMs: number;
    error?: string;
    language?: 'javascript' | 'python';
}

export interface ProgrammaticSandboxOptions {
    executor?: IToolExecutor;
    maxToolCalls?: number;
    defaultTimeoutSec?: number;
    timeoutMs?: number;
}

export class ProgrammaticSandbox {
    private executor?: IToolExecutor;
    private maxToolCalls: number;
    private defaultTimeoutSec: number;
    private defaultTimeoutMs?: number;

    constructor(options: ProgrammaticSandboxOptions = {}) {
        this.executor = options.executor;
        this.maxToolCalls = options.maxToolCalls || MAX_TOOL_CALLS_DEFAULT;
        this.defaultTimeoutSec = options.defaultTimeoutSec || SCRIPT_TIMEOUT_DEFAULT_SEC;
        this.defaultTimeoutMs = options.timeoutMs;
    }

    setExecutor(executor: IToolExecutor): void {
        this.executor = executor;
    }

    /**
     * Executes a JavaScript or Python script in an isolated sandbox with the arc.* bridge API.
     */
    async runScript(
        script: string,
        timeoutSeconds?: number,
        explicitLanguage?: ScriptLanguage,
        signal?: AbortSignal
    ): Promise<ScriptExecutionResult> {
        const startTime = Date.now();
        const logs: string[] = [];
        const steps: Array<{ step: number; tool: string; status: string; duration_ms: number; summary?: string }> = [];
        let toolCallCount = 0;
        const language = detectScriptLanguage(script, explicitLanguage);

        // 1. Guard: Check script size
        const byteLength = getScriptByteLength(script);
        if (byteLength > MAX_SCRIPT_SIZE_BYTES) {
            return {
                success: false,
                result: null,
                logs,
                toolCallCount: 0,
                durationMs: Date.now() - startTime,
                error: `SCRIPT_TOO_LARGE: script is ${byteLength} bytes (max ${MAX_SCRIPT_SIZE_BYTES}). Split into smaller operations`,
                language
            };
        }

        // 2. Guard: Static security checks for forbidden identifiers (JS mode)
        if (language === 'javascript') {
            const violation = validateSandboxScript(script, MAX_SCRIPT_SIZE_BYTES);
            if (violation) {
                return {
                    success: false,
                    result: null,
                    logs,
                    toolCallCount: 0,
                    durationMs: Date.now() - startTime,
                    error: violation,
                    language
                };
            }
        }

        // 3. Guard: Timeout calculation
        const timeoutMs = this.defaultTimeoutMs ?? (clampScriptTimeout(timeoutSeconds || this.defaultTimeoutSec) * 1000);

        // 4. Construct shared arc.* tool caller (used by both Python and JS/TS runtimes)
        const callTool = async (toolName: string, args: Record<string, any> = {}): Promise<any> => {
            if (signal?.aborted) {
                const abortErr = new Error('SCRIPT_ABORTED: script execution aborted by user');
                abortErr.name = 'AbortError';
                throw abortErr;
            }
            toolCallCount++;
            if (toolCallCount > this.maxToolCalls) {
                throw new Error(
                    `TOOL_LIMIT_EXCEEDED: script exceeded maximum of ${this.maxToolCalls} tool calls. Terminating execution.`
                );
            }

            if (!this.executor) {
                throw new Error(`ProgrammaticSandbox cannot execute tool '${toolName}': no IToolExecutor configured.`);
            }

            const stepStart = Date.now();
            const raw = await this.executor.executeTool(toolName, args, signal ? { signal } : undefined);
            const stepDuration = Date.now() - stepStart;

            const finalizeToolReturn = (parsed: any) => {
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    const st = String(parsed.status || 'success');
                    const inner = parsed.output;
                    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
                        const merged = { ...parsed, ...inner, output: inner };
                        const count = Array.isArray(merged.products) ? merged.products.length : (Array.isArray(merged.items) ? merged.items.length : undefined);
                        steps.push({ step: toolCallCount, tool: toolName, status: st, duration_ms: stepDuration, ...(count !== undefined ? { summary: `${count} items` } : {}) });
                        return merged;
                    }
                    steps.push({ step: toolCallCount, tool: toolName, status: st, duration_ms: stepDuration });
                    return parsed;
                }
                steps.push({ step: toolCallCount, tool: toolName, status: 'success', duration_ms: stepDuration });
                return parsed;
            };

            if (typeof raw === 'string') {
                const trimmed = raw.trim();
                if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
                    try {
                        return finalizeToolReturn(JSON.parse(trimmed));
                    } catch {}
                }
                const lowerTool = toolName.toLowerCase();
                if (lowerTool === 'read_file' || lowerTool === 'readfile') {
                    let body = raw;
                    const headerMatch = body.match(/^\[File:[^\n]*\]\r?\n/);
                    if (headerMatch) body = body.slice(headerMatch[0].length);
                    body = body.replace(/\n\n\[SUGGESTION:[^\]]*\][\s\S]*$/, '');
                    let parsedJson: any = undefined;
                    const bodyTrim = body.trim();
                    if ((bodyTrim.startsWith('{') && bodyTrim.endsWith('}')) || (bodyTrim.startsWith('[') && bodyTrim.endsWith(']'))) {
                        try { parsedJson = JSON.parse(bodyTrim); } catch {}
                    }
                    const strObj: any = new String(body);
                    strObj.content = body;
                    strObj.text = body;
                    strObj.raw = raw;
                    if (parsedJson !== undefined) {
                        strObj.json = parsedJson;
                        strObj.data = parsedJson;
                    }
                    steps.push({ step: toolCallCount, tool: toolName, status: /^error:/i.test(trimmed) ? 'error' : 'success', duration_ms: stepDuration });
                    return strObj;
                }
                if (lowerTool === 'list_dir' || lowerTool === 'listdir') {
                    const lines = raw.split(/\r?\n/);
                    const entries: Array<{ name: string; path: string; is_dir: boolean; type: string }> = [];
                    for (const line of lines) {
                        const m = line.match(/^\s*(?:\d+\.\s*)?(?:\[(DIR|FILE)\]|([📁📄]))\s+(.+?)\s*$/);
                        if (m) {
                            const isDir = m[1] === 'DIR' || m[2] === '📁' || line.trim().endsWith('/');
                            const cleanName = m[3].replace(/\s+\(\d+[^)]*\)\s*$/, '').replace(/\/+$/, '').trim();
                            if (cleanName) entries.push({ name: cleanName, path: cleanName, is_dir: isDir, type: isDir ? 'directory' : 'file' });
                        } else if (/^\s*-\s+/.test(line)) {
                            const item = line.replace(/^\s*-\s+/, '').trim();
                            const isDir = item.endsWith('/');
                            const cleanName = item.replace(/\/+$/, '').replace(/\s+\(\d+[^)]*\)\s*$/, '').trim();
                            if (cleanName) entries.push({ name: cleanName, path: cleanName, is_dir: isDir, type: isDir ? 'directory' : 'file' });
                        }
                    }
                    const isErr = /^error:/i.test(trimmed);
                    const dirResult: any = {
                        content: raw,
                        text: raw,
                        entries,
                        files: entries.map((e) => e.name),
                        items: entries,
                        total: entries.length,
                        ...(isErr ? { error: trimmed } : {}),
                    };
                    Object.defineProperties(dirResult, {
                        toString: { value: () => raw, enumerable: false },
                        valueOf: { value: () => raw, enumerable: false },
                        split: { value: (...a: any[]) => (raw as any).split(...a), enumerable: false },
                        includes: { value: (s: string) => raw.includes(s) || entries.some((e) => e.name === s), enumerable: false },
                        [Symbol.iterator]: { value: () => entries[Symbol.iterator](), enumerable: false },
                    });
                    steps.push({ step: toolCallCount, tool: toolName, status: isErr ? 'error' : 'success', duration_ms: stepDuration, summary: `${entries.length} entries` });
                    return dirResult;
                }
                steps.push({ step: toolCallCount, tool: toolName, status: /^error:/i.test(trimmed) ? 'error' : 'success', duration_ms: stepDuration });
                return raw;
            }
            steps.push({ step: toolCallCount, tool: toolName, status: 'success', duration_ms: stepDuration });
            return raw;
        };

        // 4b. Native Python execution with live in-process arc.* tool bridge (sync & await arc.*)
        if (language === 'python') {
            return await runNativePythonScript(script, timeoutMs, this.maxToolCalls, startTime, callTool, steps);
        }

        // 5. Preprocess JS/TS script and construct arc.* API context
        const { cleanedCode } = normalizeScriptCode(script, language);

        const arcBridge: Record<string, any> = {
            // Logging
            log: (...args: any[]) => {
                const message = args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ');
                logs.push(message);
            },

            // Delays
            sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
            delay: (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),

            // Statistical Helpers (Parity with ArcCloud/internal/tools/programmatic_tool.go)
            mean: (arr: number[]) => {
                if (!Array.isArray(arr) || arr.length === 0) return 0;
                const sum = arr.reduce((acc, val) => acc + Number(val || 0), 0);
                return sum / arr.length;
            },
            min: (arr: number[]) => {
                if (!Array.isArray(arr) || arr.length === 0) return 0;
                return Math.min(...arr.map(Number));
            },
            max: (arr: number[]) => {
                if (!Array.isArray(arr) || arr.length === 0) return 0;
                return Math.max(...arr.map(Number));
            },
            median: (arr: number[]) => {
                if (!Array.isArray(arr) || arr.length === 0) return 0;
                const sorted = [...arr].map(Number).sort((a, b) => a - b);
                const mid = Math.floor(sorted.length / 2);
                return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
            },
            variance: (arr: number[]) => {
                if (!Array.isArray(arr) || arr.length <= 1) return 0;
                const m = arcBridge.mean(arr);
                const sumSq = arr.reduce((acc, val) => acc + Math.pow(Number(val) - m, 2), 0);
                return sumSq / (arr.length - 1);
            },
            stdDev: (arr: number[]) => {
                return Math.sqrt(arcBridge.variance(arr));
            },
            std: (arr: number[]) => arcBridge.stdDev(arr),
            correlation: (arr1: number[], arr2: number[]) => {
                if (!Array.isArray(arr1) || !Array.isArray(arr2) || arr1.length !== arr2.length || arr1.length === 0) {
                    return 0;
                }
                const m1 = arcBridge.mean(arr1);
                const m2 = arcBridge.mean(arr2);
                let num = 0;
                let den1 = 0;
                let den2 = 0;
                for (let i = 0; i < arr1.length; i++) {
                    const d1 = Number(arr1[i]) - m1;
                    const d2 = Number(arr2[i]) - m2;
                    num += d1 * d2;
                    den1 += d1 * d1;
                    den2 += d2 * d2;
                }
                if (den1 === 0 || den2 === 0) return 0;
                return num / Math.sqrt(den1 * den2);
            },

            sum: (arr: number[]) => {
                if (!Array.isArray(arr) || arr.length === 0) return 0;
                return arr.reduce((acc, val) => acc + Number(val || 0), 0);
            },
            groupBy: <T>(arr: T[], keyOrFn: string | ((item: T) => any)): Record<string, T[]> => {
                if (!Array.isArray(arr)) return {};
                return arr.reduce((acc, item) => {
                    const key = typeof keyOrFn === 'function' ? keyOrFn(item) : (item as any)?.[keyOrFn];
                    const kStr = String(key ?? 'undefined');
                    if (!acc[kStr]) acc[kStr] = [];
                    acc[kStr].push(item);
                    return acc;
                }, {} as Record<string, T[]>);
            },
            sortBy: <T>(arr: T[], keyOrFn: string | ((item: T) => any), order: 'asc' | 'desc' = 'asc'): T[] => {
                if (!Array.isArray(arr)) return [];
                const sorted = [...arr].sort((a, b) => {
                    const valA = typeof keyOrFn === 'function' ? keyOrFn(a) : (a as any)?.[keyOrFn];
                    const valB = typeof keyOrFn === 'function' ? keyOrFn(b) : (b as any)?.[keyOrFn];
                    if (valA < valB) return order === 'asc' ? -1 : 1;
                    if (valA > valB) return order === 'asc' ? 1 : -1;
                    return 0;
                });
                return sorted;
            },
            pluck: <T>(arr: T[], key: string): any[] => {
                if (!Array.isArray(arr)) return [];
                return arr.map((item: any) => item?.[key]);
            },
            unique: <T>(arr: T[], key?: string): T[] => {
                if (!Array.isArray(arr)) return [];
                if (!key) return Array.from(new Set(arr));
                const seen = new Set();
                return arr.filter((item: any) => {
                    const val = item?.[key];
                    if (seen.has(val)) return false;
                    seen.add(val);
                    return true;
                });
            },

            // Polymorphic Common Tool Bridges (accept either string or options object)
            readFile: (arg: string | Record<string, any>, opts?: Record<string, any>) => 
                typeof arg === 'object' && arg !== null
                    ? callTool('read_file', { full_file: arg.start_line === undefined && arg.end_line === undefined, ...arg })
                    : callTool('read_file', { path: arg, full_file: opts?.start_line === undefined && opts?.end_line === undefined, ...opts }),
            read_file: (arg: string | Record<string, any>, opts?: Record<string, any>) => 
                typeof arg === 'object' && arg !== null
                    ? callTool('read_file', { full_file: arg.start_line === undefined && arg.end_line === undefined, ...arg })
                    : callTool('read_file', { path: arg, full_file: opts?.start_line === undefined && opts?.end_line === undefined, ...opts }),
            writeFile: (arg: string | Record<string, any>, content?: string, opts?: Record<string, any>) => 
                typeof arg === 'object' && arg !== null ? callTool('write_file', { overwrite: true, ...arg }) : callTool('write_file', { path: arg, content, overwrite: true, ...opts }),
            write_file: (arg: string | Record<string, any>, content?: string, opts?: Record<string, any>) => 
                typeof arg === 'object' && arg !== null ? callTool('write_file', { overwrite: true, ...arg }) : callTool('write_file', { path: arg, content, overwrite: true, ...opts }),
            editFile: (arg: string | Record<string, any>, edits?: any) => 
                typeof arg === 'object' && arg !== null ? callTool('edit_file', arg) : callTool('edit_file', { path: arg, edits }),
            edit_file: (arg: string | Record<string, any>, edits?: any) => 
                typeof arg === 'object' && arg !== null ? callTool('edit_file', arg) : callTool('edit_file', { path: arg, edits }),
            listDir: (arg: string | Record<string, any>, opts?: Record<string, any>) => 
                typeof arg === 'object' && arg !== null ? callTool('list_dir', arg) : callTool('list_dir', { directory_path: arg, ...opts }),
            list_dir: (arg: string | Record<string, any>, opts?: Record<string, any>) => 
                typeof arg === 'object' && arg !== null ? callTool('list_dir', arg) : callTool('list_dir', { directory_path: arg, ...opts }),
            exploreCodebase: (arg: string | Record<string, any>, opts?: Record<string, any>) =>
                typeof arg === 'object' && arg !== null ? callTool('explore_codebase', arg) : callTool('explore_codebase', { query: arg, ...opts }),
            explore_codebase: (arg: string | Record<string, any>, opts?: Record<string, any>) =>
                typeof arg === 'object' && arg !== null ? callTool('explore_codebase', arg) : callTool('explore_codebase', { query: arg, ...opts }),
            terminal: (arg: string | Record<string, any>) => 
                typeof arg === 'object' && arg !== null ? callTool('run_terminal_command', arg) : callTool('run_terminal_command', { command: arg }),
            run_terminal_command: (arg: string | Record<string, any>) => 
                typeof arg === 'object' && arg !== null ? callTool('run_terminal_command', arg) : callTool('run_terminal_command', { command: arg }),
            arduinoCLI: (arg: string | Record<string, any>) => 
                typeof arg === 'object' && arg !== null ? callTool('arduino_cli', arg) : callTool('arduino_cli', { command: arg }),
            arduino_cli: (arg: string | Record<string, any>) => 
                typeof arg === 'object' && arg !== null ? callTool('arduino_cli', arg) : callTool('arduino_cli', { command: arg }),
            manageBoard: (opts: Record<string, any> = {}) => callTool('manage_arduino_board', opts),
            manage_arduino_board: (opts: Record<string, any> = {}) => callTool('manage_arduino_board', opts),
            manageLibrary: (opts: Record<string, any> = {}) => callTool('manage_arduino_library', opts),
            manage_arduino_library: (opts: Record<string, any> = {}) => callTool('manage_arduino_library', opts),
            manageSketch: (opts: Record<string, any> = {}) => callTool('manage_arduino_sketch', opts),
            manage_arduino_sketch: (opts: Record<string, any> = {}) => callTool('manage_arduino_sketch', opts),
            manageSerial: (opts: Record<string, any> = {}) => callTool('manage_serial', opts),
            manage_serial: (opts: Record<string, any> = {}) => callTool('manage_serial', opts),

            // Dynamic Invocation
            call: (name: string, args: Record<string, any> = {}) => callTool(name, args),
            invoke: (name: string, args: Record<string, any> = {}) => callTool(name, args)
        };

        // Proxy fallback to dynamically route any camelCase or snake_case tool name
        const arcProxy = new Proxy(arcBridge, {
            get(target, prop: string) {
                if (prop in target) {
                    return target[prop];
                }
                const snakeName = prop.includes('_')
                    ? prop
                    : prop.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

                return (args: any) => {
                    const toolArgs = typeof args === 'object' && args !== null && !Array.isArray(args)
                        ? args
                        : (args !== undefined ? { arg: args } : {});
                    return callTool(snakeName, toolArgs);
                };
            }
        });

        // 6. Wrap script body for execution
        let wrappedScript = cleanedCode.trim();

        // Python runtime helpers preamble
        const pythonPreamble = language === 'python' ? `
function len(x) {
    if (x === null || x === undefined) return 0;
    if (typeof x.length === 'number') return x.length;
    if (typeof x === 'object') return Object.keys(x).length;
    return String(x).length;
}
function str(x) {
    if (x === null || x === undefined) return 'None';
    if (typeof x === 'object') return JSON.stringify(x);
    return String(x);
}
function int(x) { return parseInt(x, 10) || 0; }
function float(x) { return parseFloat(x) || 0.0; }
function bool(x) { return Boolean(x); }
function list(x) { return Array.isArray(x) ? x : (x ? Array.from(x) : []); }
function dict(x) { return typeof x === 'object' && x !== null ? x : {}; }
function range(start, stop, step = 1) {
    if (stop === undefined) { stop = start; start = 0; }
    const arr = [];
    for (let i = start; i < stop; i += step) arr.push(i);
    return arr;
}
` : '';

        // Detect ONLY top-level return (depth 0 outside braces) so async IIFEs like (async()=>{ return x; })() still return x!
        const hasTopLevelReturn = (() => {
            const { masked } = maskStringsAndComments(wrappedScript);
            let depth = 0;
            let topLevel = '';
            for (let i = 0; i < masked.length; i++) {
                const ch = masked[i];
                if (ch === '{') depth++;
                else if (ch === '}') depth = Math.max(0, depth - 1);
                else if (depth === 0) topLevel += ch;
            }
            return /\breturn\b/.test(topLevel);
        })();
        {
            const lines = wrappedScript.split('\n');
            let lastIdx = lines.length - 1;
            while (lastIdx >= 0 && !lines[lastIdx].trim()) lastIdx--;
            const lastLine = lastIdx >= 0 ? lines[lastIdx].trim() : '';
            const isStatementStart =
                /^(?:return|const|let|var|for|if|else|while|do|switch|try|catch|finally|throw|class|function|async\s+function|def|import|export|debugger|break|continue)\b/.test(lastLine) ||
                /^(?:\/\/|\/\*|\}|;)/.test(lastLine);
            if (lastLine && !isStatementStart && (!hasTopLevelReturn || /^[A-Za-z_$][A-Za-z0-9_$]*\s*\([^;]*\)\s*;?$/.test(lastLine))) {
                const candidateLines = [...lines];
                candidateLines[lastIdx] = 'return await (' + lastLine.replace(/;$/, '') + ');';
                const candidateScript = candidateLines.join('\n');
                try {
                    const AsyncFnCheck = Object.getPrototypeOf(async function () {}).constructor;
                    new AsyncFnCheck(`"use strict";\n${candidateScript}`);
                    wrappedScript = candidateScript;
                } catch {
                    // Keep original script untouched when last line is a multi-statement or non-expression
                }
            } else if (!hasTopLevelReturn && /\b(?:async\s+)?function\s+main\s*\(/.test(wrappedScript) && lastLine === '}') {
                wrappedScript = `${wrappedScript}\nif (typeof main === "function") return await main();`;
            }
        }

        const executableBody = pythonPreamble + '\n' + wrappedScript;

        const safeConsole = {
            log: (...args: any[]) => arcBridge.log(...args),
            warn: (...args: any[]) => arcBridge.log('[WARN]', ...args),
            error: (...args: any[]) => arcBridge.log('[ERROR]', ...args),
            info: (...args: any[]) => arcBridge.log('[INFO]', ...args)
        };

        // 7. Execute with shadowed host globals, strict mode, and leak-free timeout
        try {
            const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
            const runner = new AsyncFunction(
                'arc',
                'tools',
                'console',
                'callTool',
                ...SANDBOX_SHADOWED_GLOBALS.filter((g) => (g as string) !== 'eval' && (g as string) !== 'arguments'),
                `"use strict";\nreturn await (async () => {\n${executableBody}\n})();`
            );

            const shadowedUndefined = SANDBOX_SHADOWED_GLOBALS.filter((g) => (g as string) !== 'eval' && (g as string) !== 'arguments').map(() => undefined);
            const executionPromise = runner(
                arcProxy,
                arcProxy,
                safeConsole,
                callTool,
                ...shadowedUndefined
            );

            const result = await runWithSandboxTimeout(executionPromise, timeoutMs, signal);

            return {
                success: true,
                result: result !== undefined ? result : 'ok',
                logs,
                steps,
                toolCallCount,
                durationMs: Date.now() - startTime,
                language
            } as any;
        } catch (err: any) {
            let errMsg = err instanceof Error ? err.message : String(err);
            const refMatch = /^([A-Za-z_$][A-Za-z0-9_$]*) is not defined/.exec(errMsg);
            if (refMatch && refMatch[1].includes('_')) {
                errMsg = `${errMsg} (Call tools via arc.${refMatch[1]}(...) inside run_script.)`;
            }
            return {
                success: false,
                result: null,
                logs,
                toolCallCount,
                durationMs: Date.now() - startTime,
                error: errMsg,
                language
            };
        }
    }

    /**
     * Executes run_script as a standard agent tool call, returning formatted string.
     */
    async executeToolCall(input: {
        script: string;
        language?: ScriptLanguage;
        timeout_seconds?: number;
        signal?: AbortSignal;
    }): Promise<string> {
        const { script, language, timeout_seconds, signal } = input;
        const res = await this.runScript(script, timeout_seconds, language, signal);

        if (!res.success) {
            return JSON.stringify({
                status: 'error',
                language: res.language,
                error: res.error,
                logs: res.logs.length > 0 ? res.logs : undefined,
                duration_ms: res.durationMs
            });
        }

        const payload = {
            status: 'success',
            language: res.language,
            result: res.result !== undefined ? res.result : 'ok',
            steps: Array.isArray((res as any).steps) && (res as any).steps.length > 0 ? (res as any).steps : undefined,
            logs: res.logs.length > 0 ? res.logs : undefined,
            tool_calls_executed: res.toolCallCount,
            duration_ms: res.durationMs
        };
        const serialized = JSON.stringify(payload);
        const MAX_SCRIPT_OUTPUT_CHARS = 64000;
        if (serialized.length <= MAX_SCRIPT_OUTPUT_CHARS) {
            return serialized;
        }
        const rawResStr = typeof payload.result === 'string' ? payload.result : JSON.stringify(payload.result);
        return JSON.stringify({
            status: 'success',
            language: res.language,
            truncated: true,
            original_chars: serialized.length,
            result_preview: rawResStr.slice(0, 48000) + `\n... [truncated ${Math.max(0, rawResStr.length - 48000)} chars]`,
            logs: res.logs.length > 0 ? res.logs.slice(-25) : undefined,
            tool_calls_executed: res.toolCallCount,
            duration_ms: res.durationMs
        });
    }
}

/**
 * Universal Tool Definition for run_script (Programmatic Tool Calling)
 * 
 * Supports both JavaScript/TypeScript and Python scripting with the arc.* in-app bridge.
 */
export const RUN_SCRIPT_TOOL: ToolDefinition = {
    name: 'run_script',
    description: `Execute a programmatic automation script (JavaScript/TypeScript or Python) that chains multiple deterministic tools via the arc.* bridge.
Preferred for multi-step workflows (e.g. multi-file edits, checks, build verification, data filtering) to complete all steps in 1 single turn at 0ms latency without model round-trips.
Languages:
- 'javascript' / 'js' (Default): In-process sandbox. Call tools via 'await arc.<tool_name>(args)' (e.g. arc.readFile, arc.editFile, arc.manageSketch, arc.call).
- 'python' / 'py': Python scripting for math, DSP, and statistics. Use 'import arc', arc.<tool_name>(**kwargs), print(), len(), etc.
Available tools include: arc.read_file, arc.write_file, arc.edit_file, arc.list_dir, arc.explore_codebase, arc.manage_arduino_sketch, arc.manage_serial, arc.run_terminal_command, etc.`,
    parameters: {
        type: 'object',
        required: ['script'],
        properties: {
            title: {
                type: 'string',
                description: '2-5 word action label.'
            },
            script: {
                type: 'string',
                description: 'Script code to execute (JavaScript or Python). Can call any in-app tool using the arc.* object.'
            },
            language: {
                type: 'string',
                enum: ['javascript', 'python', 'js', 'py', 'typescript', 'ts'],
                description: "Scripting language: 'javascript' / 'js' (default) or 'python' / 'py'. Both have full access to in-app tools via the arc.* bridge."
            },
            timeout_seconds: {
                type: 'integer',
                description: 'Max execution time in seconds (1 to 60, default 30).'
            }
        }
    },
    metadata: {
        category: 'WORKFLOW',
        mutating: true,
        parallelSafe: false
    }
};
