/**
 * fullscreenAgentProgress.ts
 *
 * Derives a compact, real-time 2-line progress summary from live ChatSidebar
 * execution state (streaming buffer, reasoning, tool steps, errors, queue).
 */

import { AgentStep, ChatMessage, MessagePart } from '../../../types';
import { extractActiveToolTitle } from '../../../services/tools/toolTitleSchema';

export interface FullscreenAgentProgressInput {
    isLoading: boolean;
    cloudRunStatus?: string;
    displayStatus?: string;
    reasoningText?: string;
    history: ChatMessage[];
    streamedParts?: Array<{ type: string; content: string }>;
    queuedCount?: number;
    agentLabel?: string;
}

export interface FullscreenAgentProgress {
    line1: string;
    line2: string;
    isActive: boolean;
    hasError: boolean;
}

function cleanSingleLine(raw: string): string {
    if (!raw) return '';
    return raw
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/[`*_#>\[\]]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Extracts the first small conversational message from the agent (recent turn),
 * explicitly filtering out tool calls, JSON payloads, thought processes, and file locations.
 */
export function extractFirstSmallAgentMessage(
    msg?: ChatMessage,
    streamedText?: string
): string {
    let rawContent = '';

    if (streamedText && streamedText.trim()) {
        rawContent = streamedText;
    } else if (msg) {
        if (Array.isArray(msg.parts) && msg.parts.length > 0) {
            const textParts = msg.parts
                .filter((p): p is { type: 'text'; content: string; order: number; thought?: boolean } => 
                    p.type === 'text' && !p.thought && Boolean(p.content)
                )
                .map((p) => p.content);
            if (textParts.length > 0) {
                rawContent = textParts.join('\n');
            }
        }
        if (!rawContent && msg.text) {
            rawContent = msg.text;
        }
        if (!rawContent && msg.taskSummary) {
            rawContent = msg.taskSummary;
        }
    }

    if (!rawContent || !rawContent.trim()) {
        return '';
    }

    // Strip thoughts, code blocks, tool invocations, JSON payloads, file paths
    const cleaned = rawContent
        .replace(/<thought[\s\S]*?<\/thought>/gi, ' ')
        .replace(/<think[\s\S]*?<\/think>/gi, ' ')
        .replace(/<invoke[\s\S]*?<\/invoke>/gi, ' ')
        .replace(/<call:[^>]+>/gi, ' ')
        .replace(/```[\s\S]*?```/g, ' ')
        // Remove raw JSON objects or tool call signatures
        .replace(/\{[\s\S]*?"(?:tool|action|command|function)"[\s\S]*?\}/gi, ' ')
        // Remove markdown file/link targets with file:// or absolute paths
        .replace(/\[([^\]]+)\]\((?:file:\/\/\/|[a-zA-Z]:|\/)[^\)]+\)/g, '')
        .replace(/\[([^\]]+)\]\([^\)]+\)/g, '$1')
        // Remove Windows or Unix file paths: C:\..., /work/..., etc.
        .replace(/(?:[a-zA-Z]:[\\/][^\s\r\n'"]+)/g, '')
        .replace(/(?:\/(?:Users|work|src|app|var|tmp)[\\/][^\s\r\n'"]+)/g, '')
        // Remove Markdown headings and list markers
        .replace(/^[\s]*[#*>-]+\s+/gm, '')
        // Remove markdown formatting characters
        .replace(/[`*_~#|]/g, '')
        .trim();

    if (!cleaned) return '';

    // Split into sentences / lines to locate the FIRST small message, preserving punctuation
    const sentences = (cleaned.match(/[^.!?\r\n]+(?:[.!?]+|$)/g) || [cleaned])
        .map((s) => s.replace(/\s+/g, ' ').trim())
        .filter((s) => {
            if (!s || s.length < 3) return false;
            if (/^[-=_*]{3,}$/.test(s)) return false;
            if (/^(?:Done|Running|Executing|Tool|Action|Step \d+|Task|File|Path):/i.test(s)) return false;
            return /[a-zA-Z]{2,}/.test(s);
        });

    if (sentences.length === 0) return '';

    let firstMsg = sentences[0];
    if (firstMsg.length > 95) {
        firstMsg = firstMsg.slice(0, 92).trim() + '...';
    }

    return firstMsg;
}

function collectMessageSteps(msg?: ChatMessage): AgentStep[] {
    if (!msg) return [];
    const steps: AgentStep[] = [];
    if (Array.isArray(msg.steps)) {
        steps.push(...msg.steps);
    }
    if (Array.isArray(msg.parts)) {
        for (const part of msg.parts as MessagePart[]) {
            if (part.type === 'tool_group' && Array.isArray(part.steps)) {
                steps.push(...part.steps);
            }
        }
    }
    return steps;
}

function formatStepTitle(step: AgentStep): string {
    const explicitFromArgs = extractActiveToolTitle(step.details?.args || {});
    if (explicitFromArgs) {
        return cleanSingleLine(explicitFromArgs);
    }
    const explicit = step.title;
    if (explicit && typeof explicit === 'string' && explicit.trim()) {
        return cleanSingleLine(explicit);
    }
    const toolName = step.tool || 'Working';
    const rawPath =
        step.details?.args?.path ||
        step.details?.args?.file_path ||
        step.details?.args?.filename;
    const fileName = rawPath ? String(rawPath).split(/[\\/]/).pop() : '';
    return fileName ? `${toolName} · ${fileName}` : toolName;
}

function formatDuration(durationMs?: number): string {
    if (!durationMs || durationMs <= 0) return '';
    const sec = Math.max(1, Math.round(durationMs / 1000));
    if (sec >= 60) {
        const mins = Math.floor(sec / 60);
        const rem = sec % 60;
        return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
    }
    return `${sec}s`;
}

export function deriveFullscreenAgentProgress(
    input: FullscreenAgentProgressInput
): FullscreenAgentProgress {
    const {
        isLoading,
        cloudRunStatus = 'idle',
        reasoningText = '',
        history,
        streamedParts = [],
        queuedCount = 0,
        agentLabel = 'Agent',
    } = input;

    const lastModelMsg = [...history]
        .reverse()
        .find((m) => m.role === 'model' || m.isStreaming || m.isError);

    const streamedText = streamedParts
        .filter((p) => p.type === 'text' && p.content)
        .map((p) => p.content)
        .join('\n');

    const streamedThought = streamedParts
        .filter((p) => p.type === 'thought' && p.content)
        .map((p) => p.content)
        .join('\n');

    const streamedPhase = [...streamedParts]
        .reverse()
        .find((p) => p.type === 'phase' && p.content)?.content;

    if (isLoading || lastModelMsg?.isStreaming) {
        const steps = collectMessageSteps(lastModelMsg);
        const runningStep = [...steps]
            .reverse()
            .find((s) => s.status === 'running' || s.status === 'pending');

        const latestCompletedStep = [...steps]
            .reverse()
            .find((s) => s.status === 'complete');

        const msgPhase = lastModelMsg?.parts
            ?.slice()
            .reverse()
            .find((p) => p.type === 'phase');

        let line1 = `${agentLabel} · Thinking`;
        if (runningStep) {
            line1 = formatStepTitle(runningStep);
        } else if (streamedPhase) {
            line1 = cleanSingleLine(streamedPhase);
        } else if (msgPhase && 'content' in msgPhase && msgPhase.content) {
            line1 = cleanSingleLine(String(msgPhase.content));
        } else if (cloudRunStatus === 'executing_tools') {
            line1 = `${agentLabel} · Executing tools`;
        } else if (streamedText.trim() || lastModelMsg?.text?.trim()) {
            line1 = `${agentLabel} · Writing response`;
        }

        const queueSuffix = queuedCount > 0 ? ` (${queuedCount} queued)` : '';
        const agentFirstMsg = extractFirstSmallAgentMessage(lastModelMsg, streamedText);
        const candidateDetail =
            agentFirstMsg ||
            (queuedCount > 0 ? `${queuedCount} queued instruction${queuedCount > 1 ? 's' : ''}` : 'Analyzing workspace and planning changes');

        return {
            line1: `${line1}${queueSuffix}`.trim(),
            line2: candidateDetail,
            isActive: true,
            hasError: false,
        };
    }

    if (lastModelMsg?.isError || lastModelMsg?.errorMessage) {
        const errDetail =
            extractFirstSmallAgentMessage(lastModelMsg) ||
            cleanSingleLine(lastModelMsg.errorMessage || lastModelMsg.text || 'Turn encountered an issue');
        return {
            line1: `${agentLabel} · Turn failed`,
            line2: errDetail,
            isActive: false,
            hasError: true,
        };
    }

    if (lastModelMsg) {
        const dur = formatDuration(
            lastModelMsg.durationMs || (lastModelMsg.usage as any)?.totalLatencyMs
        );
        const line1 = dur ? `${agentLabel} · Completed in ${dur}` : `${agentLabel} · Ready`;
        const summaryLine =
            extractFirstSmallAgentMessage(lastModelMsg) ||
            'Ready for next instruction';
        return {
            line1,
            line2: summaryLine,
            isActive: false,
            hasError: false,
        };
    }

    return {
        line1: `${agentLabel} · Ready`,
        line2: 'Type, attach files, or use /commands',
        isActive: false,
        hasError: false,
    };
}
