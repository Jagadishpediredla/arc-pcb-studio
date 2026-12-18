/**
 * Lossless KiCad `.kicad_pcb` S-expression pose patcher (fallback when Rust IPC
 * `ecad_transform_pcb_footprints` is unavailable) plus copper-strip helper.
 */
import type { Pcb3dFootprintMove } from './pcb3dPlacementEngine';

function normalizeDegLocal(deg: number): number {
    let a = deg % 360;
    if (a > 180) a -= 360;
    if (a <= -180) a += 360;
    return Math.abs(a) < 1e-6 ? 0 : Math.round(a * 100) / 100;
}

export function findBalancedBlockRanges(
    text: string,
    prefix: string
): Array<{ start: number; end: number }> {
    const ranges: Array<{ start: number; end: number }> = [];
    let idx = 0;
    while (idx < text.length) {
        const hit = text.indexOf(prefix, idx);
        if (hit === -1) break;
        const prev = hit > 0 ? text[hit - 1] : '';
        const after = text[hit + prefix.length] || '';
        if ((prev && !/\s|\(/.test(prev)) || (after && !/\s|\)/.test(after))) {
            idx = hit + prefix.length;
            continue;
        }
        let depth = 0;
        let inStr = false;
        let esc = false;
        let end = hit;
        for (let i = hit; i < text.length; i++) {
            const ch = text[i];
            if (inStr) {
                if (esc) esc = false;
                else if (ch === '\\') esc = true;
                else if (ch === '"') inStr = false;
                continue;
            }
            if (ch === '"') inStr = true;
            else if (ch === '(') depth++;
            else if (ch === ')') {
                depth--;
                if (depth === 0) {
                    end = i + 1;
                    break;
                }
            }
        }
        if (end > hit) {
            ranges.push({ start: hit, end });
            idx = end;
        } else {
            idx = hit + prefix.length;
        }
    }
    return ranges;
}

function extractFootprintReference(block: string): string | null {
    const propMatch = /\(property\s+"Reference"\s+"([^"]+)"/.exec(block);
    if (propMatch?.[1]) return propMatch[1].trim().toUpperCase();
    const fpTextMatch = /\(fp_text\s+reference\s+"?([^"\s)]+)"?/.exec(block);
    if (fpTextMatch?.[1]) return fpTextMatch[1].trim().toUpperCase();
    return null;
}

function updateSingleFootprintBlockPose(block: string, target: Pcb3dFootprintMove): string {
    let depth = 0;
    let inStr = false;
    let esc = false;
    let topAtStart = -1;
    let topAtEnd = -1;

    for (let i = 0; i < block.length; i++) {
        const ch = block[i];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === '(') {
            depth++;
            if (depth === 2 && topAtStart === -1 && block.startsWith('(at', i) && /\s/.test(block[i + 3] || '')) {
                topAtStart = i;
            }
        } else if (ch === ')') {
            if (depth === 2 && topAtStart !== -1 && topAtEnd === -1) {
                topAtEnd = i + 1;
                break;
            }
            depth--;
        }
    }
    if (topAtStart === -1 || topAtEnd === -1) return block;

    const oldAtStr = block.slice(topAtStart, topAtEnd);
    const oldAtM = /^\(at\s+([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+))?/.exec(oldAtStr);
    const oldRot = oldAtM?.[3] ? Number.parseFloat(oldAtM[3]) : 0;
    const newRot = normalizeDegLocal(target.rotation);
    const deltaRot = newRot - (Number.isFinite(oldRot) ? oldRot : 0);

    const newAtStr = `(at ${target.x.toFixed(4)} ${target.y.toFixed(4)} ${newRot.toFixed(2)})`;
    let updated = block.slice(0, topAtStart) + newAtStr + block.slice(topAtEnd);

    if (Math.abs(deltaRot) > 1e-4) {
        const padRanges = findBalancedBlockRanges(updated, '(pad');
        if (padRanges.length > 0) {
            let out = '';
            let cursor = 0;
            for (const pr of padRanges) {
                out += updated.slice(cursor, pr.start);
                const padBlk = updated.slice(pr.start, pr.end);
                out += padBlk.replace(
                    /\(at\s+([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+))?\)/,
                    (_m, px: string, py: string, prot?: string) => {
                        const basePadRot = prot !== undefined ? Number.parseFloat(prot) : oldRot;
                        const nextPadRot = normalizeDegLocal(
                            (Number.isFinite(basePadRot) ? basePadRot : 0) + deltaRot
                        );
                        return `(at ${px} ${py} ${nextPadRot.toFixed(2)})`;
                    }
                );
                cursor = pr.end;
            }
            out += updated.slice(cursor);
            updated = out;
        }
    }
    return updated;
}

export function applyFootprintPosesToKicadPcbText(
    pcbText: string,
    moves: readonly Pcb3dFootprintMove[]
): string {
    if (!pcbText || moves.length === 0) return pcbText;
    const moveMap = new Map<string, Pcb3dFootprintMove>();
    for (const m of moves) moveMap.set(m.reference.trim().toUpperCase(), m);

    const fpRanges = findBalancedBlockRanges(pcbText, '(footprint');
    if (fpRanges.length === 0) return pcbText;

    let out = '';
    let cursor = 0;
    for (const range of fpRanges) {
        out += pcbText.slice(cursor, range.start);
        const blk = pcbText.slice(range.start, range.end);
        const ref = extractFootprintReference(blk);
        const target = ref ? moveMap.get(ref) : undefined;
        out += target ? updateSingleFootprintBlockPose(blk, target) : blk;
        cursor = range.end;
    }
    out += pcbText.slice(cursor);
    return out;
}

export function stripRoutedCopperFromKicadPcbText(pcbText: string): string {
    if (!pcbText) return pcbText;
    let current = pcbText;
    for (const tag of ['(segment', '(via', '(arc', '(filled_polygon']) {
        const ranges = findBalancedBlockRanges(current, tag);
        if (ranges.length === 0) continue;
        let out = '';
        let cursor = 0;
        for (const r of ranges) {
            out += current.slice(cursor, r.start);
            cursor = r.end;
            while (cursor < current.length && (current[cursor] === ' ' || current[cursor] === '\t')) cursor++;
            if (current[cursor] === '\r') cursor++;
            if (current[cursor] === '\n') cursor++;
        }
        out += current.slice(cursor);
        current = out;
    }
    return current;
}
