/**
 * ADK Chat Message Operations & Reconciliation
 * Implements deterministic message sorting, diffing, operation generation, and CRDT-like reconciliation.
 */

export function getMessageId(message: any): string {
    if (!message || typeof message !== 'object') return '';
    return String(message.id || message._id || '').trim();
}

export function getMessageTimestamp(message: any): number {
    const raw = message?.timestamp ?? message?.createdAt ?? 0;
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim()) {
        const parsed = Date.parse(raw);
        if (!Number.isNaN(parsed)) return parsed;
    }
    return 0;
}

export function getMessageSequence(message: any): number | null {
    const raw = message?.sequence ?? message?.order_index ?? message?.client_seq;
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim()) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return parsed;
    }
    return null;
}

export function mustUseSnapshotSync(currentMessages: any[], targetMessages: any[]): boolean {
    return !canDiffMessagesById(currentMessages) || !canDiffMessagesById(targetMessages);
}

export function canDiffMessagesById(messages: any[]): boolean {
    const ids = new Set<string>();
    for (const message of Array.isArray(messages) ? messages : []) {
        const messageId = getMessageId(message);
        if (!messageId) return false;
        if (ids.has(messageId)) return false;
        ids.add(messageId);
    }
    return true;
}

export function serializeComparableMessage(message: any): string {
    try {
        return JSON.stringify(message ?? null);
    } catch {
        return String(message ?? '');
    }
}

export function applyChatOps(messages: any[], ops: any[]): any[] {
    let current = Array.isArray(messages) ? [...messages] : [];

    for (const rawOp of ops || []) {
        const opType = String(rawOp?.op_type || rawOp?.op || '').toLowerCase();
        const payload = rawOp?.payload || {};
        const opMsgId = String(rawOp?.msg_id || rawOp?.message_id || '').trim();

        if (opType === 'snapshot_replace' || opType === 'replace_snapshot' || opType === 'replace_history') {
            const nextMessages = payload?.messages ?? rawOp?.messages;
            if (Array.isArray(nextMessages)) current = nextMessages;
            continue;
        }

        if (opType === 'clear_history' || opType === 'clear') {
            current = [];
            continue;
        }

        if (opType === 'delete_message' || opType === 'remove_message' || opType === 'delete') {
            const targetId = opMsgId || String(payload?.msg_id || payload?.message_id || '').trim();
            if (!targetId) continue;
            current = current.filter((m: any) => getMessageId(m) !== targetId);
            continue;
        }

        const msg = rawOp?.message ?? payload?.message ?? (Object.keys(payload).length > 0 ? payload : null);
        if (!msg || typeof msg !== 'object') continue;
        const msgId = opMsgId || getMessageId(msg);
        if (!msgId) {
            current = [...current, msg];
            continue;
        }

        let replaced = false;
        current = current.map((m: any) => {
            if (getMessageId(m) === msgId) {
                replaced = true;
                return msg;
            }
            return m;
        });
        if (!replaced) current = [...current, msg];
    }

    return current;
}

export function buildChatSaveOps(
    currentMessages: any[],
    targetMessages: any[],
    deviceId: string,
    strategy: 'delta' | 'snapshot'
): Array<Record<string, any>> {
    const clientTs = new Date().toISOString();
    if (strategy === 'snapshot') {
        return [{
            op_id: `snapshot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            op_type: 'snapshot_replace',
            payload: { messages: targetMessages },
            client_ts: clientTs,
            device_id: deviceId,
        }];
    }

    const current = Array.isArray(currentMessages) ? currentMessages : [];
    const target = Array.isArray(targetMessages) ? targetMessages : [];
    if (target.length === 0) {
        if (current.length === 0) return [];
        return [{
            op_id: `clear-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            op_type: 'clear_history',
            payload: {},
            client_ts: clientTs,
            device_id: deviceId,
        }];
    }

    const currentById = new Map<string, any>();
    for (const message of current) {
        currentById.set(getMessageId(message), message);
    }
    const targetById = new Map<string, any>();
    for (const message of target) {
        targetById.set(getMessageId(message), message);
    }

    const ops: Array<Record<string, any>> = [];
    for (const [messageId] of currentById.entries()) {
        if (!targetById.has(messageId)) {
            ops.push({
                op_id: `delete-${messageId}-${Math.random().toString(36).slice(2, 8)}`,
                op_type: 'delete_message',
                msg_id: messageId,
                payload: { message_id: messageId },
                client_ts: clientTs,
                device_id: deviceId,
            });
        }
    }

    const upserts = [...target]
        .filter((message) => {
            const messageId = getMessageId(message);
            const currentMessage = currentById.get(messageId);
            if (!currentMessage) return true;
            return serializeComparableMessage(currentMessage) !== serializeComparableMessage(message);
        })
        .sort((a, b) => {
            const seqA = getMessageSequence(a) ?? Number.MAX_SAFE_INTEGER;
            const seqB = getMessageSequence(b) ?? Number.MAX_SAFE_INTEGER;
            if (seqA !== seqB) return seqA - seqB;
            return getMessageTimestamp(a) - getMessageTimestamp(b);
        });

    for (const message of upserts) {
        const messageId = getMessageId(message);
        ops.push({
            op_id: `upsert-${messageId}-${Math.random().toString(36).slice(2, 8)}`,
            op_type: 'upsert_message',
            msg_id: messageId,
            payload: { message },
            client_ts: clientTs,
            device_id: deviceId,
        });
    }

    return ops;
}

export function reconcileMessagesById(localMessages: any[], remoteMessages: any[]): any[] {
    const merged = new Map<string, any>();
    const makeKey = (message: any) => {
        const id = getMessageId(message);
        return id || `synthetic:${String(message?.role || '')}:${String(message?.text || message?.content || '')}:${getMessageSequence(message) ?? getMessageTimestamp(message)}`;
    };
    const upsert = (message: any) => {
        const key = makeKey(message);
        const existing = merged.get(key);
        if (!existing) {
            merged.set(key, message);
            return;
        }
        const currentSeq = getMessageSequence(message);
        const existingSeq = getMessageSequence(existing);
        if (currentSeq !== null && existingSeq !== null && currentSeq >= existingSeq) {
            merged.set(key, message);
            return;
        }
        if (getMessageTimestamp(message) >= getMessageTimestamp(existing)) {
            merged.set(key, message);
        }
    };

    for (const message of Array.isArray(localMessages) ? localMessages : []) upsert(message);
    for (const message of Array.isArray(remoteMessages) ? remoteMessages : []) upsert(message);

    const ordered: any[] = [];
    const used = new Set<string>();
    const preferred = (Array.isArray(remoteMessages) && remoteMessages.length > 0) ? remoteMessages : localMessages;
    for (const message of Array.isArray(preferred) ? preferred : []) {
        const key = makeKey(message);
        const finalMessage = merged.get(key);
        if (!finalMessage || used.has(key)) continue;
        used.add(key);
        ordered.push(finalMessage);
    }
    for (const [key, message] of merged.entries()) {
        if (used.has(key)) continue;
        used.add(key);
        ordered.push(message);
    }

    const allHaveSequence = ordered.every((message) => getMessageSequence(message) !== null);
    if (!allHaveSequence) return ordered;

    return [...ordered].sort((a, b) => {
        const seqA = getMessageSequence(a) ?? 0;
        const seqB = getMessageSequence(b) ?? 0;
        if (seqA !== seqB) return seqA - seqB;
        return getMessageTimestamp(a) - getMessageTimestamp(b);
    });
}
