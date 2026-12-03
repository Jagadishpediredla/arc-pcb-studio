/**
 * Deterministic Distillation & Formatting Helpers for Project Memory Pipeline
 */

import { MEMORY_SUMMARY_MAX_UTF8_BYTES } from './memoryPrompts';
import type { ProjectMemoryState, StageOneRecord } from './projectMemoryStore';
import { redactSecrets, sanitizeSlug } from './secretRedactor';

const PHASE1_RENDER_MAX_CHARS = 28_000;

export interface RawChatMessageLike {
    id?: string;
    role: string;
    text?: string;
    content?: any;
    timestamp?: number;
    isCompactionCheckpoint?: boolean;
    parts?: Array<{ type?: string; content?: string; steps?: Array<{ tool?: string; title?: string; details?: any }> }>;
    steps?: Array<{ tool?: string; title?: string; details?: any }>;
}

export function fastHash(text: string): string {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
}

export function utf8Truncate(text: string, maxBytes: number): string {
    const encoder = new TextEncoder();
    if (encoder.encode(text).length <= maxBytes) return text;
    let end = Math.min(text.length, maxBytes);
    while (end > 0 && encoder.encode(text.slice(0, end)).length > maxBytes) {
        end -= Math.max(1, Math.floor((encoder.encode(text.slice(0, end)).length - maxBytes) / 2));
    }
    return text.slice(0, Math.max(0, end)).trimEnd() + '\n';
}

export function extractMessageText(msg: RawChatMessageLike): string {
    if (typeof msg.text === 'string' && msg.text.trim()) return msg.text;
    if (typeof msg.content === 'string' && msg.content.trim()) return msg.content;
    if (Array.isArray(msg.content)) {
        return msg.content
            .filter((p: any) => p?.type === 'text' && typeof p?.text === 'string')
            .map((p: any) => p.text)
            .join('\n');
    }
    if (Array.isArray(msg.parts)) {
        const chunks: string[] = [];
        for (const p of msg.parts) {
            if (p.type === 'text' && p.content) chunks.push(p.content);
            if (p.type === 'tool_group' && Array.isArray(p.steps)) {
                const names = p.steps.map(s => s.tool || s.title).filter(Boolean);
                if (names.length > 0) chunks.push(`[Tools: ${names.join(', ')}]`);
            }
        }
        return chunks.join('\n');
    }
    return '';
}

export function renderRolloutTranscript(messages: RawChatMessageLike[]): string {
    const lines: string[] = [];
    for (const msg of messages) {
        if (msg.isCompactionCheckpoint) continue;
        const role = msg.role === 'model' ? 'ASSISTANT' : String(msg.role || 'user').toUpperCase();
        if (role === 'SYSTEM') continue;
        const rawText = extractMessageText(msg).trim();
        if (!rawText) continue;
        const safeText = redactSecrets(rawText);
        const clipped = safeText.length > 1800 ? `${safeText.slice(0, 1400)}\n...[clipped]...\n${safeText.slice(-300)}` : safeText;
        lines.push(`${role}: ${clipped}`);
    }
    const joined = lines.join('\n\n');
    if (joined.length <= PHASE1_RENDER_MAX_CHARS) return joined;
    const head = joined.slice(0, Math.floor(PHASE1_RENDER_MAX_CHARS * 0.35));
    const tail = joined.slice(-Math.floor(PHASE1_RENDER_MAX_CHARS * 0.6));
    return `${head}\n\n[... middle turns truncated for extraction ...]\n\n${tail}`;
}

export function parseStageOneJson(
    raw: string
): { rollout_slug: string; raw_memory: string; rollout_summary: string } | null {
    const cleaned = raw
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
        const obj = JSON.parse(cleaned.slice(start, end + 1));
        if (typeof obj !== 'object' || !obj) return null;
        return {
            rollout_slug: typeof obj.rollout_slug === 'string' ? obj.rollout_slug.trim() : '',
            raw_memory: typeof obj.raw_memory === 'string' ? obj.raw_memory.trim() : '',
            rollout_summary: typeof obj.rollout_summary === 'string' ? obj.rollout_summary.trim() : '',
        };
    } catch {
        return null;
    }
}

export function buildDeterministicStageOne(
    sessionId: string,
    messages: RawChatMessageLike[]
): { rollout_slug: string; raw_memory: string; rollout_summary: string } {
    const userMsgs = messages
        .filter(m => m.role === 'user' && !m.isCompactionCheckpoint)
        .map(m => redactSecrets(extractMessageText(m).trim()))
        .filter(Boolean);
    const assistantMsgs = messages
        .filter(m => (m.role === 'model' || m.role === 'assistant') && !m.isCompactionCheckpoint)
        .map(m => redactSecrets(extractMessageText(m).trim()))
        .filter(Boolean);

    if (userMsgs.length === 0) {
        return { rollout_slug: '', raw_memory: '', rollout_summary: '' };
    }

    const firstReq = userMsgs[0].replace(/\s+/g, ' ').slice(0, 120);
    const slug = sanitizeSlug(firstReq.split(/\s+/).slice(0, 6).join('-'), sanitizeSlug(sessionId, 'chat'));
    const allText = [...userMsgs, ...assistantMsgs].join('\n');
    const fileMatches = Array.from(
        new Set(allText.match(/[a-zA-Z0-9_\-./]+\.(?:tsx?|jsx?|rs|py|ino|cpp|h|hpp|json|md|kicad_sch|kicad_pcb)\b/g) || [])
    ).slice(0, 18);

    const userBullets = userMsgs.slice(0, 6).map(u => `- ${u.replace(/\s+/g, ' ').slice(0, 220)}`);
    const lastOutcome = assistantMsgs.length > 0
        ? assistantMsgs[assistantMsgs.length - 1].replace(/\s+/g, ' ').slice(0, 320)
        : 'No final assistant summary captured.';

    const summary = [
        `# Session Rollout Summary (${sessionId})`,
        '',
        '## User Requests',
        ...userBullets,
        '',
        ...(fileMatches.length > 0 ? ['## Referenced Files', ...fileMatches.map(f => `- \`${f}\``), ''] : []),
        '## Latest State',
        lastOutcome,
    ].join('\n');

    const rawMemory = [
        `Task intent: ${firstReq}`,
        fileMatches.length > 0 ? `Files touched/referenced: ${fileMatches.slice(0, 8).join(', ')}` : '',
        `Latest outcome: ${lastOutcome.slice(0, 220)}`,
    ].filter(Boolean).join('\n');

    return { rollout_slug: slug, raw_memory: rawMemory, rollout_summary: summary };
}

export function buildDeterministicMemorySummary(params: {
    projectName: string;
    records: StageOneRecord[];
    adHocNotes: Array<{ filename: string; content: string }>;
    archives: ProjectMemoryState['archives'];
}): string {
    const lines: string[] = [
        'v1',
        '',
        '## User Profile',
        `- Active workspace project: ${params.projectName}`,
        '',
        '## User preferences',
    ];

    if (params.adHocNotes.length > 0) {
        for (const note of params.adHocNotes.slice(-12)) {
            const firstLine = note.content.split(/\r?\n/).find(l => l.trim() && !l.startsWith('Created:') && !l.startsWith('Tags:')) || note.filename;
            const bodySnippet = note.content
                .split(/\r?\n/)
                .filter(l => l.trim() && !l.startsWith('#') && !l.startsWith('Created:') && !l.startsWith('Tags:'))
                .join(' ')
                .slice(0, 220);
            lines.push(`- ${firstLine.replace(/^#+\s*/, '')}: ${bodySnippet} [ad-hoc note]`);
        }
    } else {
        lines.push('- Follow explicit user instructions in the current session.');
    }

    lines.push(
        '',
        '## General Tips',
        '- Inspect `rollout_summaries/` or `archives/` with `memory_search` / `memory_read` before guessing historical decisions.',
        '',
        "## What's in Memory"
    );

    const byDate = new Map<string, StageOneRecord[]>();
    for (const rec of params.records.slice(0, 18)) {
        const d = new Date(rec.sourceUpdatedAt || rec.generatedAt).toISOString().slice(0, 10);
        const list = byDate.get(d) || [];
        list.push(rec);
        byDate.set(d, list);
    }

    for (const [date, recs] of Array.from(byDate.entries()).sort((a, b) => b[0].localeCompare(a[0]))) {
        lines.push('', `### ${date}`);
        for (const rec of recs) {
            const oneLine = (rec.rawMemory || rec.summaryPreview || rec.rolloutSlug)
                .replace(/\s+/g, ' ')
                .slice(0, 180);
            lines.push(`- rollout_summaries/${rec.rolloutFilename} — ${oneLine}; session_id=${rec.sessionId}`);
        }
    }

    if (params.archives.length > 0) {
        lines.push('', '### Archived Compacted Spans');
        for (const arch of params.archives.slice(-10).reverse()) {
            lines.push(`- ${arch.path} — ${arch.summary} (${arch.messageCount} msgs); session_id=${arch.sessionId}`);
        }
    }

    return utf8Truncate(lines.join('\n'), MEMORY_SUMMARY_MAX_UTF8_BYTES);
}
