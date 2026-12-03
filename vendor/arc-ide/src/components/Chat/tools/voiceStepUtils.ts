import { AgentStep } from '../../../types';

const VOICE_TOOL_NAMES = new Set(['voice_response', 'voice_output', 'speak_voice']);
const WRAPPER_TOOL_NAMES = new Set(['external_tool_run', 'run_external_tool', 'use_mcp_tool']);

function parseJsonObject(raw: unknown): Record<string, any> | null {
    if (!raw) return null;
    if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, any>;
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, any>;
            }
        } catch {
            return null;
        }
    }
    return null;
}

export function isVoiceResponseStep(step?: Partial<AgentStep> | null): boolean {
    if (!step) return false;
    const rawName = String(step.tool || '').trim().toLowerCase();
    if (VOICE_TOOL_NAMES.has(rawName)) return true;
    if (WRAPPER_TOOL_NAMES.has(rawName)) {
        const args = parseJsonObject(step.details?.args);
        const wrapped = String(args?.tool_name || args?.tool || '').trim().toLowerCase();
        return VOICE_TOOL_NAMES.has(wrapped);
    }
    return false;
}

export function extractVoiceStepArgs(step?: Partial<AgentStep> | null): {
    message: string;
    speakerId: number;
    speed: number;
} {
    const outer = parseJsonObject(step?.details?.args) || {};
    const inner = parseJsonObject(outer.arguments) || parseJsonObject(outer.args) || outer;
    const rawMsg = inner.message ?? inner.text ?? inner.content ?? outer.message ?? outer.text ?? '';
    const message = typeof rawMsg === 'string' ? rawMsg.trim() : '';
    const speakerId = typeof inner.speaker_id === 'number' ? inner.speaker_id : 0;
    const speed = typeof inner.speed === 'number' ? inner.speed : 1.0;
    return { message, speakerId, speed };
}

export function isSubAgentStep(step?: Partial<AgentStep> | null): boolean {
    if (!step) return false;
    const tool = String(step.tool || '').trim().toLowerCase();
    return tool === 'manage_subagents' || tool === 'call_specialist_agent';
}

export type ToolStepSegment =
    | { kind: 'voice'; step: AgentStep }
    | { kind: 'subagent'; steps: AgentStep[]; step: AgentStep }
    | { kind: 'tools'; steps: AgentStep[] };

/**
 * Separates Echo voice responses and Sub-Agent delegations from regular IDE tools
 * so delegations and voice responses render standalone rather than inside a collapsed
 * "Used N tools" accordion. All subagent interactions are unified into a single card.
 */
export function segmentToolSteps(steps: AgentStep[]): ToolStepSegment[] {
    const segments: ToolStepSegment[] = [];
    let voiceCount = 0;
    for (const step of steps || []) {
        if (isVoiceResponseStep(step)) {
            if (voiceCount >= 3) {
                // Maximum 3 continuous voice tools allowed per response
                continue;
            }
            voiceCount++;
            segments.push({ kind: 'voice', step });
            continue;
        }
        if (isSubAgentStep(step)) {
            const existingSubagent = segments.find(s => s.kind === 'subagent');
            if (existingSubagent && existingSubagent.kind === 'subagent') {
                existingSubagent.steps.push(step);
            } else {
                segments.push({ kind: 'subagent', steps: [step], step });
            }
            continue;
        }
        const existingTools = segments.find(s => s.kind === 'tools');
        if (existingTools && existingTools.kind === 'tools') {
            existingTools.steps.push(step);
        } else {
            segments.push({ kind: 'tools', steps: [step] });
        }
    }
    return segments;
}
