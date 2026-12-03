import { adkClient } from '../adkClient';

export interface CompanionTransport {
    isCompanionActive: () => boolean;
    sendCompanionFrame: (type: string, payload: any) => boolean;
}

const defaultTransport: CompanionTransport = {
    isCompanionActive: () => adkClient.isCompanionActive(),
    sendCompanionFrame: (type: string, payload: any) => adkClient.sendCompanionFrame(type, payload),
};

const MAX_TOOL_TEXT_LEN = 4000;
const MAX_HISTORY_MESSAGES = 60;
const LIVE_SNAPSHOT_THROTTLE_MS = 65;

function truncateString(val: any, maxLen: number = MAX_TOOL_TEXT_LEN): any {
    if (typeof val !== 'string') return val;
    if (val.length <= maxLen) return val;
    return val.slice(0, maxLen) + '\n... [truncated]';
}

function sanitizeStepForCompanion(step: any): any {
    if (!step || typeof step !== 'object') return step;
    const details = step.details && typeof step.details === 'object'
        ? {
            ...step.details,
            result: truncateString(step.details.result),
            output: truncateString(step.details.output),
            stdout: truncateString(step.details.stdout),
            stderr: truncateString(step.details.stderr),
        }
        : step.details;
    return {
        id: step.id,
        tool: step.tool || step.name,
        status: step.status || 'completed',
        title: step.title,
        timestamp: step.timestamp,
        startedAt: step.startedAt,
        completedAt: step.completedAt,
        durationMs: step.durationMs,
        details,
    };
}

function sanitizePartsForCompanion(parts: any[]): any[] {
    if (!Array.isArray(parts)) return [];
    return parts.map(p => {
        if (!p || typeof p !== 'object') return p;
        if (p.type === 'tool_group') {
            return {
                ...p,
                steps: Array.isArray(p.steps) ? p.steps.map(sanitizeStepForCompanion) : [],
            };
        }
        return {
            type: p.type,
            content: p.content,
            order: p.order,
            duration: p.duration,
        };
    });
}

function sanitizeAttachmentsForCompanion(attachments: any[]): any[] | undefined {
    if (!Array.isArray(attachments) || attachments.length === 0) return undefined;
    return attachments.map(att => ({
        id: att?.id,
        name: att?.name,
        type: att?.type,
        mimeType: att?.mimeType,
        size: att?.size,
        content: typeof att?.content === 'string' && att.content.length <= 8192 ? att.content : undefined,
    }));
}

export function serializeMessageForCompanion(msg: any): any {
    if (!msg || typeof msg !== 'object') return msg;
    const rawDurationMs =
        typeof msg.durationMs === 'number'
            ? msg.durationMs
            : (msg.stats?.durationMs ?? msg.meta?.durationMs);
    return {
        id: msg.id,
        role: msg.role,
        text: msg.text || '',
        timestamp: msg.timestamp || Date.now(),
        sequence: msg.sequence,
        thought: msg.thought,
        thinking: msg.thought || msg.thinking,
        thoughtDurationMs: msg.thoughtDurationMs,
        durationMs: rawDurationMs,
        isStreaming: Boolean(msg.isStreaming),
        model: msg.model || msg.meta?.model,
        provider: msg.provider || msg.meta?.provider,
        usage: msg.usage || msg.meta?.usage,
        costUsd: msg.costUsd ?? msg.stats?.costUsd ?? msg.meta?.costUsd,
        creditsUsed: msg.creditsUsed ?? msg.stats?.creditsUsed ?? msg.meta?.creditsUsed,
        stats: msg.stats,
        steps: Array.isArray(msg.steps) ? msg.steps.map(sanitizeStepForCompanion) : undefined,
        parts: Array.isArray(msg.parts) ? sanitizePartsForCompanion(msg.parts) : undefined,
        attachments: sanitizeAttachmentsForCompanion(msg.attachments),
    };
}

export function serializeMessagesForCompanion(messages: any[], maxCount: number = MAX_HISTORY_MESSAGES): any[] {
    if (!Array.isArray(messages)) return [];
    const slice = messages.length > maxCount ? messages.slice(-maxCount) : messages;
    return slice.map(serializeMessageForCompanion);
}

class CompanionMirrorController {
    private lastLiveEmitAt = 0;
    private pendingTimer: ReturnType<typeof setTimeout> | null = null;
    private pendingMessagePayload: { sessionId: string; msg: any } | null = null;
    private lastStepSignature = '';

    public pushHistorySnapshot(
        sessionId: string,
        projectId: string,
        messages: any[],
        transport: CompanionTransport = defaultTransport
    ): boolean {
        if (!transport.isCompanionActive() || !sessionId) return false;
        return transport.sendCompanionFrame('companion_history', {
            session_id: sessionId,
            project_id: projectId || '',
            messages: serializeMessagesForCompanion(messages),
        });
    }

    public emitTurnStart(
        sessionId: string,
        projectId: string,
        historyWithUserAndPlaceholder: any[],
        transport: CompanionTransport = defaultTransport
    ): boolean {
        if (!transport.isCompanionActive() || !sessionId) return false;
        this.clearPendingSnapshot();
        this.lastStepSignature = '';
        this.pushHistorySnapshot(sessionId, projectId, historyWithUserAndPlaceholder, transport);
        return transport.sendCompanionFrame('chat:stream', {
            event: 'start',
            session_id: sessionId,
            data: { session_id: sessionId },
        });
    }

    public emitLiveMessage(
        sessionId: string,
        msg: any,
        forceImmediate: boolean = false,
        transport: CompanionTransport = defaultTransport
    ): void {
        if (!transport.isCompanionActive() || !sessionId || !msg) return;

        const stepSig = Array.isArray(msg.steps)
            ? msg.steps.map((s: any) => `${s.id}:${s.status}`).join('|')
            : '';
        const stepChanged = stepSig !== this.lastStepSignature;
        if (stepChanged) {
            this.lastStepSignature = stepSig;
        }

        const now = Date.now();
        if (forceImmediate || stepChanged || now - this.lastLiveEmitAt >= LIVE_SNAPSHOT_THROTTLE_MS) {
            this.clearPendingSnapshot();
            this.lastLiveEmitAt = now;
            transport.sendCompanionFrame('chat:stream', {
                event: 'message_snapshot',
                session_id: sessionId,
                data: serializeMessageForCompanion(msg),
            });
            return;
        }

        this.pendingMessagePayload = { sessionId, msg };
        if (!this.pendingTimer) {
            const waitMs = Math.max(10, LIVE_SNAPSHOT_THROTTLE_MS - (now - this.lastLiveEmitAt));
            this.pendingTimer = setTimeout(() => {
                this.pendingTimer = null;
                const pending = this.pendingMessagePayload;
                this.pendingMessagePayload = null;
                if (!pending || !transport.isCompanionActive()) return;
                this.lastLiveEmitAt = Date.now();
                transport.sendCompanionFrame('chat:stream', {
                    event: 'message_snapshot',
                    session_id: pending.sessionId,
                    data: serializeMessageForCompanion(pending.msg),
                });
            }, waitMs);
        }
    }

    public emitStreamEvent(
        event: 'thinking' | 'text' | 'tool_call' | 'tool_result' | 'usage' | 'complete' | 'error',
        sessionId: string,
        data: any,
        transport: CompanionTransport = defaultTransport
    ): boolean {
        if (!transport.isCompanionActive() || !sessionId) return false;
        if (event === 'complete' || event === 'error') {
            this.clearPendingSnapshot();
        }
        return transport.sendCompanionFrame('chat:stream', {
            event,
            session_id: sessionId,
            data,
        });
    }

    public clearPendingSnapshot(): void {
        if (this.pendingTimer) {
            clearTimeout(this.pendingTimer);
            this.pendingTimer = null;
        }
        this.pendingMessagePayload = null;
    }
}

export const companionMirror = new CompanionMirrorController();
