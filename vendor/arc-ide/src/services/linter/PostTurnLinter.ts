import { transientMemory } from '../agent/TransientMemory';
import { localADK } from '../local_adk';
import { LintDiagnostic } from './types';
import * as parsers from './linterParsers';
import { validateCircuitJSON } from './CircuitLinter';

/**
 * PostTurnLinter - Orchestrates linter execution after an AI turn
 */
export class PostTurnLinter {
    private isRunning = false;

    /**
     * Runs linters on recently changed files and returns a formatted report if issues are found.
     */
    public async runAndGetReport(): Promise<string | null> {
        if (this.isRunning) return null;
        this.isRunning = true;

        try {
            const files = transientMemory.getRecentlyChangedFiles();
            if (files.length === 0) return null;

            const allDiagnostics: LintDiagnostic[] = [];

            for (const filePath of files) {
                const ext = filePath.split('.').pop()?.toLowerCase();
                const fileName = filePath.split(/[\\/]/).pop() || filePath;
                
                // 1. Check for Circuit JSON (Internal Linter)
                if (filePath.endsWith('.json') && (filePath.includes('connections_manager') || filePath.includes('.circuit'))) {
                    const content = await localADK.readFile(filePath);
                    if (content) {
                        const diags = validateCircuitJSON(content, fileName);
                        allDiagnostics.push(...diags);
                    }
                    continue;
                }

                // 2. Check for General JSON
                if (ext === 'json') {
                    const content = await localADK.readFile(filePath);
                    if (content) {
                        try {
                            JSON.parse(content);
                        } catch (e: any) {
                            allDiagnostics.push({
                                file: fileName,
                                line: 1,
                                col: 1,
                                severity: 'error',
                                rule: 'json-parse',
                                message: `Invalid JSON: ${e.message}`,
                                source: 'jsonlint'
                            });
                        }
                    }
                    continue;
                }

                // 3. Check for Markdown (Official Linter)
                if (ext === 'md') {
                    // Try to run markdownlint-cli2
                    try {
                        const result = await localADK.runShellCommand(`npx markdownlint-cli2 "${filePath}"`);
                        if (!result.success && result.stderr) {
                            const diags = parsers.parseMarkdownLint(result.stderr, fileName);
                            allDiagnostics.push(...diags);
                        }
                    } catch (e) {
                        console.warn('[PostTurnLinter] markdownlint-cli2 failed or not found:', e);
                    }
                    continue;
                }

                // 4. Check for HTML (Official Linter)
                if (ext === 'html' || ext === 'htm') {
                    try {
                        const result = await localADK.runShellCommand(`npx htmlhint "${filePath}"`);
                        if (!result.success && result.stdout) {
                            const diags = parsers.parseHTMLHint(result.stdout, fileName);
                            allDiagnostics.push(...diags);
                        }
                    } catch (e) {
                        console.warn('[PostTurnLinter] htmlhint failed or not found:', e);
                    }
                    continue;
                }

                // 5. Check for C/C++/Arduino (Official Linter)
                if (['c', 'cpp', 'h', 'ino'].includes(ext || '')) {
                    try {
                        const result = await localADK.runShellCommand(`cppcheck --enable=all --template="[{file}:{line}]: ({severity}) {message} [{id}]" "${filePath}"`);
                        // cppcheck often outputs to stderr even for warnings
                        const output = result.stderr || result.stdout;
                        if (output) {
                            const diags = parsers.parseCppcheck(output, fileName);
                            allDiagnostics.push(...diags);
                        }
                    } catch (e) {
                        console.warn('[PostTurnLinter] cppcheck failed or not found:', e);
                    }
                    continue;
                }
            }

            if (allDiagnostics.length === 0) return null;

            // Format the report for the LLM
            return this.formatReport(allDiagnostics);

        } catch (e) {
            console.error('[PostTurnLinter] Execution failed:', e);
            return null;
        } finally {
            this.isRunning = false;
            transientMemory.clearRecentlyChangedFiles();
        }
    }

    private formatReport(diagnostics: LintDiagnostic[]): string {
        const grouped = diagnostics.reduce((acc, d) => {
            if (!acc[d.file]) acc[d.file] = [];
            acc[d.file].push(d);
            return acc;
        }, {} as Record<string, LintDiagnostic[]>);

        let report = `[Arc Lint Report — Auto-Correction Required]\n\n`;
        report += `The following issues were detected AFTER your last edits. Fix them silently:\n\n`;

        for (const [file, diags] of Object.entries(grouped)) {
            const source = diags[0].source;
            report += `📄 ${file} (${source}):\n`;
            for (const d of diags) {
                report += `  - Line ${d.line}: ${d.severity} [${d.rule}] — ${d.message}\n`;
            }
            report += `\n`;
        }

        report += `Fix all errors first, then warnings. Do not ask for confirmation.`;
        return report;
    }
}

export const postTurnLinter = new PostTurnLinter();
