/**
 * Preference Tools - Modify Agent Behavior
 * 
 * Implements:
 * - set_preference: Change persistent user settings (auto_compile, etc.)
 */

import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { ToolName } from '../toolNames';
import { userPreferences } from '../../preferences/UserPreferences';

// =============================================================================
// SET PREFERENCE
// =============================================================================
export class SetPreferenceTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.SetPreference;
    readonly description = 'Update a persistent user preference. Use this when the user asks to change behavior (e.g. "turn on auto-compile").';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            key: {
                type: 'string',
                description: 'Preference key (e.g. "auto_compile", "auto_upload", "use_verbose_logs")'
            },
            value: {
                type: ['boolean', 'string', 'number'],
                description: 'New value for the preference'
            }
        },
        required: ['key', 'value']
    };

    async invoke(input: { key: string, value: any }): Promise<ToolResult> {
        try {
            // Ensure service is initialized
            await userPreferences.initialize();

            // Perform update
            const success = await userPreferences.set(input.key, input.value);

            if (success) {
                return {
                    content: `Success: Preference '${input.key}' set to ${JSON.stringify(input.value)}.\nThis will be active in the next turn.`
                };
            } else {
                return { content: `Failed to save preference '${input.key}'. Check logs.`, isError: true };
            }

        } catch (e: any) {
            return { content: `Error setting preference: ${e.message}`, isError: true };
        }
    }
}
