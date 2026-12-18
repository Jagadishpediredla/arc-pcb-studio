/**
 * UI Designer Tools - Allow AI to generate and update UI interfaces
 */

import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';

// =============================================================================
// GENERATE UI INTERFACE TOOL
// =============================================================================
export class GenerateUiInterfaceTool implements ICopilotTool<{ html: string; css?: string; js?: string; autoSwitch?: boolean }> {
    readonly toolName = ToolName.GenerateUiInterface;
    readonly description = `Generate or update a custom hardware control interface for the ARC Designer Canvas.

Runtime contract:
- The interface is rendered inside a sandboxed iframe.
- The generated code must be vanilla HTML, CSS, and JavaScript only.
- No React, Vue, Tailwind CDN, chart CDNs, icon CDNs, or any external dependency.
- The UI should be modern, high-quality, compact, and specific to the user's device/workflow.

USBP Bridge API available to the generated code:
- window.ARC.send(key, value): Send a command to hardware (maps to #key:value)
- window.ARC.onTelemetry((key, value, timestamp) => ...): Subscribe to hardware telemetry (maps to >key:value)
- window.ARC.log(message): Log debug information to the IDE console
- window.ARC.listPorts(): Request the available serial ports from the IDE

Strict generation rules:
- Bind real controls to explicit protocol keys.
- Bind telemetry indicators to explicit protocol keys.
- Do not generate fake controls with no JS wiring.
- Prefer separated html, css, and js payloads.
- CSS should use the IDE theme variables --arc-bg, --arc-panel, --arc-card, --arc-card-gradient, --arc-control, --arc-text, --arc-text-secondary, --arc-accent, and --arc-on-accent.
- JS should safely handle missing telemetry and initialize default UI state.`;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            html: {
                type: 'string',
                description: 'Semantic HTML body content only, without full document wrapper tags'
            },
            css: {
                type: 'string',
                description: 'Complete self-contained CSS for the UI, using modern layout and styling'
            },
            js: {
                type: 'string',
                description: 'JavaScript that wires controls to window.ARC.send and telemetry to window.ARC.onTelemetry'
            },
            autoSwitch: {
                type: 'boolean',
                description: 'Whether to automatically switch the IDE to Designer mode'
            }
        },
        required: ['html']
    };

    async invoke(params: { html: string; css?: string; js?: string; autoSwitch?: boolean }): Promise<ToolResult> {
        const { html, css = '', js = '', autoSwitch = true } = params;

        if (!html || html.trim().length === 0) {
            return {
                content: 'Error: HTML content cannot be empty.',
                isError: true
            };
        }

        const designerState = {
            html,
            css,
            js,
            lastGenerated: Date.now()
        };

        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('ui-designer-update', {
                detail: {
                    code: designerState,
                    autoSwitch
                }
            }));
        }

        return {
            content: `UI interface pushed to Designer Canvas. HTML(${html.length}), CSS(${css.length}), JS(${js.length}). AutoSwitch=${autoSwitch}`
        };
    }
}

// =============================================================================
// REGISTER
// =============================================================================
ToolRegistry.registerTool(new GenerateUiInterfaceTool());

