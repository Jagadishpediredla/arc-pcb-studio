import { LintDiagnostic } from './types';

/**
 * Parsers for various CLI linter outputs
 */

/**
 * Parses markdownlint-cli2 output
 * Format: "file:line:col message" or "file:line message"
 */
export function parseMarkdownLint(output: string, fileName: string): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];
    const lines = output.split('\n');
    
    for (const line of lines) {
        // Pattern: filename:line[:col] message
        const match = line.match(/^(.+):(\d+)(?::(\d+))?\s+(.+)$/);
        if (match) {
            diagnostics.push({
                file: fileName,
                line: parseInt(match[2], 10),
                col: match[3] ? parseInt(match[3], 10) : 1,
                severity: 'warning',
                rule: 'markdownlint',
                message: match[4],
                source: 'markdownlint'
            });
        }
    }
    return diagnostics;
}

/**
 * Parses htmlhint output
 * Format: "file: line 1, col 5, message (rule)"
 */
export function parseHTMLHint(output: string, fileName: string): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];
    const lines = output.split('\n');
    
    for (const line of lines) {
        const match = line.match(/line (\d+), col (\d+), (.+) \((.+)\)/);
        if (match) {
            diagnostics.push({
                file: fileName,
                line: parseInt(match[1], 10),
                col: parseInt(match[2], 10),
                severity: 'error',
                rule: match[4],
                message: match[3],
                source: 'htmlhint'
            });
        }
    }
    return diagnostics;
}

/**
 * Parses cppcheck output
 * Format: "[file:line]: (severity) message [rule]"
 */
export function parseCppcheck(output: string, fileName: string): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];
    const lines = output.split('\n');
    
    for (const line of lines) {
        const match = line.match(/\[(.+):(\d+)\]:\s+\((.+)\)\s+(.+)\s+\[(.+)\]/);
        if (match) {
            diagnostics.push({
                file: fileName,
                line: parseInt(match[2], 10),
                col: 1,
                severity: match[3] === 'error' ? 'error' : 'warning',
                rule: match[5],
                message: match[4],
                source: 'cppcheck'
            });
        }
    }
    return diagnostics;
}
