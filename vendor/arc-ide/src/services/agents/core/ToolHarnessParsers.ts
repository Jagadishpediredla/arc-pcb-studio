/**
 * ToolHarnessParsers — Codex `apply_patch` Parser & Ping-Pong Loop Detector
 */

// ============================================================================
// 4. OpenAI Codex CLI `apply_patch` Parser
// ============================================================================

export interface CodexPatchOperation {
    action: 'add' | 'update' | 'delete';
    path: string;
    moveTo?: string;
    content?: string;
    hunks?: Array<{ oldLines: string[]; newLines: string[] }>;
}

export function parseCodexApplyPatch(patchText: string): CodexPatchOperation[] {
    const lines = String(patchText || '').replace(/\r\n/g, '\n').split('\n');
    const ops: CodexPatchOperation[] = [];
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];
        if (line.startsWith('*** Add File:')) {
            const path = line.slice('*** Add File:'.length).trim();
            i++;
            const addLines: string[] = [];
            while (i < lines.length && !lines[i].startsWith('*** ')) {
                const l = lines[i];
                addLines.push(l.startsWith('+') ? l.slice(1) : l);
                i++;
            }
            ops.push({ action: 'add', path, content: addLines.join('\n') });
            continue;
        }
        if (line.startsWith('*** Delete File:')) {
            ops.push({ action: 'delete', path: line.slice('*** Delete File:'.length).trim() });
            i++;
            continue;
        }
        if (line.startsWith('*** Update File:')) {
            const path = line.slice('*** Update File:'.length).trim();
            i++;
            let moveTo: string | undefined;
            if (i < lines.length && lines[i].startsWith('*** Move to:')) {
                moveTo = lines[i].slice('*** Move to:'.length).trim();
                i++;
            }
            const hunks: Array<{ oldLines: string[]; newLines: string[] }> = [];
            let currentOld: string[] = [];
            let currentNew: string[] = [];
            const flushHunk = () => {
                if (currentOld.length > 0 || currentNew.length > 0) {
                    hunks.push({ oldLines: currentOld, newLines: currentNew });
                    currentOld = [];
                    currentNew = [];
                }
            };
            while (i < lines.length && !lines[i].startsWith('*** ')) {
                const hl = lines[i];
                if (hl.startsWith('@@')) flushHunk();
                else if (hl.startsWith('-')) currentOld.push(hl.slice(1));
                else if (hl.startsWith('+')) currentNew.push(hl.slice(1));
                else if (hl.startsWith(' ')) {
                    currentOld.push(hl.slice(1));
                    currentNew.push(hl.slice(1));
                } else if (hl !== '\\ No newline at end of file') {
                    currentOld.push(hl);
                    currentNew.push(hl);
                }
                i++;
            }
            flushHunk();
            ops.push({ action: 'update', path, moveTo, hunks });
            continue;
        }
        i++;
    }
    return ops;
}

// ============================================================================
// 5. Mutation-Aware & Ping-Pong Cycle Detector (`LoopCycleDetector`)
// ============================================================================

const MUTATING_FILE_TOOLS = new Set(['write_file', 'edit_file', 'patch_file', 'apply_patch', 'delete_file']);
const READ_FILE_TOOLS = new Set(['read_file', 'read_file_smart', 'view_file']);

export class LoopCycleDetector {
    private signatureCounts = new Map<string, number>();
    private recentSignatures: string[] = [];
    private fileReadSignatures = new Map<string, Set<string>>();

    recordToolCall(toolName: string, args: Record<string, any>, canonicalSignature: string): {
        count: number;
        isPingPongCycle: boolean;
        cycleDescription?: string;
    } {
        const targetPath = String(args?.path || args?.file_path || args?.directory_path || '')
            .replace(/\\/g, '/')
            .toLowerCase()
            .trim();

        if (MUTATING_FILE_TOOLS.has(toolName)) {
            if (targetPath) {
                const priorReads = this.fileReadSignatures.get(targetPath);
                if (priorReads) {
                    for (const sig of priorReads) this.signatureCounts.delete(sig);
                    this.fileReadSignatures.delete(targetPath);
                }
            } else if (toolName === 'apply_patch') {
                this.fileReadSignatures.clear();
            }
        }

        if (READ_FILE_TOOLS.has(toolName) && targetPath) {
            if (!this.fileReadSignatures.has(targetPath)) {
                this.fileReadSignatures.set(targetPath, new Set());
            }
            this.fileReadSignatures.get(targetPath)!.add(canonicalSignature);
        }

        const nextCount = (this.signatureCounts.get(canonicalSignature) || 0) + 1;
        this.signatureCounts.set(canonicalSignature, nextCount);

        this.recentSignatures.push(canonicalSignature);
        if (this.recentSignatures.length > 12) this.recentSignatures.shift();

        const n = this.recentSignatures.length;
        if (n >= 6) {
            const s1 = this.recentSignatures[n - 1];
            const s2 = this.recentSignatures[n - 2];
            if (
                s1 !== s2 &&
                this.recentSignatures[n - 3] === s1 &&
                this.recentSignatures[n - 4] === s2 &&
                this.recentSignatures[n - 5] === s1 &&
                this.recentSignatures[n - 6] === s2
            ) {
                return {
                    count: Math.max(nextCount, 3),
                    isPingPongCycle: true,
                    cycleDescription: 'Alternating 2-step ping-pong tool cycle detected'
                };
            }
        }

        return { count: nextCount, isPingPongCycle: false };
    }
}
