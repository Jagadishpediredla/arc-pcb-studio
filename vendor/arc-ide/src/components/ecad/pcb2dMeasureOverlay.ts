import type { EcadDisplayUnit, EcadNetlistData, Pcb2dRotationDeg } from '../../stores/ecadStore';
import { isConnectingPad, type BoardToSvgTransform, type ResolvedPcbComponentBox } from './pcb2dHighlightRenderer';
import { netNamesMatch } from './ecadSchTypes';

export interface SvgPoint {
    x: number;
    y: number;
}

export interface SnapPointResult extends SvgPoint {
    label: string | null;
    snapped: boolean;
}

interface ViewportLike {
    cx: number;
    cy: number;
    scale: number;
}

const MM_TO_MIL = 39.37007874;

export function formatEcadDim(mm: number, unit: EcadDisplayUnit, decimals?: number): string {
    if (unit === 'mil') {
        const d = decimals ?? 1;
        return `${(mm * MM_TO_MIL).toFixed(d)} mil`;
    }
    const d = decimals ?? 2;
    return `${mm.toFixed(d)} mm`;
}

export function svgPointToScreen(
    pt: SvgPoint,
    boardCenterX: number,
    boardCenterY: number,
    flipped: boolean,
    rotDeg: Pcb2dRotationDeg,
    vp: ViewportLike,
    w: number,
    h: number
): { sx: number; sy: number } {
    let dx = pt.x - boardCenterX;
    let dy = pt.y - boardCenterY;
    if (flipped) dx = -dx;
    if (rotDeg === 90) {
        const t = dx;
        dx = -dy;
        dy = t;
    } else if (rotDeg === 180) {
        dx = -dx;
        dy = -dy;
    } else if (rotDeg === 270) {
        const t = dx;
        dx = dy;
        dy = -t;
    }
    const wx = boardCenterX + dx;
    const wy = boardCenterY + dy;
    return {
        sx: w * 0.5 + (wx - vp.cx) * vp.scale,
        sy: h * 0.5 + (wy - vp.cy) * vp.scale,
    };
}

export function svgToBoardMm(pt: SvgPoint, tr: BoardToSvgTransform | null): { x: number; y: number } | null {
    if (!tr || Math.abs(tr.scale) < 1e-9) return null;
    return {
        x: (pt.x - tr.offsetX) / tr.scale,
        y: (pt.y - tr.offsetY) / tr.scale,
    };
}

export function findNearestPcbSnapPoint(
    rawSvg: SvgPoint,
    compBoxes: ResolvedPcbComponentBox[],
    maxSvgRadius: number
): SnapPointResult {
    let bestDist = maxSvgRadius;
    let best: SnapPointResult = { x: rawSvg.x, y: rawSvg.y, label: null, snapped: false };

    for (const box of compBoxes) {
        // Quick bounding reject
        if (
            rawSvg.x < box.cx - box.width * 0.65 - maxSvgRadius ||
            rawSvg.x > box.cx + box.width * 0.65 + maxSvgRadius ||
            rawSvg.y < box.cy - box.height * 0.65 - maxSvgRadius ||
            rawSvg.y > box.cy + box.height * 0.65 + maxSvgRadius
        ) {
            continue;
        }
        for (const pad of box.pads) {
            const d = Math.hypot(pad.x - rawSvg.x, pad.y - rawSvg.y);
            if (d < bestDist) {
                bestDist = d;
                best = {
                    x: pad.x,
                    y: pad.y,
                    label: pad.number ? `${box.reference}.${pad.number}` : box.reference,
                    snapped: true,
                };
            }
        }
        const dc = Math.hypot(box.cx - rawSvg.x, box.cy - rawSvg.y);
        if (dc < bestDist * 0.85) {
            bestDist = dc;
            best = {
                x: box.cx,
                y: box.cy,
                label: box.reference,
                snapped: true,
            };
        }
    }
    return best;
}

export function buildPadNetLookup(netlist: EcadNetlistData | null): Map<string, string> {
    const map = new Map<string, string>();
    if (!netlist) return map;
    for (const comp of netlist.components || []) {
        const ref = comp.reference.toUpperCase();
        for (const pin of comp.pins || []) {
            if (!pin.net_name || pin.net_name.startsWith('unconnected-')) continue;
            const clean = pin.net_name.replace(/^\/+/, '');
            map.set(`${ref}:${pin.pin_num}`, clean);
        }
    }
    for (const net of netlist.nets || []) {
        if (!net.name || net.name.startsWith('unconnected-')) continue;
        const clean = net.name.replace(/^\/+/, '');
        for (const nd of net.nodes || []) {
            const key = `${nd.ref_des.toUpperCase()}:${nd.pin}`;
            if (!map.has(key)) map.set(key, clean);
        }
    }
    return map;
}

/**
 * Renders clean, card-free KiCad-style pin numbers and net names centered inside pads
 * only when zoomed in enough for clutter-free readability, with smooth zoom fade-in
 * and subtle text halo instead of opaque dark boxes.
 */
export function drawPadPinAndNetLabels(
    ctx: CanvasRenderingContext2D,
    compBoxes: ResolvedPcbComponentBox[],
    padNetLookup: Map<string, string>,
    boardCenterX: number,
    boardCenterY: number,
    flipped: boolean,
    rotDeg: Pcb2dRotationDeg,
    vp: ViewportLike,
    w: number,
    h: number
): void {
    // Keep overview zoom completely clutter-free; smoothly fade in only when zoomed in.
    const ZOOM_START = 16;
    const ZOOM_FULL = 26;
    if (vp.scale < ZOOM_START) return;
    const zoomAlpha = Math.min(1, (vp.scale - ZOOM_START) / (ZOOM_FULL - ZOOM_START));

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    let drawn = 0;
    const MAX_LABELS = 450;
    const normalizeReadableAngle = (rad: number): number => {
        let a = ((rad % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        if (a > Math.PI * 0.5 && a <= Math.PI * 1.5) a -= Math.PI;
        if (a > Math.PI) a -= Math.PI * 2;
        return a;
    };

    for (const box of compBoxes) {
        if (drawn >= MAX_LABELS) break;
        const refUpper = box.reference.toUpperCase();
        for (const pad of box.pads) {
            if (drawn >= MAX_LABELS) break;
            if (!isConnectingPad(pad) || pad.kind === 'np_thru_hole') continue;
            const rawW = (pad.w ?? pad.width ?? 0) * vp.scale;
            const rawH = (pad.h ?? pad.height ?? 0) * vp.scale;
            const minDim = Math.min(rawW, rawH);
            const maxDim = Math.max(rawW, rawH);
            if (minDim < 12 || maxDim < 16) continue;

            const { sx, sy } = svgPointToScreen(
                { x: pad.x, y: pad.y },
                boardCenterX,
                boardCenterY,
                flipped,
                rotDeg,
                vp,
                w,
                h
            );
            if (sx < -40 || sx > w + 40 || sy < -40 || sy > h + 40) continue;

            const pinNum = pad.number || '';
            const netName = pinNum ? padNetLookup.get(`${refUpper}:${pinNum}`) || '' : '';
            if (!pinNum && !netName) continue;

            // Project pad local W axis into screen pixels accounting for pad.angle, board flip, and view rotation
            const padRad = (-pad.angle * Math.PI) / 180;
            let ux = Math.cos(padRad);
            let uy = Math.sin(padRad);
            if (flipped) ux = -ux;
            if (rotDeg === 90) { const t = ux; ux = -uy; uy = t; }
            else if (rotDeg === 180) { ux = -ux; uy = -uy; }
            else if (rotDeg === 270) { const t = ux; ux = uy; uy = -t; }
            const wScreenAngle = Math.atan2(uy, ux);

            let textAngle = 0;
            let availW = minDim * 0.92;
            let availH = minDim * 0.92;
            if (rawW > rawH * 1.15) {
                textAngle = normalizeReadableAngle(wScreenAngle);
                availW = rawW * 0.92;
                availH = rawH * 0.92;
            } else if (rawH > rawW * 1.15) {
                textAngle = normalizeReadableAngle(wScreenAngle + Math.PI * 0.5);
                availW = rawH * 0.92;
                availH = rawW * 0.92;
            }

            let fontSize = Math.max(7, Math.min(11, availH * 0.4));
            const setFont = (sz: number) => {
                ctx.font = `600 ${sz.toFixed(1)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
            };
            setFont(fontSize);

            const fitText = (txt: string, maxW: number): string => {
                if (!txt) return '';
                if (ctx.measureText(txt).width <= maxW) return txt;
                let cut = txt;
                while (cut.length > 2 && ctx.measureText(`${cut}…`).width > maxW) {
                    cut = cut.slice(0, -1);
                }
                return cut.length >= 2 && ctx.measureText(`${cut}…`).width <= maxW ? `${cut}…` : '';
            };

            let line1 = '';
            let line2 = '';

            if (pinNum && netName && availH >= 20) {
                const subFont = Math.max(6.8, Math.min(9.8, availH * 0.32));
                setFont(subFont);
                const fittedNet = fitText(netName, availW);
                const fittedPin = fitText(pinNum, availW);
                if (fittedPin && fittedNet) {
                    fontSize = subFont;
                    line1 = fittedPin;
                    line2 = fittedNet;
                }
            }

            if (!line1) {
                if (netName) {
                    const idealW = ctx.measureText(netName).width;
                    if (idealW > availW && fontSize > 6.8) {
                        fontSize = Math.max(6.8, fontSize * (availW / idealW));
                        setFont(fontSize);
                    }
                    const fittedNet = fitText(netName, availW);
                    if (fittedNet) {
                        line1 = fittedNet;
                    }
                }
                if (!line1 && pinNum) {
                    fontSize = Math.max(7, Math.min(10.5, availH * 0.44));
                    setFont(fontSize);
                    if (ctx.measureText(pinNum).width <= availW * 1.1) {
                        line1 = pinNum;
                    }
                }
            }

            if (!line1) continue;

            const padAlpha = Math.min(1, (minDim - 12) / 8);
            const alpha = zoomAlpha * padAlpha;
            if (alpha <= 0.03) continue;

            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.translate(sx, sy);
            if (Math.abs(textAngle) > 1e-3) ctx.rotate(textAngle);

            // Clean centered CAD label with soft dark halo (no opaque rectangular grey card)
            ctx.strokeStyle = 'rgba(8, 11, 16, 0.72)';
            ctx.lineWidth = Math.max(2, fontSize * 0.28);

            if (line2) {
                const y1 = -fontSize * 0.52;
                const y2 = fontSize * 0.54;
                ctx.strokeText(line1, 0, y1);
                ctx.fillStyle = '#FFFFFF';
                ctx.fillText(line1, 0, y1);

                ctx.strokeText(line2, 0, y2);
                ctx.fillStyle = '#BAE6FD';
                ctx.fillText(line2, 0, y2);
            } else {
                ctx.strokeText(line1, 0, 0);
                ctx.fillStyle = netName && line1 !== pinNum ? '#BAE6FD' : '#FFFFFF';
                ctx.fillText(line1, 0, 0);
            }
            ctx.restore();
            drawn += 1;
        }
    }
    ctx.restore();
}

/**
 * Draws a true Prim's Minimum Spanning Tree (MST) ratsnest for the selected net
 * across all matching pads on the 2D PCB canvas.
 */
export function drawSelectedNetRatsnest(
    ctx: CanvasRenderingContext2D,
    selectedNet: string,
    netlist: EcadNetlistData | null,
    compBoxes: ResolvedPcbComponentBox[],
    boardCenterX: number,
    boardCenterY: number,
    flipped: boolean,
    rotDeg: Pcb2dRotationDeg,
    vp: ViewportLike,
    w: number,
    h: number
): void {
    if (!selectedNet || !netlist) return;
    const netObj = (netlist.nets || []).find((n) => netNamesMatch(n.name, selectedNet));
    if (!netObj || netObj.nodes.length < 2) return;

    const boxByRef = new Map<string, ResolvedPcbComponentBox>();
    for (const b of compBoxes) boxByRef.set(b.reference.toUpperCase(), b);

    const pts: Array<{ sx: number; sy: number }> = [];
    for (const nd of netObj.nodes) {
        const box = boxByRef.get(nd.ref_des.toUpperCase());
        if (!box) continue;
        const pad = box.pads.find((p) => p.number === nd.pin);
        const svgPt = pad ? { x: pad.x, y: pad.y } : { x: box.cx, y: box.cy };
        pts.push(svgPointToScreen(svgPt, boardCenterX, boardCenterY, flipped, rotDeg, vp, w, h));
    }
    if (pts.length < 2) return;

    // Prim's MST in O(N^2) (fast for net degrees up to hundreds of pads)
    const n = Math.min(pts.length, 160);
    const inTree = new Uint8Array(n);
    const minDist = new Float64Array(n).fill(Infinity);
    const parent = new Int32Array(n).fill(-1);
    minDist[0] = 0;

    for (let step = 0; step < n; step++) {
        let u = -1;
        let best = Infinity;
        for (let i = 0; i < n; i++) {
            if (!inTree[i] && minDist[i] < best) {
                best = minDist[i];
                u = i;
            }
        }
        if (u < 0) break;
        inTree[u] = 1;
        for (let v = 0; v < n; v++) {
            if (inTree[v]) continue;
            const d = Math.hypot(pts[u].sx - pts[v].sx, pts[u].sy - pts[v].sy);
            if (d < minDist[v]) {
                minDist[v] = d;
                parent[v] = u;
            }
        }
    }

    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    for (let i = 1; i < n; i++) {
        const p = parent[i];
        if (p < 0) continue;
        ctx.moveTo(pts[p].sx, pts[p].sy);
        ctx.lineTo(pts[i].sx, pts[i].sy);
    }
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle = '#38BDF8';
    for (let i = 0; i < n; i++) {
        ctx.beginPath();
        ctx.arc(pts[i].sx, pts[i].sy, 3, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}

/**
 * Draws an interactive CAD distance measurement ruler with ΔX, ΔY, Euclidean D,
 * and magnetic snap target indicators.
 */
export function drawMeasureRulerOverlay(
    ctx: CanvasRenderingContext2D,
    startSvg: SvgPoint | null,
    endSvg: SvgPoint | null,
    hoverSnap: SnapPointResult | null,
    transform: BoardToSvgTransform | null,
    unit: EcadDisplayUnit,
    boardCenterX: number,
    boardCenterY: number,
    flipped: boolean,
    rotDeg: Pcb2dRotationDeg,
    vp: ViewportLike,
    w: number,
    h: number
): void {
    ctx.save();

    if (hoverSnap && hoverSnap.snapped) {
        const hs = svgPointToScreen(hoverSnap, boardCenterX, boardCenterY, flipped, rotDeg, vp, w, h);
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(hs.sx, hs.sy, 6, 0, Math.PI * 2);
        ctx.stroke();
    }

    if (!startSvg || !endSvg) {
        ctx.restore();
        return;
    }

    const a = svgPointToScreen(startSvg, boardCenterX, boardCenterY, flipped, rotDeg, vp, w, h);
    const b = svgPointToScreen(endSvg, boardCenterX, boardCenterY, flipped, rotDeg, vp, w, h);

    // ΔX / ΔY guide legs
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.stroke();

    // Main measurement vector
    ctx.setLineDash([]);
    ctx.strokeStyle = '#38BDF8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.stroke();

    // Endpoint markers
    for (const p of [a, b]) {
        ctx.fillStyle = '#0F131A';
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
    }

    const scale = transform && Math.abs(transform.scale) > 1e-9 ? transform.scale : 1;
    const dxMm = Math.abs(endSvg.x - startSvg.x) / scale;
    const dyMm = Math.abs(endSvg.y - startSvg.y) / scale;
    const distMm = Math.hypot(dxMm, dyMm);
    const label = `${formatEcadDim(distMm, unit)}   ΔX ${formatEcadDim(dxMm, unit)}   ΔY ${formatEcadDim(dyMm, unit)}`;

    ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(label).width + 18;
    const th = 24;
    const mx = Math.max(10, Math.min(w - tw - 10, (a.sx + b.sx) * 0.5 - tw * 0.5));
    const my = Math.max(54, Math.min(h - th - 58, (a.sy + b.sy) * 0.5 - th - 10));

    ctx.fillStyle = '#0F131A';
    ctx.beginPath();
    ctx.roundRect(mx, my, tw, th, 8);
    ctx.fill();

    ctx.fillStyle = '#F8FAFC';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mx + 9, my + th * 0.5);

    ctx.restore();
}
