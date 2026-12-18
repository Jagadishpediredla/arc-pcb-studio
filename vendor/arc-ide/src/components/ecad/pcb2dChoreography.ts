import type { PcbPlacementTimeline, PcbRoutingTimeline } from '../../stores/ecad/ecadChoreographyStore';
import type { BoardToSvgTransform } from './pcb2dHighlightRenderer';

const LAYER_COPPER_COLORS: Record<string, string> = {
    'F.Cu': '#EF4444',
    'B.Cu': '#3B82F6',
    'In1.Cu': '#F59E0B',
    'In2.Cu': '#A855F7',
    'In3.Cu': '#06B6D4',
    'In4.Cu': '#EC4899',
    'In5.Cu': '#F97316',
    'In6.Cu': '#EAB308',
};

function clamp01(v: number): number {
    return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function easeOutCubic(t: number): number {
    const k = clamp01(t);
    return 1 - Math.pow(1 - k, 3);
}

function easeInOutCubic(t: number): number {
    const k = clamp01(t);
    return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
}

export function boardMmToSvg(
    xMm: number,
    yMm: number,
    tr: BoardToSvgTransform
): { x: number; y: number } {
    return {
        x: xMm * tr.scale + tr.offsetX,
        y: yMm * tr.scale + tr.offsetY,
    };
}

/**
 * Draws animated component placement glides, rotations, package-size morphs, and side flips
 * in raw SVG coordinates (expected to be invoked inside Pcb2DViewer's `applyBoardTransform(0)`).
 */
export function drawPcb2dPlacementMotion(params: {
    ctx: CanvasRenderingContext2D;
    vpScale: number;
    tr: BoardToSvgTransform;
    timeline: PcbPlacementTimeline;
    nowMs: number;
}): { done: boolean; progress: number } {
    const { ctx, vpScale, tr, timeline, nowMs } = params;
    const rawT = clamp01((nowMs - timeline.startedAtMs) / Math.max(1, timeline.durationMs));
    const u = easeInOutCubic(rawT);
    const svgStroke = Math.max(0.15, 1.4 / Math.max(vpScale * tr.scale, 0.05));

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < timeline.moved.length; i++) {
        const m = timeline.moved[i]!;
        const localT = easeOutCubic(clamp01((rawT - (i % 5) * 0.03) / 0.85));
        const curX = m.from.x + m.dxMm * localT;
        const curY = m.from.y + m.dyMm * localT;
        const curRot = m.from.rotation + m.dRotDeg * localT;
        const curW = m.from.width + (m.to.width - m.from.width) * localT;
        const curH = m.from.height + (m.to.height - m.from.height) * localT;

        const pFrom = boardMmToSvg(m.from.x, m.from.y, tr);
        const pCur = boardMmToSvg(curX, curY, tr);
        const pTo = boardMmToSvg(m.to.x, m.to.y, tr);

        // Motion trajectory line
        if (Math.hypot(m.dxMm, m.dyMm) > 0.25) {
            ctx.save();
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
            ctx.lineWidth = svgStroke * 0.85;
            ctx.setLineDash([1.2 * tr.scale, 1.0 * tr.scale]);
            ctx.beginPath();
            ctx.moveTo(pFrom.x, pFrom.y);
            ctx.lineTo(pTo.x, pTo.y);
            ctx.stroke();
            ctx.restore();
        }

        // Gliding package outline (scales horizontally via cos(pi * u) if flipping sides)
        const flipScaleX = m.flippedSide ? Math.max(0.12, Math.abs(Math.cos(Math.PI * localT))) : 1;
        const accent = m.sizeChanged ? '#F59E0B' : m.to.side === 'bottom' ? '#3B82F6' : '#38BDF8';
        const wSvg = curW * tr.scale;
        const hSvg = curH * tr.scale;

        ctx.save();
        ctx.translate(pCur.x, pCur.y);
        ctx.rotate((-curRot * Math.PI) / 180);
        ctx.scale(flipScaleX, 1);

        ctx.fillStyle = m.sizeChanged ? 'rgba(245, 158, 11, 0.16)' : 'rgba(56, 189, 248, 0.14)';
        ctx.fillRect(-wSvg * 0.5, -hSvg * 0.5, wSvg, hSvg);

        ctx.strokeStyle = accent;
        ctx.lineWidth = svgStroke * 1.15;
        ctx.strokeRect(-wSvg * 0.5, -hSvg * 0.5, wSvg, hSvg);

        // Ref tag above moving footprint
        const fontPx = Math.max(1.1 * tr.scale, Math.min(2.4 * tr.scale, Math.min(wSvg, hSvg) * 0.38));
        ctx.scale(1 / flipScaleX, 1);
        ctx.fillStyle = '#F8FAFC';
        ctx.font = `700 ${fontPx}px ui-monospace, SFMono-Regular, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(m.reference, 0, 0);
        ctx.restore();
    }

    for (let i = 0; i < timeline.added.length; i++) {
        const a = timeline.added[i]!;
        const localT = easeOutCubic(clamp01((rawT - (i % 6) * 0.04) / 0.78));
        if (localT <= 0.02) continue;
        const p = boardMmToSvg(a.x, a.y, tr);
        const dropScale = 0.65 + 0.35 * localT;
        const wSvg = a.width * tr.scale * dropScale;
        const hSvg = a.height * tr.scale * dropScale;

        ctx.save();
        ctx.globalAlpha = clamp01(localT * 1.2);
        ctx.translate(p.x, p.y);
        ctx.rotate((-a.rotation * Math.PI) / 180);
        ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
        ctx.fillRect(-wSvg * 0.5, -hSvg * 0.5, wSvg, hSvg);
        ctx.strokeStyle = '#10B981';
        ctx.lineWidth = svgStroke * 1.2;
        ctx.strokeRect(-wSvg * 0.5, -hSvg * 0.5, wSvg, hSvg);
        ctx.restore();
    }

    ctx.restore();
    return { done: rawT >= 1, progress: u };
}

/**
 * Draws progressive copper trace routing & via drops across multiple parallel net waves
 * in SVG coordinates (inside Pcb2DViewer's `applyBoardTransform(0)`).
 */
export function drawPcb2dRoutingReveal(params: {
    ctx: CanvasRenderingContext2D;
    vpScale: number;
    tr: BoardToSvgTransform;
    timeline: PcbRoutingTimeline;
    nowMs: number;
}): { done: boolean; progress: number; started: boolean } {
    const { ctx, vpScale, tr, timeline, nowMs } = params;
    if (nowMs < timeline.startedAtMs) {
        return { done: false, progress: 0, started: false };
    }
    const rawT = clamp01((nowMs - timeline.startedAtMs) / Math.max(1, timeline.durationMs));
    const leadHeads: Array<{ x: number; y: number; color: string; r: number }> = [];

    ctx.save();
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 2;

    for (const chain of timeline.chains) {
        const chainU = easeInOutCubic(
            clamp01((rawT - chain.startFrac) / Math.max(0.08, chain.endFrac - chain.startFrac))
        );
        if (chainU <= 0.005) continue;

        const baseColor = LAYER_COPPER_COLORS[chain.layer] || '#38BDF8';
        ctx.strokeStyle = baseColor;

        let activeHead: { x: number; y: number; width: number } | null = null;
        let pathStarted = false;
        let prevEndX = NaN;
        let prevEndY = NaN;
        let pathWidth = 1.4 / Math.max(vpScale, 0.05);
        ctx.beginPath();
        for (const seg of chain.segments) {
            if (chainU <= seg.cumStartFrac) break;
            const segLocal = clamp01(
                (chainU - seg.cumStartFrac) / Math.max(1e-4, seg.cumEndFrac - seg.cumStartFrac)
            );
            const p1 = boardMmToSvg(seg.x1, seg.y1, tr);
            const exMm = seg.x1 + (seg.x2 - seg.x1) * segLocal;
            const eyMm = seg.y1 + (seg.y2 - seg.y1) * segLocal;
            const p2 = boardMmToSvg(exMm, eyMm, tr);

            pathWidth = Math.max(seg.width * tr.scale * 1.15, 1.4 / Math.max(vpScale, 0.05));
            if (!pathStarted || Math.hypot(p1.x - prevEndX, p1.y - prevEndY) > 0.25) {
                ctx.moveTo(p1.x, p1.y);
                pathStarted = true;
            }
            ctx.lineTo(p2.x, p2.y);
            prevEndX = p2.x;
            prevEndY = p2.y;

            if (chainU < 0.99) {
                activeHead = { x: p2.x, y: p2.y, width: pathWidth };
            }
        }
        if (pathStarted) {
            ctx.lineWidth = pathWidth;
            ctx.stroke();
        }

        if (activeHead && leadHeads.length < 24) {
            leadHeads.push({
                x: activeHead.x,
                y: activeHead.y,
                color: baseColor,
                r: Math.max(activeHead.width * 0.95, 2.6 / Math.max(vpScale, 0.05)),
            });
        }
    }

    // Active router stylus tips
    for (const head of leadHeads) {
        ctx.fillStyle = '#F8FAFC';
        ctx.beginPath();
        ctx.arc(head.x, head.y, head.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = head.color;
        ctx.lineWidth = Math.max(0.15, 1.2 / Math.max(vpScale, 0.05));
        ctx.stroke();
    }

    // Concentric via drop settling
    for (const v of timeline.vias) {
        if (rawT < v.triggerFrac) continue;
        const viaU = easeOutCubic(clamp01((rawT - v.triggerFrac) / 0.24));
        const vp = boardMmToSvg(v.x, v.y, tr);
        const outerR = Math.max(v.size * 0.5 * tr.scale, 1.8 / Math.max(vpScale, 0.05)) * (0.4 + 0.6 * viaU);
        const ringR = outerR * (1 + (1 - viaU) * 1.5);

        ctx.fillStyle = '#FBBF24';
        ctx.beginPath();
        ctx.arc(vp.x, vp.y, outerR, 0, Math.PI * 2);
        ctx.fill();

        if (viaU < 0.96) {
            ctx.save();
            ctx.globalAlpha = 1 - viaU;
            ctx.strokeStyle = '#FBBF24';
            ctx.lineWidth = Math.max(0.15, 1.2 / Math.max(vpScale, 0.05));
            ctx.beginPath();
            ctx.arc(vp.x, vp.y, ringR, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }
    }

    ctx.restore();
    return { done: rawT >= 1, progress: rawT, started: true };
}
