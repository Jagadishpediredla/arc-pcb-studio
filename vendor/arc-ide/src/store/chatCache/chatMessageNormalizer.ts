import { ChatMessage } from '../../types';
import {
    ensureSequentialHistory,
    getStableMessageSequence,
    getStableMessageTime,
} from '../../utils/chatHistoryUtils';

export const normalizeRole = (raw: any): ChatMessage['role'] | 'system' => {
    const role = String(raw?.role || '').trim().toLowerCase();
    const author = String(raw?.author || '').trim().toLowerCase();
    if (role === 'user' || author === 'user') return 'user';
    if (role === 'assistant' || role === 'model' || role === 'ai' || author === 'arc') return 'model';
    if (role === 'tool' || role === 'function') return 'function';
    if (role === 'system' || author === 'system') return 'system';
    const userId = String(raw?.user?._id ?? raw?.author_id ?? '');
    if (userId === '1') return 'user';
    if (userId === '2' || userId === 'assistant') return 'model';
    if (userId === '3' || userId === 'system') return 'system';
    return 'model';
};

const sanitizeStep = (step: any) => {
    if (!step) return step;
    const isPendingOrRunning = step.status === 'running' || step.status === 'pending';
    if (isPendingOrRunning) {
        const hasResult = step.details?.result !== undefined;
        return {
            ...step,
            status: hasResult ? 'complete' : 'failed',
            details: {
                ...(step.details || {}),
                ...(!hasResult && !step.details?.error ? { error: 'Execution interrupted' } : {}),
            },
        };
    }
    return step;
};

export const normalizeSessionMessages = (messages: any[]): ChatMessage[] => {
    if (!Array.isArray(messages) || messages.length === 0) return [];

    const normalized = messages
        .filter((m) => {
            const role = String(m?.role || '').trim().toLowerCase();
            const author = String(m?.author || '').trim().toLowerCase();
            return role !== 'system' && author !== 'system' && author !== 'internal_status';
        })
        .map((raw, idx) => {
            const id = String(raw?.id ?? raw?._id ?? `msg_restored_${idx}`);
            const role = normalizeRole(raw);
            const timestamp = getStableMessageTime(raw) ?? idx;
            const text =
                typeof raw?.text === 'string'
                    ? raw.text
                    : typeof raw?.content === 'string'
                    ? raw.content
                    : '';
            const sequence = getStableMessageSequence(raw, idx);
            const isStreaming = false;

            const steps = Array.isArray(raw?.steps) ? raw.steps.map(sanitizeStep) : raw?.steps;
            const parts = Array.isArray(raw?.parts)
                ? raw.parts.map((p: any) => {
                      if (p && p.type === 'tool_group' && Array.isArray(p.steps)) {
                          return { ...p, steps: p.steps.map(sanitizeStep) };
                      }
                      return p;
                  })
                : raw?.parts;

            return {
                ...(raw || {}),
                id,
                role: role === 'system' ? 'model' : role,
                text,
                timestamp,
                sequence,
                isStreaming,
                steps,
                parts,
                isSystem: role === 'system',
            } as ChatMessage & { isSystem?: boolean };
        });

    return ensureSequentialHistory(normalized);
};
