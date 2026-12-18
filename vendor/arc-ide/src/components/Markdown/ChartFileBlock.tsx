/**
 * ChartFileBlock.tsx — Reads a script-generated chart JSON file and renders it.
 *
 * The AI runs analysis via run_script → arc.writeFile(path, json) → returns "OK:..."
 * Then places: <chart-file>specs/charts/fft_result.json</chart-file> in the response.
 *
 * POLLING: File is expected to exist immediately (script runs synchronously before
 * the AI's response text). Polls up to MAX_RETRIES times with backoff to handle
 * edge cases like filesystem flush delays.
 *
 * ERROR FEEDBACK: Errors are displayed in a structured format that the AI can read
 * from the user's screenshot or copy, enabling self-correction on the next turn.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ChartBlock } from './ChartBlock';
import { getCompatStorage } from '../../utils/arcStorage';
import { normalizePath } from '../../utils/pathUtils';

interface ChartFileBlockProps {
    path: string; // absolute or project-relative path to the .json chart spec
    isStreaming?: boolean;
}

const MAX_RETRIES   = 3;    // poll up to ~1s
const INITIAL_DELAY = 100;  // ms before first retry
const MAX_DELAY     = 500;  // ms cap per retry interval

type LoadState = 'loading' | 'ok' | 'error';

interface ErrorInfo {
    code: 'NOT_FOUND' | 'INVALID_JSON' | 'READ_FAILED' | 'NO_PATH';
    message: string;      // human-readable
    detail: string;       // raw error for AI diagnosis
    path: string;
    retries: number;
}

// Module-level chart cache to prevent redundant file reads on remounts
const chartCache = new Map<string, string>();

export const ChartFileBlock: React.FC<ChartFileBlockProps> = ({ path, isStreaming = false }) => {
    const [state,    setState]   = useState<LoadState>('loading');
    const [json,     setJson]    = useState('');
    const [errInfo,  setErrInfo] = useState<ErrorInfo | null>(null);
    const [attempt,  setAttempt] = useState(0);
    const [reloadTrigger, setReloadTrigger] = useState(0);
    const cancelRef = useRef(false);

    useEffect(() => {
        cancelRef.current = false;

        if (isStreaming) {
            setState('loading');
            return;
        }

        const trimmedPath = path.trim();
        if (!trimmedPath) {
            setErrInfo({
                code: 'NO_PATH', message: 'No file path provided in <chart-file> tag.',
                detail: 'Tag content is empty.', path: '', retries: 0,
            });
            setState('error');
            return;
        }

        // Resolve relative paths to the current project directory CWD
        let resolvedPath = trimmedPath;
        if (!/^[a-zA-Z]:[\\/]/.test(trimmedPath) && !/^[\\/]/.test(trimmedPath)) {
            const projectRoot = (getCompatStorage('projectPath') || '').trim();
            if (projectRoot) {
                let cleanRelative = trimmedPath;
                if (cleanRelative.startsWith('./')) cleanRelative = cleanRelative.slice(2);
                if (cleanRelative.startsWith('.\\')) cleanRelative = cleanRelative.slice(2);
                if (cleanRelative.startsWith('/') || cleanRelative.startsWith('\\')) cleanRelative = cleanRelative.slice(1);
                resolvedPath = projectRoot.endsWith('/') || projectRoot.endsWith('\\')
                    ? `${projectRoot}${cleanRelative}`
                    : `${projectRoot}/${cleanRelative}`;
            }
        }
        resolvedPath = normalizePath(resolvedPath);

        // Check cache
        if (chartCache.has(resolvedPath)) {
            setJson(chartCache.get(resolvedPath)!);
            setState('ok');
        } else {
            setState('loading');
        }

        let retries = 0;
        let delay   = INITIAL_DELAY;

        const tryLoad = async () => {
            if (cancelRef.current) return;

            // If it was already loaded (e.g. from cache during this effect lifecycle), skip reading
            if (chartCache.has(resolvedPath)) {
                const cached = chartCache.get(resolvedPath)!;
                setJson(cached);
                setState('ok');
                return;
            }

            setAttempt(retries + 1);

            try {
                const { invoke } = await import('@tauri-apps/api/core');
                const content = await invoke<string>('read_file', { path: resolvedPath });

                if (cancelRef.current) return;

                // Validate JSON before rendering
                try {
                    JSON.parse(content);
                } catch (parseErr: any) {
                    setErrInfo({
                        code: 'INVALID_JSON',
                        message: 'Chart file exists but contains invalid JSON.',
                        detail: parseErr?.message ?? String(parseErr),
                        path: resolvedPath,
                        retries,
                    });
                    setState('error');
                    return;
                }

                chartCache.set(resolvedPath, content);
                setJson(content);
                setState('ok');
            } catch (err: any) {
                if (cancelRef.current) return;

                const msg = String(err?.message ?? err ?? '');
                const isNotFound = msg.includes('No such file') || msg.includes('os error 2')
                    || msg.includes('not found') || msg.includes('cannot find')
                    || msg.includes('The system cannot find');

                if (isNotFound && retries < MAX_RETRIES) {
                    // Retry with exponential backoff — file may still be flushing
                    retries++;
                    delay = Math.min(delay * 2, MAX_DELAY);
                    setTimeout(tryLoad, delay);
                    return;
                }

                // Final failure — set structured error for AI feedback
                setErrInfo({
                    code: isNotFound ? 'NOT_FOUND' : 'READ_FAILED',
                    message: isNotFound
                        ? `File not found after ${retries} retries. Script may have failed or used a different path.`
                        : 'Failed to read chart file.',
                    detail: msg,
                    path: resolvedPath,
                    retries,
                });
                setState('error');
            }
        };

        if (!chartCache.has(resolvedPath)) {
            tryLoad();
        }

        // Listen for native file changes to invalidate cache and trigger reload
        const handleFileChange = (e: any) => {
            const { type, paths } = e.detail || {};
            if (Array.isArray(paths)) {
                for (const changedPath of paths) {
                    const normalized = normalizePath(changedPath);
                    if (normalized === resolvedPath) {
                        console.log(`[ChartFileBlock] File changed on disk, clearing cache and reloading: ${normalized}`);
                        chartCache.delete(normalized);
                        setReloadTrigger(prev => prev + 1);
                    }
                }
            }
        };

        window.addEventListener('native-file-change', handleFileChange);

        return () => {
            cancelRef.current = true;
            window.removeEventListener('native-file-change', handleFileChange);
        };
    }, [path, isStreaming, reloadTrigger]);

    // ── Loading ───────────────────────────────────────────────────────────────
    if (state === 'loading') {
        return (
            <div className="my-5 rounded-xl border border-white/[0.06] bg-card overflow-hidden">
                <div className="flex items-center gap-3 px-5 py-3 bg-black/20 border-b border-white/[0.03]">
                    <span className="inline-flex h-3 w-3 animate-spin rounded-full border-2 border-primary/20 border-t-primary shrink-0" />
                    <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-white/25">
                        Loading chart
                        {attempt > 1 ? ` (retry ${attempt}/${MAX_RETRIES})` : '...'}
                    </span>
                    <code className="ml-auto text-[9px] font-sans text-white/15 truncate max-w-[50%]">{path}</code>
                </div>
                {/* Shimmer body */}
                <div className="p-5 h-[200px] animate-pulse flex flex-col gap-3 justify-end">
                    {[0.3, 0.7, 0.5, 0.9, 0.6].map((h, i) => (
                        <div key={i} className="rounded bg-white/[0.03]" style={{ height: `${h * 60}px` }} />
                    ))}
                </div>
            </div>
        );
    }

    // ── Error ─────────────────────────────────────────────────────────────────
    if (state === 'error' && errInfo) {
        if (isStreaming) {
            return (
                <div className="my-5 rounded-xl border border-white/[0.06] bg-card overflow-hidden">
                    <div className="flex items-center gap-3 px-5 py-3 bg-black/20 border-b border-white/[0.03]">
                        <span className="inline-flex h-3 w-3 animate-spin rounded-full border-2 border-primary/20 border-t-primary shrink-0" />
                        <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-white/25">
                            Preparing chart data...
                        </span>
                        <code className="ml-auto text-[9px] font-sans text-white/15 truncate max-w-[50%]">{path}</code>
                    </div>
                    {/* Shimmer body */}
                    <div className="p-5 h-[200px] animate-pulse flex flex-col gap-3 justify-end">
                        {[0.3, 0.7, 0.5, 0.9, 0.6].map((h, i) => (
                            <div key={i} className="rounded bg-white/[0.03]" style={{ height: `${h * 60}px` }} />
                        ))}
                    </div>
                </div>
            );
        }
        const { code, message, detail, retries } = errInfo;
        const codeColor: Record<string, string> = {
            NOT_FOUND:    'text-amber-400 border-amber-500/20 bg-amber-500/[0.04]',
            INVALID_JSON: 'text-red-400 border-red-500/20 bg-red-500/[0.04]',
            READ_FAILED:  'text-red-400 border-red-500/20 bg-red-500/[0.04]',
            NO_PATH:      'text-red-400 border-red-500/20 bg-red-500/[0.04]',
        };
        const iconMap: Record<string, string> = {
            NOT_FOUND: 'folder_off', INVALID_JSON: 'data_object',
            READ_FAILED: 'error', NO_PATH: 'tag_off',
        };

        return (
            <div className={`my-5 rounded-xl border p-4 ${codeColor[code]}`}>
                {/* Header */}
                <div className="flex items-center gap-2 mb-3">
                    <span className="material-symbols-outlined text-[15px]">{iconMap[code]}</span>
                    <span className="text-[10px] font-black uppercase tracking-widest">{code.replace('_', ' ')}</span>
                    {retries > 0 && (
                        <span className="ml-auto text-[9px] font-sans opacity-50">{retries} retries</span>
                    )}
                </div>

                {/* Human message */}
                <p className="text-[11px] text-white/60 leading-relaxed mb-3">{message}</p>

                {/* Structured error block — AI reads this to self-correct */}
                <div className="rounded-lg bg-black/30 border border-white/5 p-3 font-sans text-[10px] space-y-1">
                    <div><span className="text-white/30">PATH:</span> <span className="text-white/60 break-all">{path}</span></div>
                    {detail && <div><span className="text-white/30">ERR: </span> <span className="text-red-300/60 break-all">{detail}</span></div>}
                    <div className="pt-1 border-t border-white/5 text-white/20">
                        FIX: verify run_script returned "OK" · check path matches arc.writeFile() call · ensure JSON.stringify(spec) is valid
                    </div>
                </div>
            </div>
        );
    }

    // ── Render chart ──────────────────────────────────────────────────────────
    return <ChartBlock raw={json} />;
};

export default ChartFileBlock;
