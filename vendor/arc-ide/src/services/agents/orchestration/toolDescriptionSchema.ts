/**
 * toolDescriptionSchema.ts
 *
 * Extracts concise, token-efficient step labels using native `title` or existing
 * semantic target arguments. Does NOT inject any new parameter into tool JSON schemas.
 */

import type { ToolDefinition } from '../types';

/**
 * Pass-through preserved only for backwards import compatibility.
 * Never injects new properties or mutates tool JSON parameter schemas.
 */
export function withRequiredToolDescription(tools: ToolDefinition[]): ToolDefinition[] {
    return tools;
}

/**
 * Extracts a clean, token-efficient 1-line activity label from `title` or native tool arguments.
 * Never dumps raw JSON payloads or large file bodies.
 */
export function extractToolStepDescription(toolName: string, args?: Record<string, any>): string {
    if (args && typeof args === 'object') {
        const title = typeof args.title === 'string' && args.title.trim();
        if (title) {
            return title.replace(/\s+/g, ' ').trim().slice(0, 180);
        }

        const target =
            args.path ||
            args.file_path ||
            args.sch_path ||
            args.pcb_path ||
            args.file ||
            args.query ||
            (Array.isArray(args.queries) ? args.queries.slice(0, 3).join(', ') : '') ||
            args.lib_id ||
            args.ref ||
            args.net ||
            args.id ||
            args.product_id ||
            args.url ||
            args.slideIndex ||
            args.range ||
            args.action ||
            args.mode;

        if (target && (typeof target === 'string' || typeof target === 'number')) {
            const cleaned = String(target).replace(/\s+/g, ' ').trim();
            const shortTarget = cleaned.length > 80 ? cleaned.slice(0, 77) + '...' : cleaned;
            return `${toolName.replace(/_/g, ' ')} (${shortTarget})`;
        }
    }

    return `Executing ${toolName.replace(/_/g, ' ')}`;
}
