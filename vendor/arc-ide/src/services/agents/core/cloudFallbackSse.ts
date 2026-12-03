import { ChatCompletionOptions } from '../types';

const SSE_IDLE_WATCHDOG_MS = 45000;

function createAbortError(message: string = 'Request aborted'): Error {
    const err = new Error(message);
    err.name = 'AbortError';
    return err;
}

/**
 * Streams an Arc Server SSE response (`text/event-stream`) in real time with
 * idle-chunk stall watchdog, immediate AbortSignal cancellation, CRLF+LF block
 * parsing, and trailing-buffer flush on EOF.
 */
export async function streamArcServerSSEResponse(
    res: Response,
    options: ChatCompletionOptions
): Promise<Record<string, any>> {
    const reader = res.body?.getReader();
    if (!reader) {
        throw new Error('Arc Server response body is not readable');
    }

    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let content = '';
    let thought = '';
    let completePayload: Record<string, any> | null = null;
    const toolCalls: any[] = [];
    let usage: any = undefined;

    const processBlock = (block: string) => {
        if (!block.trim()) return;
        let currentEvent = '';
        const dataLines: string[] = [];
        for (const line of block.split(/\r?\n/)) {
            if (line.startsWith('event:')) {
                currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trim());
            }
        }

        if (dataLines.length === 0) return;
        const jsonStr = dataLines.join('\n');
        if (jsonStr === '[DONE]') return;

        let payload: any;
        try {
            payload = JSON.parse(jsonStr);
        } catch {
            return;
        }

        if (currentEvent === 'error') {
            const msg = String(payload?.message || payload?.error || 'Arc Server inference failed');
            const codeMatch = msg.match(/\((\d{3})\)|status\s+(\d{3})/i);
            const code = codeMatch ? (codeMatch[1] || codeMatch[2]) : '';
            const prefix = code ? `Arc Server (${code})` : 'Arc Server';
            throw new Error(/^Arc Server\b/i.test(msg) ? msg : `${prefix}: ${msg}`);
        }

        if (currentEvent === 'text' && typeof payload?.text === 'string') {
            content += payload.text;
            if (options.onToken) {
                options.onToken(payload.text);
            }
        } else if (currentEvent === 'part' && typeof payload?.text === 'string') {
            if (payload?.thought) {
                thought += payload.text;
                if (options.onThought) {
                    options.onThought(payload.text);
                }
            } else {
                content += payload.text;
                if (options.onToken) {
                    options.onToken(payload.text);
                }
            }
        } else if (currentEvent === 'tool_call_request') {
            toolCalls.push(payload);
        } else if (currentEvent === 'usage') {
            usage = payload;
        } else if (currentEvent === 'complete') {
            completePayload = payload;
        }
    };

    let idleWatchdogTimer: ReturnType<typeof setTimeout> | null = null;

    const readWithWatchdog = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
        if (options.signal?.aborted) {
            return Promise.reject(createAbortError());
        }
        return new Promise((resolve, reject) => {
            let settled = false;
            const cleanup = () => {
                if (idleWatchdogTimer !== null) {
                    clearTimeout(idleWatchdogTimer);
                    idleWatchdogTimer = null;
                }
                if (options.signal) {
                    options.signal.removeEventListener('abort', onAbort);
                }
            };
            const onAbort = () => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(createAbortError());
            };
            if (options.signal) {
                options.signal.addEventListener('abort', onAbort, { once: true });
            }
            idleWatchdogTimer = setTimeout(() => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(new Error(`Arc Server stream stalled: No data received for ${Math.round(SSE_IDLE_WATCHDOG_MS / 1000)}s.`));
            }, SSE_IDLE_WATCHDOG_MS);

            reader.read().then(
                (chunk) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    resolve(chunk);
                },
                (err) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    reject(err);
                }
            );
        });
    };

    try {
        while (true) {
            let readRes: ReadableStreamReadResult<Uint8Array>;
            try {
                readRes = await readWithWatchdog();
            } catch (readErr: any) {
                try { await reader.cancel(); } catch {}
                throw readErr;
            }
            if (readRes.done) {
                buffer += decoder.decode();
                break;
            }

            buffer += decoder.decode(readRes.value, { stream: true });
            let sepMatch = /\r?\n\r?\n/.exec(buffer);
            while (sepMatch) {
                const block = buffer.slice(0, sepMatch.index);
                buffer = buffer.slice(sepMatch.index + sepMatch[0].length);
                processBlock(block);
                sepMatch = /\r?\n\r?\n/.exec(buffer);
            }
        }

        if (buffer.trim()) {
            processBlock(buffer);
        }
    } finally {
        if (idleWatchdogTimer !== null) {
            clearTimeout(idleWatchdogTimer);
            idleWatchdogTimer = null;
        }
        try { reader.releaseLock(); } catch {}
    }

    if (completePayload) {
        const cp = completePayload as Record<string, any>;
        return {
            ...cp,
            content: cp.response ?? cp.content ?? content,
            thought: cp.thought ?? (thought || undefined),
            tool_calls: (Array.isArray(cp.tool_calls) && cp.tool_calls.length > 0)
                ? cp.tool_calls
                : toolCalls,
            usage: cp.usage || usage,
        };
    }

    return { content, thought: thought || undefined, tool_calls: toolCalls, usage };
}
