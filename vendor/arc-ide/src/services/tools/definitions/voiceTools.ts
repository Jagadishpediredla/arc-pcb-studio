/**
 * voiceTools.ts
 * 
 * Agent Voice Tools for ARC IDE.
 * Allows the active ARC Agent to speak natural, real-time audio responses
 * directly to the user using the on-device Phonon 31M TTS engine.
 */

import { ToolCategory, ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { dispatchEchoSpeech } from '../../voice/voiceResponseDispatcher';

export class VoiceResponseTool implements ICopilotTool {
    readonly toolName = ToolName.VoiceResponse;
    readonly category = ToolCategory.Voice;
    readonly description = 'Speak a natural, complete human-style sentence aloud to the user. Up to 3 continuous voice calls are allowed in a single response (e.g. to narrate distinct phases or status). Maximum 3 calls per response.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            message: {
                type: 'string',
                description: 'Natural human-spoken sentence (conversational tone, complete thought, never cut off).',
            },
        },
        required: ['message'],
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            const result = dispatchEchoSpeech(input || {});
            if (result.engine === 'suppressed') {
                return {
                    content: result.summaryText,
                    isError: true,
                };
            }
            if (!result.ok) {
                return {
                    content: JSON.stringify({ error: 'Message cannot be empty' }),
                    isError: true,
                };
            }
            if (result.engine === 'cloud_sse_handled') {
                return {
                    content: JSON.stringify({
                        status: 'spoken_cloud',
                        spoken_characters: result.message.length,
                        message: result.message,
                        directive: result.summaryText,
                    }),
                };
            }
            return {
                content: JSON.stringify({
                    spoken: true,
                    queued: true,
                    message: result.message,
                    tts_engine: result.engine,
                    directive: result.summaryText,
                }),
            };
        } catch (err: any) {
            return {
                content: JSON.stringify({
                    spoken: false,
                    error: err?.message || 'TTS synthesis failed',
                }),
                isError: true,
            };
        }
    }
}

// ── Register VoiceResponseTool in singleton ToolRegistry ──────────────────
ToolRegistry.registerTool(new VoiceResponseTool());
