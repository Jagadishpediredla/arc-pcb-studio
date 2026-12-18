import React, { useMemo, useState } from 'react';
import { ChatMessage } from '../../../types';

const SYSTEM_NOTIFICATION_PREFIX_RE =
    /(?:^|\n)\s*<SYSTEM_NOTIFICATION>(?:\s|$)|^\s*\[(?:SUBAGENT TASK COMPLETED|BACKGROUND JOB COMPLETED|TASK (?:COMPLETED|FAILED|CANCELLED))\]/i;

export function isSystemNotificationMessage(message?: Partial<ChatMessage> | null): boolean {
    if (!message) return false;
    if ((message as any).isSystemNotification === true) return true;
    const text = message.text || '';
    return SYSTEM_NOTIFICATION_PREFIX_RE.test(text);
}

interface ParsedNotificationSummary {
    headline: string;
    detailLines: string[];
    statusKind: 'success' | 'error' | 'info';
}

export function parseSystemNotification(rawText: string): ParsedNotificationSummary {
    const cleaned = (rawText || '')
        .replace(/<\/?SYSTEM_NOTIFICATION>/gi, '')
        .trim();

    const lines = cleaned
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter((l) => l.trim().length > 0);

    const firstLine = lines[0] || 'System Notification';
    const lower = cleaned.toLowerCase();

    const specialistMatch = cleaned.match(/Specialist:\s*([A-Z0-9_-]+)/i);
    const durationMatch = cleaned.match(/Duration:\s*([0-9.]+s)/i);
    const taskIdMatch = cleaned.match(/Task ID:\s*([^\s|]+)/i);

    let statusKind: 'success' | 'error' | 'info' = 'info';
    if (lower.includes('failed') || lower.includes('error') || lower.includes('cancelled')) {
        statusKind = 'error';
    } else if (lower.includes('completed') || lower.includes('success')) {
        statusKind = 'success';
    }

    let headline = firstLine.replace(/^\[|\]$/g, '').trim();
    if (specialistMatch) {
        const who = specialistMatch[1];
        const dur = durationMatch ? ` (${durationMatch[1]})` : '';
        headline = `System Notification · ${who} task ${statusKind === 'error' ? 'failed' : 'completed'}${dur}`;
    } else if (taskIdMatch) {
        const dur = durationMatch ? ` (${durationMatch[1]})` : '';
        headline = `System Notification · Task ${taskIdMatch[1]} ${statusKind === 'error' ? 'failed' : 'completed'}${dur}`;
    }

    return {
        headline,
        detailLines: lines,
        statusKind,
    };
}

export const SystemNotificationNotice: React.FC<{ message: ChatMessage }> = ({ message }) => {
    const [expanded, setExpanded] = useState(false);
    const parsed = useMemo(() => parseSystemNotification(message.text || ''), [message.text]);

    const dotClass =
        parsed.statusKind === 'success'
            ? 'bg-emerald-400/80'
            : parsed.statusKind === 'error'
            ? 'bg-rose-400/80'
            : 'bg-sky-400/80';

    return (
        <div className="my-1.5 w-full select-none">
            <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl bg-card hover:bg-card-hover border-0 shadow-card text-left transition-colors cursor-pointer"
            >
                <div className="flex items-center gap-2 min-w-0">
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
                    <span className="material-symbols-outlined text-[14px] text-icon-muted shrink-0">
                        notifications
                    </span>
                    <span className="text-[11px] font-medium text-text-primary truncate">
                        {parsed.headline}
                    </span>
                </div>
                <span className="material-symbols-outlined text-[14px] text-text-tertiary shrink-0">
                    {expanded ? 'expand_less' : 'expand_more'}
                </span>
            </button>

            {expanded && parsed.detailLines.length > 0 && (
                <div className="mt-1 px-3 py-2.5 rounded-xl bg-panel border-0 text-[11px] font-mono text-text-secondary shadow-card whitespace-pre-wrap break-words select-text leading-[1.6] max-h-60 overflow-y-auto custom-scrollbar">
                    {parsed.detailLines.join('\n')}
                </div>
            )}
        </div>
    );
};

export default SystemNotificationNotice;
