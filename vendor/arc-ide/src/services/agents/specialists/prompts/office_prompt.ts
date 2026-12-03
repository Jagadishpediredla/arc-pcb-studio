/**
 * Office Specialist System Prompt Loader
 *
 * SSOT prompt is maintained in `office_prompt.md` for clean human readability & editing.
 * Pure Web/Mobile portable using Vite `?raw` string import.
 */

import rawOfficePrompt from './office_prompt.md?raw';

export function getOfficeSystemPrompt(): string {
    return rawOfficePrompt || '';
}

export const OFFICE_SYSTEM_PROMPT: string = rawOfficePrompt || '';

export default OFFICE_SYSTEM_PROMPT;
