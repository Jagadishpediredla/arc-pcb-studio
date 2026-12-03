/**
 * Linter System Types
 */

export interface LintDiagnostic {
    file: string;       // relative path
    line: number;       // 1-based
    col: number;        // 1-based
    severity: 'error' | 'warning';
    rule: string;       // e.g. "MD013", "W001", "json-parse"
    message: string;
    source: string;     // e.g. "markdownlint", "htmlhint", "CircuitLinter"
}

export interface LinterResult {
    success: boolean;
    diagnostics: LintDiagnostic[];
    error?: string;
}
