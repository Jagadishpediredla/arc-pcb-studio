/**
 * Shoppee Specialist System Prompt Loader
 *
 * SSOT prompt is maintained in `shoppee_prompt.md` for clean human readability & editing.
 * Pure Web/Mobile portable using Vite `?raw` string import.
 */

import rawShoppeePrompt from './shoppee_prompt.md?raw';

export function getShoppeeSystemPrompt(): string {
    return rawShoppeePrompt || '';
}

export const SHOPPEE_SYSTEM_PROMPT: string = rawShoppeePrompt || '';

export default SHOPPEE_SYSTEM_PROMPT;
