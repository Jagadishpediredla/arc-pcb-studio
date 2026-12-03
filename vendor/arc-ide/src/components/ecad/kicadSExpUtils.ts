export type SExpNode = string | SExpNode[];

export function parseSExp(input: string): SExpNode[] {
    const stack: SExpNode[][] = [[]];
    const len = input.length;
    let i = 0;

    while (i < len) {
        const ch = input.charCodeAt(i);
        if (ch <= 32) {
            i++;
            continue;
        }
        if (ch === 40) {
            const next: SExpNode[] = [];
            stack[stack.length - 1].push(next);
            stack.push(next);
            i++;
        } else if (ch === 41) {
            if (stack.length > 1) stack.pop();
            i++;
        } else if (ch === 34) {
            i++;
            let out = '';
            while (i < len) {
                const c = input.charCodeAt(i);
                if (c === 92 && i + 1 < len) {
                    const nxt = input[i + 1];
                    out += nxt === 'n' ? '\n' : nxt === 't' ? '\t' : nxt;
                    i += 2;
                } else if (c === 34) {
                    i++;
                    break;
                } else {
                    out += input[i];
                    i++;
                }
            }
            stack[stack.length - 1].push(out);
        } else {
            const start = i;
            while (i < len) {
                const c = input.charCodeAt(i);
                if (c <= 32 || c === 40 || c === 41) break;
                i++;
            }
            stack[stack.length - 1].push(input.slice(start, i));
        }
    }
    const root = stack[0];
    return root.length === 1 && Array.isArray(root[0]) ? (root[0] as SExpNode[]) : root;
}

export function head(node: SExpNode): string | null {
    return Array.isArray(node) && typeof node[0] === 'string' ? node[0] : null;
}

export function findChild(node: SExpNode[], tag: string): SExpNode[] | null {
    for (let i = 1; i < node.length; i++) {
        const c = node[i];
        if (Array.isArray(c) && c[0] === tag) return c;
    }
    return null;
}

export function numVal(node: SExpNode | undefined, fallback = 0): number {
    if (typeof node !== 'string') return fallback;
    const v = parseFloat(node);
    return Number.isFinite(v) ? v : fallback;
}

/**
 * Official KiCad schematic symbol local-to-sheet coordinate transform.
 * Symbols in `lib_symbols` use +Y up; placed sheets use +Y down.
 * Applies local rotation, then optional mirror across X/Y axis, then sheet offset.
 */
export function transformPoint(
    lx: number,
    ly: number,
    sx: number,
    sy: number,
    angleDeg: number,
    mirror: string | null
): { x: number; y: number } {
    const rad = (angleDeg * Math.PI) / 180;
    const cosA = Math.abs(Math.cos(rad)) < 1e-9 ? 0 : Math.cos(rad);
    const sinA = Math.abs(Math.sin(rad)) < 1e-9 ? 0 : Math.sin(rad);
    let rx = lx * cosA - ly * sinA;
    let ry = lx * sinA + ly * cosA;
    if (mirror === 'x') ry = -ry;
    else if (mirror === 'y') rx = -rx;
    return {
        x: Math.round((sx + rx) * 1000) / 1000,
        y: Math.round((sy - ry) * 1000) / 1000,
    };
}

export function getFillType(node: SExpNode[]): string {
    const fill = findChild(node, 'fill');
    if (!fill) return 'none';
    const tp = findChild(fill, 'type');
    return tp && typeof tp[1] === 'string' ? tp[1] : 'none';
}

export function buildSvgArcPath(
    sx: number,
    sy: number,
    mx: number,
    my: number,
    ex: number,
    ey: number
): string {
    const d = 2 * (sx * (my - ey) + mx * (ey - sy) + ex * (sy - my));
    if (Math.abs(d) < 1e-6) return `M ${sx} ${sy} L ${ex} ${ey}`;
    const ux =
        ((sx * sx + sy * sy) * (my - ey) + (mx * mx + my * my) * (ey - sy) + (ex * ex + ey * ey) * (sy - my)) / d;
    const uy =
        ((sx * sx + sy * sy) * (ex - mx) + (mx * mx + my * my) * (sx - ex) + (ex * ex + ey * ey) * (mx - sx)) / d;
    const r = Math.hypot(sx - ux, sy - uy);
    if (!Number.isFinite(r) || r <= 1e-4) return `M ${sx} ${sy} L ${ex} ${ey}`;
    const cross = (mx - sx) * (ey - sy) - (my - sy) * (ex - sx);
    const sweep = cross > 0 ? 1 : 0;
    const v1x = sx - ux;
    const v1y = sy - uy;
    const v2x = ex - ux;
    const v2y = ey - uy;
    const aDiff = Math.abs(Math.atan2(v1x * v2y - v1y * v2x, v1x * v2x + v1y * v2y));
    const largeArc = aDiff > Math.PI ? 1 : 0;
    return `M ${sx} ${sy} A ${r.toFixed(4)} ${r.toFixed(4)} 0 ${largeArc} ${sweep} ${ex} ${ey}`;
}

export function isPwrFlagSymbol(ref: string, libId: string, val: string): boolean {
    const refU = ref.trim().toUpperCase();
    const libU = libId.trim().toUpperCase();
    const valU = val.trim().toUpperCase();
    return (
        refU.startsWith('#FLG') ||
        libU.endsWith(':PWR_FLAG') ||
        libU === 'PWR_FLAG' ||
        valU === 'PWR_FLAG'
    );
}
