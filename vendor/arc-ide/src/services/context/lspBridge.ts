/**
 * LSP Bridge — Phase 4: The "Safety Net"
 * 
 * Provides code verification by leveraging the existing Arduino CLI
 * compile infrastructure (`smart_compile.rs`) to check AI-generated code
 * for errors BEFORE presenting it to the user.
 * 
 * Architecture:
 * - Uses the existing Tauri `compile_sketch` command (dry-run mode)
 * - Parses compiler output into structured diagnostics
 * - Formats diagnostics for LLM self-correction
 * - Does NOT spawn a separate heavy LSP process (saves resources)
 * 
 * Flow:
 * 1. AI writes code → saved to disk
 * 2. lspBridge.checkCode() runs a dry compile
 * 3. If errors found → formatted and sent back to AI for auto-fix
 * 4. User only sees the corrected result
 * 
 * Token Budget: Diagnostics injection ≤ 100 tokens
 */

import { invoke } from '@tauri-apps/api/core';

// ─── Types ───────────────────────────────────────────────────

export interface Diagnostic {
    severity: 'error' | 'warning' | 'note';
    file: string;
    line: number;
    column: number;
    message: string;
}

export interface VerificationResult {
    success: boolean;
    diagnostics: Diagnostic[];
    raw_output: string;
}

// ─── Constants ───────────────────────────────────────────────

const MAX_DIAG_TOKENS = 100;
const CHARS_PER_TOKEN = 4;
const MAX_DIAG_CHARS = MAX_DIAG_TOKENS * CHARS_PER_TOKEN;

/**
 * Regex to parse GCC/G++ error output lines.
 * Format: file.ino:42:10: error: 'x' was not declared in this scope
 */
const GCC_ERROR_REGEX = /^(.+?):(\d+):(\d+):\s+(error|warning|note):\s+(.+)$/;

// ─── LSPBridge ───────────────────────────────────────────────

export class LSPBridge {

    /**
     * 🎯 CORE METHOD: Check code for errors using the compiler.
     * Runs a dry compile via the existing Tauri backend and parses the output.
     * 
     * @param sketchPath - Path to the sketch directory
     * @param fqbn - Fully Qualified Board Name (e.g., "arduino:avr:uno")
     * @returns Structured diagnostics
     */
    async checkCode(sketchPath: string, fqbn: string): Promise<VerificationResult> {
        try {
            // Use the existing compile command in "verify only" mode
            // This runs the compiler but doesn't upload to the board
            const result = await invoke<any>('compile_sketch', {
                path: sketchPath,
                fqbn,
            });

            // The Rust compile_sketch returns CompileResult { success, stdout, stderr }
            const rawOutput = [result?.stdout, result?.stderr].filter(Boolean).join('\n');
            const diagnostics = this.parseCompilerOutput(rawOutput);

            return {
                success: result?.success === true && diagnostics.filter(d => d.severity === 'error').length === 0,
                diagnostics,
                raw_output: rawOutput,
            };
        } catch (e) {
            // If the compile command itself fails, treat as an error
            const errorMsg = e instanceof Error ? e.message : String(e);
            return {
                success: false,
                diagnostics: [{
                    severity: 'error',
                    file: sketchPath,
                    line: 0,
                    column: 0,
                    message: `Compilation failed: ${errorMsg.substring(0, 200)}`,
                }],
                raw_output: errorMsg,
            };
        }
    }

    /**
     * Parse GCC/G++ compiler output into structured diagnostics.
     */
    private parseCompilerOutput(output: string): Diagnostic[] {
        const diagnostics: Diagnostic[] = [];
        const lines = output.split('\n');

        for (const line of lines) {
            const match = GCC_ERROR_REGEX.exec(line.trim());
            if (match) {
                diagnostics.push({
                    file: match[1],
                    line: parseInt(match[2], 10),
                    column: parseInt(match[3], 10),
                    severity: match[4] as Diagnostic['severity'],
                    message: match[5].trim(),
                });
            }
        }

        return diagnostics;
    }

    /**
     * 🎯 Format diagnostics as a compact string for LLM self-correction.
     * 
     * When injected back to the AI, this tells it exactly what to fix.
     * 
     * Token Budget: ≤ 100 tokens
     * 
     * Example output:
     * ```
     * ## Compiler Errors (Auto-Fix Required)
     * - main.ino:42:10 ERROR: 'sensorValue' was not declared in this scope
     * - sensor.h:15:3 WARNING: unused variable 'temp'
     * ```
     */
    formatDiagnosticsForLLM(diagnostics: Diagnostic[]): string {
        if (diagnostics.length === 0) return '';

        // Filter to only errors and warnings (skip notes)
        const important = diagnostics.filter(d => d.severity !== 'note');
        if (important.length === 0) return '';

        let formatted = '## Compiler Errors (Auto-Fix Required)\n';
        let currentChars = formatted.length;

        for (const diag of important.slice(0, 5)) { // Max 5 diagnostics
            const shortFile = diag.file.replace(/\\/g, '/').split('/').pop() || diag.file;
            const label = diag.severity.toUpperCase();
            const line = `- ${shortFile}:${diag.line}:${diag.column} ${label}: ${diag.message.substring(0, 80)}\n`;

            if (currentChars + line.length > MAX_DIAG_CHARS) break;
            formatted += line;
            currentChars += line.length;
        }

        if (important.length > 5) {
            formatted += `- ... and ${important.length - 5} more issues\n`;
        }

        return formatted;
    }

    /**
     * Convenience: Check code and return formatted LLM-ready diagnostics.
     * Returns empty string if no errors (saves tokens).
     */
    async verifyAndFormat(sketchPath: string, fqbn: string): Promise<string> {
        const result = await this.checkCode(sketchPath, fqbn);
        if (result.success) return '';
        return this.formatDiagnosticsForLLM(result.diagnostics);
    }
}

// ─── Singleton Export ────────────────────────────────────────

export const lspBridge = new LSPBridge();
