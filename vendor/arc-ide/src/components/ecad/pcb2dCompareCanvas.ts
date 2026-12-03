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
