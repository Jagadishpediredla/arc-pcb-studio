/**
 * Unified Compaction Helpers, Constants & Model Window Heuristics
 *
 * Single source of truth for token estimation, Codex compaction templates,
 * context-overflow detection, deterministic fallback summarization, and
 * ChatMessage <-> ModelMessage checkpoint conversion.
 */

import type { ChatMessage } from '../../../types';
import type { ExtractedEntities, MessageContentPart, ModelMessage } from '../types';

export const DEFAULT_TOKEN_COMPACT_THRESHOLD = 200_000;
export const DEFAULT_SOFT_TOKEN_COMPACT_THRESHOLD = 185_000;
export const COMPACT_RECENT_TOKEN_BUDGET = 20_000;
export const INTRO_MESSAGES_PRESERVE = 2;
export const MIN_COMPRESSION_INTERVAL_MS = 60_000;
export const MAX_COMPRESS_FAILURES = 5;
export const LOCAL_PERSIST_THRESHOLD = 15_000;
export const MAX_TOOL_RESULT_PREVIEW_CHARS = 800;
export const DEFAULT_TOKEN_PRUNE_THRESHOLD = 32_000;
export const KEEP_RECENT_PER_TOOL_NORMAL = 2;
export const KEEP_RECENT_PER_TOOL_AFTER_GAP = 1;
export const SESSION_GAP_THRESHOLD_MS = 300_000;
export const RECENT_MESSAGES_PRESERVE = 6;

export const COMPACTABLE_TOOLS = new Set<string>([
    'read_file',
    'list_dir',
    'grep_search',
    'find_files',
    'query_datasheet',
    'web_search',
    'memory_read',
    'memory_search',
]);

export const SUMMARY_PREFIX =
`Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:`;

export const CODEX_SUMMARIZATION_PROMPT = `<identity>
You are performing an authoritative CONTEXT CHECKPOINT COMPACTION for Arc IDE. Create a crisp, structured, technically complete handoff summary for the AI model that will resume this exact session seamlessly.
</identity>

<strict_execution_rules>
1. ZERO TOOL CALLS: You are in CONTEXT COMPRESSION MODE. Emit ABSOLUTELY ZERO TOOL CALLS.
2. DIRECT OUTPUT: Output ONLY the structured handoff summary inside <compressed_context>...</compressed_context>.
3. FAITHFUL EVIDENCE: Preserve exact file paths, symbol names, commands, pin assignments, verified errors/fixes, and explicit user directives/constraints. Never invent completed steps.
</strict_execution_rules>

<output_format>
<compressed_context>
## Session Snapshot & Objective
[Concise overview of user objective, completed milestones, and current trajectory]

## User Directives & Remembered Constraints
- [explicit user preferences, rules, and rejected approaches]

## Hardware & Technical Map
- Board: [exact model or (none)]
- Pins: [pin assignments, PWM, ADC or (none)]
- Components: [sensors/actuators/ICs or (none)]
- Buses & Protocols: [I2C addresses, SPI speeds, baud rates or (none)]

## Tools Executed & Problems Solved
- Tools Used: [key tools executed and verified outcomes]
- Errors & Fixes: [specific compiler/runtime errors and verified solutions applied]

## Code Architecture & Files
- [file]: [purpose and concrete changes made]

## Active State & Immediate Next Steps
- [exact pending work and immediate next step to continue without repeating completed work]
</compressed_context>
</output_format>`;

export const ENTITY_PATTERNS: Record<string, RegExp> = {
    boards: /(?:arduino\s*\w+|esp32[\w-]*|esp8266|stm32[\w-]*|teensy[\w-]*|nano|uno|mega|due|leonardo|micro|rp2040|pico)/gi,
    sensors: /(?:dht\d+|bme\d+|bmp\d+|mpu\d+|hc-sr\d+|ldr|pir|ir|ultrasonic|accelerometer|gyroscope|oled|tft|lcd|ds18b20)/gi,
    pins: /(?:pin\s*\d+|gpio\s*\d+|a\d+|d\d+|digital\s*\d+|analog\s*\d+)/gi,
    libraries: /#include\s*[<"]([^>"]+)[>"]/gi,
    errors: /(?:error|warning|failed|undefined|not found|cannot|invalid|panic|exception)/gi,
    files: /([a-zA-Z0-9_\-./]+\.(?:ino|cpp|h|c|hpp|py|tsx?|jsx?|rs|json|md|kicad_sch|kicad_pcb))/gi,
};

/**
 * Computes a model-aware hard compaction threshold so smaller-window models
 * compact BEFORE hitting provider 400 context_length_exceeded errors.
 */
export function resolveModelCompactThreshold(
    modelId?: string,
    configuredThreshold: number = DEFAULT_TOKEN_COMPACT_THRESHOLD
): number {
    const m = (modelId || '').toLowerCase();
    if (!m || m === 'default') return configuredThreshold;

    let windowLimit = 200_000;
    if (m.includes('deepseek') || m.includes('qwen') || m.includes('llama') || m.includes('mistral')) {
        windowLimit = 128_000;
    } else if (m.includes('gpt-4o') || m.includes('gpt-4.1') || m.includes('o3') || m.includes('o4')) {
        windowLimit = 128_000;
    } else if (m.includes('claude')) {
        windowLimit = 200_000;
    } else if (m.includes('gemini')) {
        windowLimit = 240_000; // Cap effective active prompt well below 1M for speed/quality
    }

    const adaptiveCap = Math.floor(windowLimit * 0.82);
    return Math.min(configuredThreshold, adaptiveCap);
}

/**
 * Detects context-window / prompt-too-long provider errors across OpenAI, OpenRouter,
 * Anthropic, Gemini, DeepSeek, and River AI so AgentRuntimeLoop can compact & retry.
 */
export function isContextLengthExceededError(err: unknown): boolean {
    const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
    return (
        msg.includes('context_length_exceeded') ||
        msg.includes('maximum context length') ||
        msg.includes('context window') ||
        msg.includes('prompt is too long') ||
        msg.includes('input is too long') ||
        msg.includes('too many tokens') ||
        msg.includes('exceeds the maximum number of tokens') ||
        msg.includes('token limit') ||
        msg.includes('request too large') ||
        (msg.includes('413') && msg.includes('token'))
    );
}

export function getMessageText(content?: string | MessageContentPart[] | null): string {
    if (!content) return '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map(p => ('text' in p ? p.text : '')).join('');
    }
    return String(content);
}

export function estimateStringTokens(text?: string | null): number {
    if (!text) return 0;
    return Math.ceil(text.length / 3.7);
}

export function estimateMessageTokens(msg: ModelMessage): number {
    let tokens = 4;
    tokens += estimateStringTokens(getMessageText(msg.content));
    if (msg.thought) tokens += estimateStringTokens(msg.thought);
    if (msg.tool_calls) {
        for (const tc of msg.tool_calls) {
            tokens += 8;
            tokens += estimateStringTokens(tc.function.name);
            tokens += estimateStringTokens(tc.function.arguments);
        }
    }
    return tokens;
}

export function estimateConversationTokens(messages: ModelMessage[]): number {
    let total = 0;
    for (const m of messages) total += estimateMessageTokens(m);
    return total;
}

export function stripVerboseContent(content?: string | MessageContentPart[] | null): string {
    const text = getMessageText(content);
    if (!text) return '';
    return text.replace(/```[\s\S]{300,}?```/g, (match) => {
        const snippet = match.slice(0, 200);
        return `${snippet}\n... [code block omitted for compaction] ...\n\`\`\``;
    });
}

export function extractEmbeddedEntities(messages: ModelMessage[]): ExtractedEntities {
    const combined = messages.map(m => getMessageText(m.content)).join('\n');
    const unique = (re: RegExp, max = 16): string[] => {
        const set = new Set<string>();
        const matches = combined.match(re) || [];
        for (const item of matches) {
            set.add(item.trim());
            if (set.size >= max) break;
        }
        return Array.from(set);
    };

    const libraries = new Set<string>();
    let libMatch: RegExpExecArray | null;
    const libRe = new RegExp(ENTITY_PATTERNS.libraries.source, 'gi');
    while ((libMatch = libRe.exec(combined)) !== null) {
        if (libMatch[1]) libraries.add(libMatch[1].trim());
        if (libraries.size >= 16) break;
    }

    const errors: string[] = [];
    const decisions: string[] = [];
    for (const line of combined.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.length > 220) continue;
        if (errors.length < 8 && /\b(error|failed|exception|undefined|panic)\b/i.test(trimmed)) {
            errors.push(trimmed);
        }
        if (decisions.length < 8 && /\b(decided|fixed|using|configured|switched to|must not|never)\b/i.test(trimmed)) {
            decisions.push(trimmed);
        }
    }

    return {
        boards: unique(ENTITY_PATTERNS.boards, 10),
        sensors: unique(ENTITY_PATTERNS.sensors, 12),
        pins: unique(ENTITY_PATTERNS.pins, 16),
        libraries: Array.from(libraries),
        errors,
        decisions,
        files: unique(ENTITY_PATTERNS.files, 20),
    };
}

export function createDeterministicSummary(messages: ModelMessage[], entities: ExtractedEntities): string {
    const userTopics: string[] = [];
    const toolNames = new Set<string>();

    for (const m of messages) {
        if (m.role === 'user') {
            const snippet = getMessageText(m.content).replace(/\s+/g, ' ').trim();
            if (snippet && !snippet.startsWith(SUMMARY_PREFIX.slice(0, 32))) {
                userTopics.push(`- ${snippet.slice(0, 180)}`);
            }
        }
        if (m.tool_calls) {
            for (const tc of m.tool_calls) {
                if (tc.function?.name) toolNames.add(tc.function.name);
            }
        }
        if (m.role === 'tool' && m.name) toolNames.add(m.name);
    }

    const recentTopics = userTopics.slice(-6);
    const toolsList = Array.from(toolNames).slice(0, 20);

    return [
        '<compressed_context>',
        '## Session Snapshot & Objective',
        recentTopics.length > 0 ? recentTopics.join('\n') : '- Continued multi-step technical session.',
        '',
        '## User Directives & Remembered Constraints',
        entities.decisions.length > 0 ? entities.decisions.map(d => `- ${d}`).join('\n') : '- Preserve ongoing session constraints.',
        '',
        '## Hardware & Technical Map',
        `- Board: ${entities.boards.length ? entities.boards.join(', ') : '(none)'}`,
        `- Pins: ${entities.pins.length ? entities.pins.join(', ') : '(none)'}`,
        `- Components: ${entities.sensors.length ? entities.sensors.join(', ') : '(none)'}`,
        `- Libraries: ${entities.libraries.length ? entities.libraries.join(', ') : '(none)'}`,
        '',
        '## Tools Executed & Problems Solved',
        `- Tools Used: ${toolsList.length ? toolsList.join(', ') : '(none)'}`,
        `- Errors & Fixes: ${entities.errors.length ? entities.errors.slice(0, 4).join(' | ') : '(none)'}`,
        '',
        '## Code Architecture & Files',
        entities.files.length > 0 ? entities.files.map(f => `- ${f}`).join('\n') : '- (no files recorded)',
        '',
        '## Active State & Immediate Next Steps',
        '- Continue directly from the preserved recent messages without duplicating completed steps.',
        '</compressed_context>',
    ].join('\n');
}

export function chatMessageToModelMessage(msg: ChatMessage): ModelMessage {
    const role: ModelMessage['role'] =
        msg.role === 'model' ? 'assistant' : msg.role === 'function' ? 'tool' : 'user';
    const textParts: string[] = [];
    if (msg.text) textParts.push(msg.text);
    if (Array.isArray(msg.parts)) {
        for (const p of msg.parts) {
            if (p.type === 'tool_group' && Array.isArray((p as any).steps)) {
                const summary = (p as any).steps
                    .map((s: any) => `${s.tool || s.title || 'tool'}${s.status ? ` (${s.status})` : ''}`)
                    .join(', ');
                if (summary) textParts.push(`[Tools executed: ${summary}]`);
            }
        }
    }
    return {
        role,
        content: textParts.join('\n\n').trim(),
        ...(msg.thought ? { thought: msg.thought } : {}),
    };
}

export function isCompactionCheckpointMessage(msg: ChatMessage): boolean {
    if (msg.isCompactionCheckpoint) return true;
    return typeof msg.text === 'string' && msg.text.startsWith(SUMMARY_PREFIX.slice(0, 48));
}

export function buildCompactionCheckpointChatMessage(params: {
    checkpointText: string;
    archivePath?: string;
    archivedMessageCount: number;
    originalTokens: number;
    compressedTokens: number;
    timestamp?: number;
}): ChatMessage {
    const ts = params.timestamp ?? Date.now();
    return {
        id: `compact_${ts}_${Math.random().toString(36).slice(2, 8)}`,
        role: 'user',
        text: params.checkpointText,
        timestamp: ts,
        isCompactionCheckpoint: true,
        compactionMeta: {
            archivePath: params.archivePath,
            archivedMessageCount: params.archivedMessageCount,
            originalTokens: params.originalTokens,
            compressedTokens: params.compressedTokens,
            compactedAt: ts,
        },
    };
}
