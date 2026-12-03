import { useRef } from 'react';

export interface StreamChunk {
    type: 'text' | 'thought' | 'phase';
    content: string;
    index?: number;
}

/**
 * 34ms (~30fps) strikes the ideal balance between silky human-perceived
 * line/word reveal and low React commit overhead during long responses.
 */
export const STREAM_UI_UPDATE_INTERVAL_MS = 34;

/**
 * Snaps a character budget forward to the nearest word boundary / newline
 * (within a small lookahead window) so streamed prose reveals in crisp whole
 * words instead of flickering half-letters.
 */
function snapToWordBoundary(content: string, take: number, allowSnap: boolean): number {
    if (!allowSnap || take >= content.length) return Math.min(take, content.length);
    const ch = content.charCodeAt(take - 1);
    // Already ending on whitespace or punctuation
    if (ch <= 32 || ch === 44 || ch === 46 || ch === 58 || ch === 59) return take;

    const maxLookahead = Math.min(content.length, take + 10);
    for (let i = take; i < maxLookahead; i++) {
        const c = content.charCodeAt(i);
        if (c === 10 || c === 32 || c === 9) {
            return i + 1;
        }
    }
    return take;
}

/**
 * StreamBuffer - Adaptive Word-Paced Smoothing Engine
 *
 * Decouples bursty SSE/WS token arrival from UI rendering using
 * requestAnimationFrame + word-boundary pacing for a calm, medium-tempo
 * ChatGPT-style reveal without main-thread stutter.
 */
export class StreamBuffer {
    private queue: StreamChunk[] = [];
    private renderedParts: StreamChunk[] = [];
    private listeners: Set<(parts: StreamChunk[]) => void> = new Set();
    private animationFrame: number | null = null;
    private snapshot: StreamChunk[] = [];
    private lastFrameTime: number | null = null;
    private fractionalChars = 0;
    private streamActive = false;
    private streamStartedAt: number | null = null;
    private emptySince: number | null = null;
    private lastNotifyTime = 0;
    private notifyTimer: ReturnType<typeof setTimeout> | null = null;

    private readonly EMPTY_GRACE_MS = 140;

    constructor() {}

    subscribe(callback: (parts: StreamChunk[]) => void) {
        this.listeners.add(callback);
        callback(this.snapshot);
        return () => this.listeners.delete(callback);
    }

    getSnapshot() {
        return this.snapshot;
    }

    getCombinedText() {
        return this.renderedParts.map(part => part.content).join('');
    }

    beginStream() {
        this.streamActive = true;
        this.streamStartedAt = null;
        this.emptySince = null;
    }

    endStream() {
        this.streamActive = false;
        this.streamStartedAt = null;
        this.emptySince = null;
        this.startLoop();
    }

    pushChunk(type: 'text' | 'thought' | 'phase', content: string, index?: number) {
        if (!content) return;
        this.queue.push({ type, content, index });
        if (this.streamStartedAt === null) {
            this.streamStartedAt = performance.now();
        }
        this.emptySince = null;
        this.startLoop();
    }

    reset() {
        this.queue = [];
        this.renderedParts = [];
        this.snapshot = [];
        if (this.animationFrame) {
            cancelAnimationFrame(this.animationFrame);
            this.animationFrame = null;
        }
        if (this.notifyTimer !== null) {
            clearTimeout(this.notifyTimer);
            this.notifyTimer = null;
        }
        this.lastFrameTime = null;
        this.fractionalChars = 0;
        this.streamActive = false;
        this.streamStartedAt = null;
        this.emptySince = null;
        this.notify(true);
    }

    private notify(force = false) {
        const now = performance.now();
        const remaining = STREAM_UI_UPDATE_INTERVAL_MS - (now - this.lastNotifyTime);
        if (!force && remaining > 0) {
            this.notifyTimer ??= setTimeout(() => {
                this.notifyTimer = null;
                this.notify();
            }, remaining);
            return;
        }
        if (this.notifyTimer !== null) clearTimeout(this.notifyTimer);
        this.notifyTimer = null;
        this.lastNotifyTime = now;
        this.snapshot = this.renderedParts.map(part => ({ ...part }));
        this.listeners.forEach(listener => listener(this.snapshot));
    }

    private startLoop() {
        if (this.animationFrame) return;

        const loop = (frameTime: number) => {
            if (this.queue.length === 0) {
                if (this.streamActive) {
                    if (this.emptySince === null) {
                        this.emptySince = frameTime;
                    }
                    if (frameTime - this.emptySince < this.EMPTY_GRACE_MS) {
                        this.animationFrame = requestAnimationFrame(loop);
                        return;
                    }
                }
                this.animationFrame = null;
                this.lastFrameTime = null;
                this.fractionalChars = 0;
                this.emptySince = null;
                return;
            }

            const deltaMs = this.lastFrameTime === null
                ? 16.67
                : Math.min(50, Math.max(8, frameTime - this.lastFrameTime));
            this.lastFrameTime = frameTime;

            let bufferLen = 0;
            for (let i = 0; i < this.queue.length; i++) {
                bufferLen += this.queue[i].content.length;
            }

            // Medium, comfortable reading reveal velocity with smooth catch-up on bursts
            let charsPerSecond = 135;
            if (!this.streamActive) {
                charsPerSecond = Math.min(2800, Math.max(320, bufferLen * 6));
            } else if (bufferLen < 20) {
                charsPerSecond = Math.max(95, bufferLen * 7);
            } else if (bufferLen <= 90) {
                charsPerSecond = 135 + (bufferLen - 20) * 0.9;
            } else if (bufferLen <= 320) {
                charsPerSecond = Math.min(820, 200 + (bufferLen - 90) * 2.6);
            } else {
                charsPerSecond = Math.min(3200, 820 + (bufferLen - 320) * 4.5);
            }

            this.fractionalChars += (charsPerSecond * deltaMs) / 1000;
            let remaining = Math.max(1, Math.floor(this.fractionalChars));
            this.fractionalChars = Math.max(0, this.fractionalChars - remaining);

            const allowWordSnap = this.streamActive && bufferLen <= 450;

            while (remaining > 0 && this.queue.length > 0) {
                const current = this.queue[0];

                if (current.type === 'phase' || current.content.length < 3) {
                    this.appendToRendered(current.type, current.content, current.index);
                    this.queue.shift();
                    remaining -= current.content.length;
                    continue;
                }

                const rawTake = Math.min(remaining, current.content.length);
                const take = current.type === 'text'
                    ? snapToWordBoundary(current.content, rawTake, allowWordSnap)
                    : rawTake;
                const text = current.content.slice(0, take);

                this.appendToRendered(current.type, text, current.index);
                current.content = current.content.slice(text.length);
                remaining -= text.length;

                if (current.content.length === 0) {
                    this.queue.shift();
                }
            }

            this.notify();

            if (this.queue.length > 0) {
                this.animationFrame = requestAnimationFrame(loop);
            } else {
                this.animationFrame = null;
            }
        };

        this.animationFrame = requestAnimationFrame(loop);
    }

    private appendToRendered(type: 'text' | 'thought' | 'phase', text: string, index?: number) {
        const last = this.renderedParts[this.renderedParts.length - 1];
        if (last && last.type === type && (index === undefined || last.index === index)) {
            last.content += text;
        } else {
            this.renderedParts.push({ type, content: text, index });
        }
    }

    flush() {
        while (this.queue.length > 0) {
            const c = this.queue.shift()!;
            this.appendToRendered(c.type, c.content, c.index);
        }
        if (this.animationFrame) {
            cancelAnimationFrame(this.animationFrame);
            this.animationFrame = null;
        }
        this.lastFrameTime = null;
        this.fractionalChars = 0;
        this.notify(true);
    }
}

export function useStreamBuffer() {
    const ref = useRef<StreamBuffer | null>(null);
    if (
        ref.current === null ||
        typeof (ref.current as any).beginStream !== 'function' ||
        typeof (ref.current as any).endStream !== 'function'
    ) {
        ref.current = new StreamBuffer();
    }
    return ref.current;
}
