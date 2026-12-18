/**
 * Native Python execution runner with live in-process `arc.*` tool bridge.
 * Runs via non-blocking Tauri PTY (`terminalService.createTerminal`) and exchanges
 * tool requests/responses directly with ProgrammaticSandbox's `callTool` via local
 * `.arc` IPC files + compact PTY wakeup markers (zero HTTP loopback, works in dev & prod).
 */
import { terminalService } from '../../terminalService';

export interface PythonBridgeStep {
    step: number;
    tool: string;
    status: string;
    duration_ms: number;
    summary?: string;
}

export interface PythonBridgeResult {
    success: boolean;
    result: any;
    logs: string[];
    steps: PythonBridgeStep[];
    toolCallCount: number;
    durationMs: number;
    error?: string;
    language: 'python';
}

export type PythonToolCaller = (toolName: string, args?: Record<string, any>) => Promise<any>;

interface TempScriptLocation {
    dir: string;
    fileName: string;
    fullPath: string;
    outPath: string;
}

const CALL_RE = /__ARC_PY_CALL__:(\d+):END/g;
const DONE_MARK = '__ARC_PY_DONE__';

function encodeUtf8Base64(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

function stripAnsi(s: string): string {
    return s
        .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
        .replace(/\x1B\][^\x07]*(?:\x07|\x1B\\)/g, '');
}

function buildPythonBootstrap(
    userScript: string,
    termId: string,
    maxToolCalls: number,
    callTimeoutSec: number
): string {
    const srcB64 = encodeUtf8Base64(userScript);
    const lines = [
        'import sys, os, io, re, json, time, base64, asyncio, types, traceback',
        `_TID = ${JSON.stringify(termId)}`,
        `_MAX = ${Math.max(1, maxToolCalls)}`,
        `_CALL_TIMEOUT = ${Math.max(5, callTimeoutSec)}`,
        `_SRC = base64.b64decode(${JSON.stringify(srcB64)}).decode("utf-8")`,
        '_real_out = sys.stdout',
        '_buf = io.StringIO()',
        '_ebuf = io.StringIO()',
        'sys.stdout, sys.stderr = _buf, _ebuf',
        '_st = {"c": 0}',
        'def _camel_to_snake(name):',
        '    return name if "_" in name else re.sub(r"([A-Z])", lambda m: "_" + m.group(1).lower(), name)',
        'def _x(tool_name, args=None):',
        '    _st["c"] += 1',
        '    seq = _st["c"]',
        '    if seq > _MAX:',
        '        raise RuntimeError(f"TOOL_LIMIT_EXCEEDED: script exceeded maximum of {_MAX} tool calls")',
        '    req_f = f".tmp_{_TID}_req_{seq}.json"',
        '    res_f = f".tmp_{_TID}_res_{seq}.json"',
        '    ack_f = f".tmp_{_TID}_ack_{seq}"',
        '    with open(req_f, "w", encoding="utf-8") as fh:',
        '        json.dump({"tool": tool_name, "args": args if isinstance(args, dict) else {}}, fh, ensure_ascii=False)',
        '    _real_out.write(f"\\n__ARC_PY_CALL__:{seq}:END\\n")',
        '    _real_out.flush()',
        '    deadline = time.time() + _CALL_TIMEOUT',
        '    while not os.path.exists(ack_f):',
        '        if time.time() > deadline:',
        '            raise TimeoutError(f"arc.{tool_name} timed out after {_CALL_TIMEOUT}s")',
        '        time.sleep(0.01)',
        '    try:',
        '        with open(res_f, "r", encoding="utf-8") as fh:',
        '            payload = json.load(fh)',
        '    finally:',
        '        for fp in (req_f, res_f, ack_f):',
        '            try:',
        '                os.remove(fp)',
        '            except OSError:',
        '                pass',
        '    if not payload.get("ok"):',
        '        raise RuntimeError(payload.get("error") or f"Tool {tool_name} failed")',
        '    return payload.get("result")',
        'def _pack_args(a, kw):',
        '    if len(a) == 1 and isinstance(a[0], dict):',
        '        m = dict(a[0])',
        '        m.update(kw)',
        '        return m',
        '    if len(a) == 1 and not kw:',
        '        return {"arg": a[0]}',
        '    return dict(kw)',
        '_has_await = bool(re.search(r"\\bawait\\s+", _SRC))',
        'class _ArcBridge:',
        '    def log(self, *args):',
        '        print(*args)',
        '    def sum(self, arr):',
        '        return sum(arr) if arr else 0',
        '    def mean(self, arr):',
        '        return (sum(arr) / len(arr)) if arr else 0',
        '    def min(self, arr):',
        '        return min(arr) if arr else 0',
        '    def max(self, arr):',
        '        return max(arr) if arr else 0',
        '    def call(self, name, args=None):',
        '        if _has_await:',
        '            async def _ac():',
        '                return _x(name, args or {})',
        '            return _ac()',
        '        return _x(name, args or {})',
        '    invoke = call',
        '    def __getattr__(self, k):',
        '        if k.startswith("_"):',
        '            raise AttributeError(k)',
        '        tn = _camel_to_snake(k)',
        '        if _has_await:',
        '            async def _ac(*a, **kw):',
        '                return _x(tn, _pack_args(a, kw))',
        '            return _ac',
        '        def _sc(*a, **kw):',
        '            return _x(tn, _pack_args(a, kw))',
        '        return _sc',
        '_arc_inst = _ArcBridge()',
        'class _ArcMod(types.ModuleType):',
        '    def __getattr__(self, k):',
        '        return getattr(_arc_inst, k)',
        'sys.modules["arc"] = _ArcMod("arc")',
        'sys.modules["tools"] = _ArcMod("tools")',
        '_ns = {"__name__": "__main__", "arc": _arc_inst, "tools": _arc_inst}',
        '_ok, _err, _ret = True, "", None',
        'try:',
        '    if _has_await:',
        '        _body = "async def __arc_main__():\\n" + "\\n".join("    " + ln for ln in _SRC.splitlines()) + "\\n"',
        '        exec(compile(_body, "<arc_py>", "exec"), _ns)',
        '        _ret = asyncio.run(_ns["__arc_main__"]())',
        '    else:',
        '        exec(compile(_SRC, "<arc_py>", "exec"), _ns)',
        'except BaseException:',
        '    _ok = False',
        '    _err = traceback.format_exc()',
        'finally:',
        '    sys.stdout, sys.stderr = _real_out, sys.__stderr__',
        '    _out_payload = {"ok": _ok, "stdout": _buf.getvalue(), "stderr": _ebuf.getvalue(), "error": _err}',
        '    if _ret is not None:',
        '        try:',
        '            json.dumps(_ret)',
        '            _out_payload["result"] = _ret',
        '        except Exception:',
        '            _out_payload["result"] = str(_ret)',
        '    with open(f".tmp_{_TID}_out.json", "w", encoding="utf-8") as _ofh:',
        '        json.dump(_out_payload, _ofh, ensure_ascii=False)',
        `    _real_out.write("\\n${DONE_MARK}\\n")`,
        '    _real_out.flush()',
    ];
    return lines.join('\n') + '\n';
}

async function resolveTempScriptLocation(termId: string): Promise<TempScriptLocation | null> {
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        let root = (typeof localStorage !== 'undefined' && localStorage.getItem('projectPath')) || '';
        if (!root) {
            root = await invoke<string>('get_managed_projects_root').catch(() => '');
        }
        if (!root) return null;
        const norm = String(root).replace(/\\/g, '/').replace(/\/+$/, '');
        const dir = `${norm}/.arc`;
        const fileName = `.tmp_${termId}.py`;
        return {
            dir,
            fileName,
            fullPath: `${dir}/${fileName}`,
            outPath: `${dir}/.tmp_${termId}_out.json`,
        };
    } catch {
        return null;
    }
}

async function readJsonWithRetry(path: string, retries = 4): Promise<any> {
    const { invoke } = await import('@tauri-apps/api/core');
    let lastErr: any;
    for (let i = 0; i < retries; i++) {
        try {
            const raw = await invoke<string>('read_file', { path });
            return JSON.parse(raw);
        } catch (err) {
            lastErr = err;
            await new Promise((r) => setTimeout(r, 15));
        }
    }
    throw lastErr;
}

function normalizeSerializableResult(val: any): any {
    if (val instanceof String) return String(val);
    if (val === undefined) return null;
    return val;
}

export async function runNativePythonScript(
    script: string,
    timeoutMs: number,
    maxToolCalls: number,
    startTime: number,
    callTool: PythonToolCaller,
    steps: PythonBridgeStep[]
): Promise<PythonBridgeResult> {
    const termId = `py_sandbox_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const tempLoc = await resolveTempScriptLocation(termId);
    if (!tempLoc) {
        return {
            success: false,
            result: null,
            logs: [],
            steps,
            toolCallCount: steps.length,
            durationMs: Date.now() - startTime,
            error: 'Python execution requires a Tauri workspace directory for script execution.',
            language: 'python',
        };
    }

    const callTimeoutSec = Math.max(10, Math.floor(timeoutMs / 1000));
    const bootstrap = buildPythonBootstrap(script, termId, maxToolCalls, callTimeoutSec);
    const trackedTempFiles = new Set<string>([tempLoc.fullPath, tempLoc.outPath]);

    try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('write_file', { path: tempLoc.fullPath, content: bootstrap });

        // Resolve managed Python (~/.arc/venv or valid system Python, skipping WindowsApps stubs)
        let pythonExec = 'python';
        try {
            const resolved = await invoke<string>('ensure_arc_python_runtime');
            if (resolved && resolved.trim()) {
                const clean = resolved.trim();
                pythonExec = /\s/.test(clean) ? `"${clean}"` : clean;
            }
        } catch {
            // Fallback to PATH `python` if Tauri runtime provisioning is unavailable
        }

        // Run with cwd=tempLoc.dir and quote-free filename so Windows cmd.exe /C never escapes quotes
        const pyCmd = `${pythonExec} ${tempLoc.fileName}`;

        const envelope = await new Promise<{
            ok: boolean;
            stdout: string;
            stderr: string;
            error: string;
            result?: any;
        }>((resolve, reject) => {
            let acc = '';
            let settled = false;
            let unlistenExit: (() => void) | null = null;
            const handledSeqs = new Set<number>();

            const cleanup = () => {
                clearTimeout(timer);
                if (unlistenExit) {
                    try { unlistenExit(); } catch {}
                    unlistenExit = null;
                }
                void terminalService.kill(termId).catch(() => {});
            };

            const handleBridgeCall = async (seq: number) => {
                const reqPath = `${tempLoc.dir}/.tmp_${termId}_req_${seq}.json`;
                const resPath = `${tempLoc.dir}/.tmp_${termId}_res_${seq}.json`;
                const ackPath = `${tempLoc.dir}/.tmp_${termId}_ack_${seq}`;
                trackedTempFiles.add(reqPath);
                trackedTempFiles.add(resPath);
                trackedTempFiles.add(ackPath);

                let payload: { ok: boolean; result?: any; error?: string };
                try {
                    const req = await readJsonWithRetry(reqPath);
                    const toolName = String(req?.tool || '');
                    const toolArgs = (req?.args && typeof req.args === 'object') ? req.args : {};
                    const rawRes = await callTool(toolName, toolArgs);
                    payload = { ok: true, result: normalizeSerializableResult(rawRes) };
                } catch (err: any) {
                    payload = { ok: false, error: err?.message || String(err) };
                }

                try {
                    await invoke('write_file', { path: resPath, content: JSON.stringify(payload) });
                    await invoke('write_file', { path: ackPath, content: '1' });
                } catch {
                    // Script may have timed out or exited
                }
            };

            const tryComplete = async (): Promise<boolean> => {
                if (settled) return true;
                try {
                    const parsed = await readJsonWithRetry(tempLoc.outPath, 2);
                    if (settled) return true;
                    settled = true;
                    cleanup();
                    resolve(parsed);
                    return true;
                } catch {
                    return false;
                }
            };

            const scanOutput = () => {
                const cleaned = stripAnsi(acc);
                CALL_RE.lastIndex = 0;
                let m: RegExpExecArray | null;
                while ((m = CALL_RE.exec(cleaned)) !== null) {
                    const seq = parseInt(m[1], 10);
                    if (!Number.isNaN(seq) && !handledSeqs.has(seq)) {
                        handledSeqs.add(seq);
                        void handleBridgeCall(seq);
                    }
                }
                if (cleaned.includes(DONE_MARK)) {
                    void tryComplete();
                }
            };

            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                cleanup();
                const preview = stripAnsi(acc).trim().slice(-400);
                reject(new Error(`Python script timed out after ${timeoutMs}ms${preview ? ` | PTY tail: ${preview}` : ''}`));
            }, timeoutMs);

            terminalService.onData(termId, (chunk: string) => {
                if (settled) return;
                acc += chunk;
                scanOutput();
            });

            const startPty = async () => {
                try {
                    const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
                    if (hasTauri) {
                        const { listen } = await import('@tauri-apps/api/event');
                        unlistenExit = await listen<{ id: string; exit_code: number } | string>('pty-exit', (ev) => {
                            const payload = ev.payload;
                            const id = typeof payload === 'string' ? payload : payload?.id;
                            if (id !== termId || settled) return;
                            setTimeout(async () => {
                                if (settled) return;
                                if (await tryComplete()) return;
                                settled = true;
                                cleanup();
                                const preview = stripAnsi(acc).trim().slice(-600);
                                reject(new Error(`Python exited without result output${preview ? `: ${preview}` : ''}`));
                            }, 120);
                        });
                    }
                    await terminalService.createTerminal(termId, 240, 40, tempLoc.dir, true, undefined, pyCmd);
                } catch (err) {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    reject(err);
                }
            };

            void startPty();
        });

        const outStr = (envelope.stdout || '').trim();
        const logs = outStr ? outStr.split('\n') : [];
        const finalResult = envelope.result !== undefined ? envelope.result : (outStr || 'ok');

        if (envelope.ok) {
            return {
                success: true,
                result: finalResult,
                logs,
                steps,
                toolCallCount: steps.length,
                durationMs: Date.now() - startTime,
                language: 'python',
            };
        }

        return {
            success: false,
            result: null,
            logs,
            steps,
            toolCallCount: steps.length,
            durationMs: Date.now() - startTime,
            error: envelope.error || envelope.stderr || 'Python execution failed',
            language: 'python',
        };
    } catch (pyErr: any) {
        const rawErr = pyErr?.message || String(pyErr);
        const isStandaloneMissingPty = /create_pty|pty.*not found|command .* not found|python.*not found|not recognized/i.test(rawErr);
        const friendlyErr = isStandaloneMissingPty
            ? "Python PTY execution is unavailable in standalone mode (no local Python/PTY required). Use run_script with language: 'javascript' (runs natively in-memory with arc.read_file / arc.write_file / JSON.parse) OR use write_file / edit_file directly."
            : `Python execution error: ${rawErr}`;
        return {
            success: false,
            result: null,
            logs: [],
            steps,
            toolCallCount: steps.length,
            durationMs: Date.now() - startTime,
            error: friendlyErr,
            language: 'python',
        };
    } finally {
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            for (const fp of trackedTempFiles) {
                await invoke('delete_file', { path: fp }).catch(() => {});
            }
        } catch {}
    }
}
