import { SvgCanvasAsset, SvgViewBox } from './svgCanvasUtils';

export interface CompareViewport {
    cx: number;
    cy: number;
    scale: number;
    fittedScale: number;
    initialized: boolean;
}

export function getCompareLayerRole(name: string): string {
    if (name === 'F.Cu') return 'Top Copper';
    if (name === 'B.Cu') return 'Bottom Copper';
    if (/^In\d+\.Cu$/i.test(name)) return name.replace(/\.Cu$/i, '').toUpperCase();
    if (name === 'F.SilkS' || name === 'F.Silkscreen') return 'Top Silk';
    if (name === 'B.SilkS' || name === 'B.Silkscreen') return 'Bot Silk';
    if (name === 'F.Mask') return 'Top Mask';
    if (name === 'B.Mask') return 'Bot Mask';
    if (name === 'F.Paste') return 'Top Paste';
    if (name === 'B.Paste') return 'Bot Paste';
    if (name === 'Edge.Cuts') return 'Outline';
    if (name.includes('CrtYd') || name.includes('Courtyard')) return 'Courtyard';
    if (name.includes('Fab')) return 'Fab';
    return 'Layer';
}

export function screenToBoard(
    sx: number,
    sy: number,
    cw: number,
    ch: number,
    vp: CompareViewport,
    flipped: boolean,
    rotationDeg: number
): { x: number; y: number } {
    let dx = (sx - cw * 0.5) / Math.max(vp.scale, 1e-6);
    let dy = (sy - ch * 0.5) / Math.max(vp.scale, 1e-6);
    if (rotationDeg !== 0) {
        const rad = (-rotationDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const rx = dx * c - dy * s;
        const ry = dx * s + dy * c;
        dx = rx;
        dy = ry;
    }
    if (flipped) dx = -dx;
    return { x: vp.cx + dx, y: vp.cy + dy };
}

function pickMipmapSource(
    asset: SvgCanvasAsset,
    dwPx: number,
    dhPx: number
): ImageBitmap | HTMLCanvasElement {
    const mid = asset.midBitmap;
    if (mid && mid.width > 0 && mid.height > 0 && dwPx <= mid.width * 1.15 && dhPx <= mid.height * 1.15) {
        return mid;
    }
    if (asset.baseBitmap && asset.baseBitmap.width > 0 && asset.baseBitmap.height > 0) {
        return asset.baseBitmap;
    }
    return asset.baseCanvas;
}

export function drawSlicedOrFullAsset(
    ctx: CanvasRenderingContext2D,
    asset: SvgCanvasAsset,
    vb: SvgViewBox,
    vp: CompareViewport,
    cw: number,
    ch: number,
    dpr: number,
    flipped: boolean,
    rotationDeg: number,
    moving: boolean
): void {
    if (asset.baseCanvas.width <= 0 || asset.baseCanvas.height <= 0) return;

    const dwPx = vb.width * vp.scale * dpr;
    const dhPx = vb.height * vp.scale * dpr;
    const src = pickMipmapSource(asset, dwPx, dhPx);
    const srcW = src.width;
    const srcH = src.height;
    if (srcW <= 0 || srcH <= 0) return;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = moving ? 'low' : 'high';

    if (rotationDeg === 0 && !flipped) {
        const halfWorldW = cw / (2 * vp.scale);
        const halfWorldH = ch / (2 * vp.scale);
        const visMinX = Math.max(vb.minX, vp.cx - halfWorldW);
        const visMaxX = Math.min(vb.minX + vb.width, vp.cx + halfWorldW);
        const visMinY = Math.max(vb.minY, vp.cy - halfWorldH);
        const visMaxY = Math.min(vb.minY + vb.height, vp.cy + halfWorldH);
        if (visMaxX <= visMinX || visMaxY <= visMinY) return;

        const sx = ((visMinX - vb.minX) / vb.width) * srcW;
        const sy = ((visMinY - vb.minY) / vb.height) * srcH;
        const sw = ((visMaxX - visMinX) / vb.width) * srcW;
        const sh = ((visMaxY - visMinY) / vb.height) * srcH;

        const dx = cw * 0.5 + (visMinX - vp.cx) * vp.scale;
        const dy = ch * 0.5 + (visMinY - vp.cy) * vp.scale;
        const dw = (visMaxX - visMinX) * vp.scale;
        const dh = (visMaxY - visMinY) * vp.scale;

        if (sw > 0 && sh > 0 && dw > 0 && dh > 0) {
            ctx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
        }
        return;
    }

    ctx.save();
    ctx.translate(cw * 0.5, ch * 0.5);
    if (rotationDeg !== 0) ctx.rotate((rotationDeg * Math.PI) / 180);
    if (flipped) ctx.scale(-1, 1);
    ctx.scale(vp.scale, vp.scale);
    ctx.translate(-vp.cx, -vp.cy);
    ctx.drawImage(src, vb.minX, vb.minY, vb.width, vb.height);
    ctx.restore();
}

export interface CompareCrosshairPoint {
    x: number;
    y: number;
    source: 'left' | 'right';
}

export function boardToScreen(
    bx: number,
    by: number,
    cw: number,
    ch: number,
    vp: CompareViewport,
    flipped: boolean,
    rotationDeg: number
): { x: number; y: number } {
    let dx = bx - vp.cx;
    let dy = by - vp.cy;
    if (flipped) dx = -dx;
    if (rotationDeg !== 0) {
        const rad = (rotationDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const rx = dx * c - dy * s;
        const ry = dx * s + dy * c;
        dx = rx;
        dy = ry;
    }
    return {
        x: cw * 0.5 + dx * vp.scale,
        y: ch * 0.5 + dy * vp.scale,
    };
}

export function drawCompareCrosshairOverlay(
    canvas: HTMLCanvasElement,
    vp: CompareViewport,
    pt: CompareCrosshairPoint | null,
    paneId: 'left' | 'right',
    flipped: boolean,
    rotationDeg: number
): void {
    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (cw <= 0 || ch <= 0) return;

    const targetW = Math.round(cw * dpr);
    const targetH = Math.round(ch * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!pt || !vp.initialized) return;

    const sp = boardToScreen(pt.x, pt.y, cw, ch, vp, flipped, rotationDeg);
    if (sp.x < -20 || sp.x > cw + 20 || sp.y < -20 || sp.y > ch + 20) return;

    const isMirrored = pt.source !== paneId;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Full-pane orthogonal crosshair guides
    ctx.strokeStyle = isMirrored ? 'rgba(56, 189, 248, 0.52)' : 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(Math.round(sp.x) + 0.5, 0);
    ctx.lineTo(Math.round(sp.x) + 0.5, ch);
    ctx.moveTo(0, Math.round(sp.y) + 0.5);
    ctx.lineTo(cw, Math.round(sp.y) + 0.5);
    ctx.stroke();

    // Crisp plus reticle (+) & ring at exact board position
    ctx.setLineDash([]);
    const sx = Math.round(sp.x) + 0.5;
    const sy = Math.round(sp.y) + 0.5;
    const arm = isMirrored ? 9 : 7;
    ctx.strokeStyle = isMirrored ? '#38BDF8' : '#E2E8F0';
    ctx.lineWidth = isMirrored ? 1.6 : 1.25;
    ctx.beginPath();
    ctx.moveTo(sx - arm, sy);
    ctx.lineTo(sx + arm, sy);
    ctx.moveTo(sx, sy - arm);
    ctx.lineTo(sx, sy + arm);
    ctx.stroke();

    if (isMirrored) {
        ctx.beginPath();
        ctx.arc(sx, sy, 5.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 1.4;
        ctx.stroke();
    }

    ctx.restore();
}

export function screenDeltaToBoard(
    rawDx: number,
    rawDy: number,
    scale: number,
    flipped: boolean,
    rotationDeg: number
): { dx: number; dy: number } {
    let dx = rawDx / Math.max(scale, 1e-6);
    let dy = rawDy / Math.max(scale, 1e-6);
    if (rotationDeg !== 0) {
        const rad = (-rotationDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const sn = Math.sin(rad);
        const rx = dx * c - dy * sn;
        dy = dx * sn + dy * c;
        dx = rx;
    }
    if (flipped) dx = -dx;
    return { dx, dy };
}
