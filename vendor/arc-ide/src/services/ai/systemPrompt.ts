/**
 * systemPrompt.ts — Standardized Agentic Generative UI & System Prompt Architecture
 *
 * Single Source of Truth (SSOT) system prompt for the Arc Master Orchestrator Agent.
 * Loaded dynamically from `arc_systemPrompt.md`.
 */

import rawArcSystemPrompt from './arc_systemPrompt.md?raw';

export interface GenerativeUIConfig {
    enableArcUI?: boolean;
    enableCharts?: boolean;
    enableViz?: boolean;
    enableMermaid?: boolean;
}

export const ARC_SYSTEM_PROMPT: string = (rawArcSystemPrompt || '').trim();
export const GENERATIVE_UI_INSTRUCTIONS: string = ARC_SYSTEM_PROMPT;

export function getArcSystemPrompt(): string {
    return ARC_SYSTEM_PROMPT;
}

export function getSystemPrompt(_config?: GenerativeUIConfig): string {
    return ARC_SYSTEM_PROMPT;
}

export function buildGenerativeUIPrompt(_config: GenerativeUIConfig = {}): string {
    return ARC_SYSTEM_PROMPT;
}

export default {
    GENERATIVE_UI_INSTRUCTIONS,
    buildGenerativeUIPrompt,
    getArcSystemPrompt,
    ARC_SYSTEM_PROMPT,
};
