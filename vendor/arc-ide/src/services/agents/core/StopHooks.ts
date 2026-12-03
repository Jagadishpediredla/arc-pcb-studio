/**
 * StopHooks — Verification & Completion Quality Gates
 * 
 * Strict portability constraint:
 * Pure TypeScript with standard Web APIs.
 * Zero Node/Electron native dependencies — ready for immediate use in arc-ide and arc-mobile.
 * 
 * Ported from: ArcCloud/internal/agent/hooks.go
 * 
 * Implements stop hooks that validate whether an agent is truly finished with a task:
 * 1. LinterHook: Verifies that if file modification tools were executed, a verification/compile step occurred.
 * 2. ObjectiveVerificationHook: Ensures the agent does not go silent after tool execution and provides a user-facing summary.
 */

import { IStopHook, StopHookContext, StopHookResult } from '../types';

/**
 * LinterHook ensures that if the agent recently modified a file, it checks for syntax/compile verification.
 */
export class LinterHook implements IStopHook {
    readonly name: string = 'LinterHook';

    private static readonly CODE_EXTENSIONS = /\.(ino|cpp|c|h|hpp|cc|cxx|rs|ts|tsx|js|jsx|py)$/i;

    constructor(private projectPath: string = '') {}

    check(context: StopHookContext): StopHookResult {
        const { conversationHistory, lastResponse } = context;

        // Check if mutating code/firmware editing tools were called during this turn/history
        const modifyingTools = new Set(['edit_file', 'write_file', 'replace_file_content', 'multi_replace_file_content']);
        const verificationTools = new Set([
            'compile_sketch',
            'compile_arduino_sketch',
            'manage_arduino_sketch',
            'upload_sketch',
            'upload_arduino_sketch',
            'arduino_cli',
            'run_terminal_command',
            'execute_command',
            'verify'
        ]);

        let modifiedCodeFile = false;
        let verifiedChanges = false;

        for (const msg of conversationHistory) {
            if (msg.role === 'assistant' && msg.tool_calls) {
                for (const tc of msg.tool_calls) {
                    const name = tc.function.name;
                    if (modifyingTools.has(name)) {
                        let targetPath = '';
                        try {
                            const parsed = typeof tc.function.arguments === 'string'
                                ? JSON.parse(tc.function.arguments)
                                : tc.function.arguments;
                            targetPath = String(parsed?.path || parsed?.file_path || parsed?.TargetFile || '');
                        } catch {
                            targetPath = String(tc.function.arguments || '');
                        }
                        if (!targetPath || LinterHook.CODE_EXTENSIONS.test(targetPath)) {
                            modifiedCodeFile = true;
                            verifiedChanges = false; // Require verification after the latest code modification
                        }
                    }
                    if (verificationTools.has(name)) {
                        verifiedChanges = true;
                    }
                }
            }
        }

        const lowerResp = (lastResponse || '').toLowerCase();
        if (modifiedCodeFile && !verifiedChanges) {
            if (
                !lowerResp.includes('compile') &&
                !lowerResp.includes('verified') &&
                !lowerResp.includes('verify') &&
                !lowerResp.includes('no compile needed')
            ) {
                return {
                    isDone: false,
                    nudgeMessage:
                        "You modified firmware or source code in this turn without running a compile/verification check after your last edit. Please verify your changes (e.g. via manage_arduino_sketch or compile_sketch) before finishing, or explicitly state why compilation is unnecessary."
                };
            }
        }

        return { isDone: true };
    }
}

/**
 * ObjectiveVerificationHook verifies that if tools were executed, the agent returned a complete,
 * human-readable summary rather than terminating abruptly with minimal text.
 */
export class ObjectiveVerificationHook implements IStopHook {
    readonly name: string = 'ObjectiveVerificationHook';

    check(context: StopHookContext): StopHookResult {
        const { toolCallsExecuted, lastResponse } = context;

        // Only gate if tools were actually executed
        if (toolCallsExecuted === 0) {
            return { isDone: true };
        }

        const trimmed = (lastResponse || '').trim();
        const lowerResp = trimmed.toLowerCase();

        // If the response is very short (< 100 chars) and mentions tool execution without a comprehensive summary
        if (trimmed.length < 100 && (lowerResp.includes('tool') || lowerResp.includes('executed') || lowerResp.includes('done') || trimmed.length < 25)) {
            return {
                isDone: false,
                nudgeMessage:
                    "[SYSTEM NUDGE]: You executed a tool, but you didn't provide a final conversational update to the user. Are you finished with the objective? If so, summarize what you did. If not, continue your work."
            };
        }

        return { isDone: true };
    }
}

/**
 * Creates default stop hooks for production agent loops.
 */
export function createDefaultStopHooks(options?: {
    projectPath?: string;
    enableLinter?: boolean;
    enableObjectiveVerification?: boolean;
}): IStopHook[] {
    const hooks: IStopHook[] = [];
    if (options?.enableLinter !== false) {
        hooks.push(new LinterHook(options?.projectPath || ''));
    }
    if (options?.enableObjectiveVerification !== false) {
        hooks.push(new ObjectiveVerificationHook());
    }
    return hooks;
}
