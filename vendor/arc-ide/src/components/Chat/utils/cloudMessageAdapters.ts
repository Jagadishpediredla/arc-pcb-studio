import { ChatMessage } from '../../../types';
import { ContentBlock } from '../../../utils/tokenization';
import {
    getStableMessageSequence,
    getStableMessageTime
} from '../../../utils/chatHistoryUtils';

export const toEpochMs = (value: unknown, fallback: number): number => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'string' && value.trim()) {
        const parsed = Date.parse(value);
        if (!Number.isNaN(parsed)) return parsed;
    }
    return fallback;
};

export const normalizeCloudRoleForDesktop = (raw: any): ChatMessage['role'] | 'system' => {
    const role = String(raw?.role || '').trim().toLowerCase();
    const author = String(raw?.author || '').trim().toLowerCase();

    if (role === 'user' || author === 'user') return 'user';
    if (role === 'assistant' || role === 'model' || role === 'ai' || author === 'arc') return 'model';
    if (role === 'tool' || role === 'function') return 'function';
    if (role === 'system' || author === 'system') return 'system';

    // Fallback based on user object for legacy/ambiguous payloads
    const userId = String(raw?.user?._id ?? raw?.author_id ?? '');
    if (userId === '1') return 'user';
    if (userId === '2' || userId === 'assistant') return 'model';
    if (userId === '3' || userId === 'system') return 'system';

    return 'model'; // Default to model (AI) to ensure AI responses are visible
};

export const normalizeCloudMessageForDesktop = (raw: any, idx: number): ChatMessage & { isSystem?: boolean } => {
    const id = String(raw?.id ?? raw?._id ?? `msg_restored_${idx}`);
    const role = normalizeCloudRoleForDesktop(raw);
    const timestamp = getStableMessageTime(raw) ?? idx;
    const text = typeof raw?.text === 'string'
        ? raw.text
        : (typeof raw?.content === 'string' ? raw.content : '');
    const sequence = getStableMessageSequence(raw, idx);

    return {
        ...(raw || {}),
        id,
        role: role === 'system' ? 'model' : role, // Treat system as model internally if we MUST keep it in ChatMessage, but we will filter it out below
        text,
        timestamp,
        sequence,
        isSystem: role === 'system'
    } as ChatMessage & { isSystem?: boolean };
};

export const createMessageId = (prefix: 'user' | 'model' | 'error' | 'comment' | 'attach' = 'user'): string => (
    `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
);

export const serializeQueuedInstruction = (text: string, blocks?: ContentBlock[]): string => {
    const sections: string[] = [];
    const trimmed = String(text || '').trim();
    if (trimmed) sections.push(trimmed);

    for (const block of blocks || []) {
        const content = String(block?.content || '').trim();
        if (!content) continue;
        let typeStr: string = block.type;
        if (block.type === 'code' && block.metadata?.language) {
            typeStr = `code:${String(block.metadata.language)}`;
        }
        const labelPart = block.label ? `:${block.label}` : '';
        sections.push(`<<BLOCK:${typeStr}${labelPart}>>\n${content}\n<<END>>`);
    }

    return sections.join('\n\n').trim();
};

export const normalizeCloudMessagesForDesktop = (messages: any[]): ChatMessage[] => {
    if (!Array.isArray(messages)) return [];
    return messages
        .filter(m => {
            const role = String(m?.role || '').trim().toLowerCase();
            const author = String(m?.author || '').trim().toLowerCase();
            // Filter out industrial status markers and internal system events
            return role !== 'system' && author !== 'system' && author !== 'internal_status';
        })
        .map((m, idx) => normalizeCloudMessageForDesktop(m, idx));
};

export const serializeDesktopMessageForCloud = (message: ChatMessage): any => {
    const id = String((message as any)?.id ?? (message as any)?._id ?? `msg_${Date.now()}`);
    const role = normalizeCloudRoleForDesktop(message);
    const timestamp = toEpochMs((message as any)?.timestamp ?? (message as any)?.createdAt, Date.now());
    const sequence = getStableMessageSequence(message, 0);

    // Precise user object mapping to prevent role pollution
    const fallbackUser = role === 'user'
        ? { _id: 1, name: 'User' }
        : (role === 'system' ? { _id: 3, name: 'System' } : { _id: 2, name: 'Arc' });

    // Clean parts for ADK Engine:
    // - Keep tool_group for UI display on re-load
    // - Also emit function_call and function_response flat parts so the Go server
    //   can reconstruct the full ADK session history (tool calls/results/thoughts).
    const cleanParts: any[] = [];
    (message.parts || []).forEach(p => {
        if (p.type === 'tool_group') {
            // UI display part — kept for re-rendering the tool timeline
            cleanParts.push({
                type: 'tool_group',
                ...(typeof p.order === 'number' ? { order: p.order } : {}),
                steps: p.steps.map((s: any) => ({
                    ...(s.id ? { id: s.id } : {}),
                    tool: s.tool,
                    ...(s.title ? { title: s.title } : {}),
                    status: s.status,
                    ...(typeof s.passIndex === 'number' ? { passIndex: s.passIndex } : {}),
                    details: {
                        args: s.details?.args,
                        result: s.details?.result,
                        invocationId: s.details?.invocationId,
                        ...(typeof s.details?.durationMs === 'number' ? { durationMs: s.details.durationMs } : {}),
                    }
                }))
            });
            // Structural parts — used by Go server session hydration
            p.steps.forEach((s: any, stepIdx: number) => {
                const callId = s.details?.invocationId || `call_${s.tool}_${stepIdx}`;
                if (s.details?.args && s.tool) {
                    cleanParts.push({
                        type: 'function_call',
                        content: JSON.stringify({ id: callId, name: s.tool, args: s.details.args })
                    });
                }
                if (s.details?.result !== undefined && s.tool) {
                    let resultPayload = typeof s.details.result === 'string'
                        ? { result: s.details.result }
                        : (s.details.result || {});

                    // Context protection: cap runaway logs or strings in historical serialization
                    if (resultPayload && typeof resultPayload === 'object') {
                        if (resultPayload.log && typeof resultPayload.log === 'string' && resultPayload.log.length > 1000) {
                            resultPayload = {
                                ...resultPayload,
                                log: resultPayload.summary || (resultPayload.log.slice(0, 300) + `\n[... log omitted ${resultPayload.log.length - 600} chars ...]\n` + resultPayload.log.slice(-300))
                            };
                        }
                    }

                    cleanParts.push({
                        type: 'function_response',
                        content: JSON.stringify({ id: callId, name: s.tool, result: resultPayload })
                    });
                }
            });
        } else if (p.type === 'text' || p.type === 'thought') {
            cleanParts.push({
                type: p.type,
                content: p.content,
                ...(typeof p.order === 'number' ? { order: p.order } : {}),
                ...(typeof (p as any).passIndex === 'number' ? { passIndex: (p as any).passIndex } : {}),
                ...(p.type === 'thought' ? { duration: (p as any).duration } : {})
            });
        } else {
            cleanParts.push(p);
        }
    });

    const cloudRole = role === 'model' ? 'assistant' : (role === 'function' ? 'tool' : role);

    return {
        id,
        _id: id,
        role: cloudRole,
        text: String((message as any)?.text ?? (message as any)?.content ?? ''),
        thought: message.thought,
        parts: cleanParts,
        attachments: message.attachments,
        timestamp,
        createdAt: timestamp,
        sequence,
        order_index: sequence,
        user: (message as any)?.user || fallbackUser,
    };
};

export const serializeDesktopMessagesForCloud = (messages: ChatMessage[]): any[] => {
    if (!Array.isArray(messages)) return [];
    return messages.map((m) => serializeDesktopMessageForCloud(m));
};
