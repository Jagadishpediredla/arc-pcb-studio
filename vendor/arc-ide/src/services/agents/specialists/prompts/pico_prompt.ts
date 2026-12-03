/**
 * Pico Specialist System Prompt Loader
 *
 * Modular Prompt Architecture:
 * - Master Orchestrator System Prompt (`pico_prompt.md`)
 * - Schematic Specialist System Prompt (`pico_schematic_prompt.md`)
 * - PCB Specialist System Prompt (`pico_pcb_prompt.md`)
 *
 * Pure Web/Mobile portable using Vite `?raw` string import.
 */

import rawPicoPrompt from './pico_prompt.md?raw';
import rawPicoSchematicPrompt from './pico_schematic_prompt.md?raw';
import rawPicoPcbPrompt from './pico_pcb_prompt.md?raw';

export function getPicoSystemPrompt(): string {
    return rawPicoPrompt || '';
}

export function getPicoSchematicPrompt(): string {
    return rawPicoSchematicPrompt || '';
}

export function getPicoPcbPrompt(): string {
    return rawPicoPcbPrompt || '';
}

export const PICO_SYSTEM_PROMPT: string = rawPicoPrompt || '';
export const PICO_SCHEMATIC_PROMPT: string = rawPicoSchematicPrompt || '';
export const PICO_PCB_PROMPT: string = rawPicoPcbPrompt || '';

export default PICO_SYSTEM_PROMPT;
