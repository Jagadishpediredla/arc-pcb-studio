import * as THREE from 'three';
import type { Pcb2dSideMode } from '../../stores/ecadStore';
import type { SvgCanvasAsset, SvgViewBox } from './svgCanvasUtils';
import { extractSvgEdgeCutsBounds } from './pcb2dHighlightRenderer';

interface PathSegment {
    d: string;
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    isClosed: boolean;
    /** Reversed SVG path command sequence (without leading M) to traverse from end -> start */
    revBody: string;
}

export function parseEdgeCutsSegments(svgText: string): PathSegment[] {
    const pathRe = /<path\b[^>]*\bd\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    const tokenRe = /([MLHVCSQTAZmlhvcsqtaz])|([-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?)/g;
    const segments: PathSegment[] = [];
    let pm: RegExpExecArray | null;
    while ((pm = pathRe.exec(svgText)) !== null) {
        const d = (pm[1] ?? pm[2] ?? '').trim();
        if (!d) continue;
        const tokens: Array<string | number> = [];
        tokenRe.lastIndex = 0;
        let tm: RegExpExecArray | null;
        while ((tm = tokenRe.exec(d)) !== null) {
            if (tm[1]) tokens.push(tm[1]);
            else if (tm[2]) tokens.push(parseFloat(tm[2]));
        }

        let i = 0;
        let startX = 0, startY = 0, curX = 0, curY = 0;
        let cmd = '';
        let isClosed = false;
        const revOps: string[] = [];
        while (i < tokens.length) {
            if (typeof tokens[i] === 'string') cmd = tokens[i++] as string;
            if (cmd === 'M' || cmd === 'm') {
                const nx = tokens[i++] as number;
                const ny = tokens[i++] as number;
                startX = cmd === 'm' ? curX + nx : nx;
                startY = cmd === 'm' ? curY + ny : ny;
                curX = startX;
                curY = startY;
                cmd = cmd === 'm' ? 'l' : 'L';
            } else if (cmd === 'L' || cmd === 'l') {
                const nx = tokens[i++] as number;
                const ny = tokens[i++] as number;
                const prevX = curX, prevY = curY;
                curX = cmd === 'l' ? curX + nx : nx;
                curY = cmd === 'l' ? curY + ny : ny;
                revOps.push(`L ${prevX} ${prevY}`);
            } else if (cmd === 'A' || cmd === 'a') {
                const rx = tokens[i++] as number;
                const ry = tokens[i++] as number;
                const rot = tokens[i++] as number;
                const large = tokens[i++] as number;
                const sweep = tokens[i++] as number;
                const nx = tokens[i++] as number;
                const ny = tokens[i++] as number;
                const prevX = curX, prevY = curY;
                curX = cmd === 'a' ? curX + nx : nx;
                curY = cmd === 'a' ? curY + ny : ny;
                const revSweep = sweep ? 0 : 1;
                revOps.push(`A ${rx} ${ry} ${rot} ${large} ${revSweep} ${prevX} ${prevY}`);
            } else if (cmd === 'Z' || cmd === 'z') {
                isClosed = true;
                curX = startX;
                curY = startY;
            } else {
                i++;
            }
        }
        segments.push({
            d,
            startX,
            startY,
            endX: curX,
            endY: curY,
            isClosed,
            revBody: revOps.reverse().join(' ') || `L ${startX} ${startY}`,
        });
    }
    return segments;
}

/**
 * Chains individual Edge.Cuts line and arc segments exported by KiCad into continuous
 * closed path loop(s) (outer board outline + genuine closed internal cutouts).
 * Open single-stroke segments (such as USB-C oval drill slot lines exported by kicad-cli
 * onto Edge.Cuts) are intentionally excluded so they never form spurious filled cutouts.
 */
export function chainSvgEdgeCutsToD(svgText: string | undefined, tol = 0.15): string {
    if (!svgText) return '';
    const segments = parseEdgeCutsSegments(svgText);
    if (segments.length === 0) return '';

    const pool = segments.map((s) => ({ ...s, used: false }));
    const distSq = (x1: number, y1: number, x2: number, y2: number) => (x1 - x2) ** 2 + (y1 - y2) ** 2;
    const maxSnapTolSq = Math.max(tol, 0.5) ** 2;
    let combined = '';

    for (const seg of pool) {
        if (seg.isClosed) {
            seg.used = true;
            combined += (combined ? ' ' : '') + seg.d;
        }
    }

    while (true) {
        const firstIdx = pool.findIndex((s) => !s.used);
        if (firstIdx === -1) break;

        const first = pool[firstIdx]!;
        first.used = true;
        let loopD = first.d;
        let curX = first.endX;
        let curY = first.endY;
        const originX = first.startX;
        const originY = first.startY;
        let segCount = 1;
        let closed = false;

        let iterations = 0;
        const maxIter = pool.length * 2;
        while (iterations++ < maxIter) {
            if (segCount >= 2 && distSq(curX, curY, originX, originY) <= maxSnapTolSq) {
                loopD += ' Z';
                closed = true;
                break;
            }

            // 1. Exact/tight match on segment start
            const nextIdx = pool.findIndex(
                (s) => !s.used && distSq(s.startX, s.startY, curX, curY) <= tol * tol
            );
            if (nextIdx !== -1) {
                const n = pool[nextIdx]!;
                n.used = true;
                const noM = n.d.replace(/^M\s*[-+]?(?:\d*\.\d+|\d+)\s*[-+]?(?:\d*\.\d+|\d+)\s*/i, '');
                loopD += ' ' + noM;
                curX = n.endX;
                curY = n.endY;
                segCount++;
                continue;
            }

            // 2. Exact/tight match on segment end (traverse in reverse, preserving arcs)
            const revIdx = pool.findIndex(
                (s) => !s.used && distSq(s.endX, s.endY, curX, curY) <= tol * tol
            );
            if (revIdx !== -1) {
                const n = pool[revIdx]!;
                n.used = true;
                loopD += ' ' + n.revBody;
                curX = n.startX;
                curY = n.startY;
                segCount++;
                continue;
            }

            // 3. Micro-gap tolerance (<= 0.5mm) for floating-point drift, NEVER bridging across unrelated slots
            let closestIdx = -1;
            let closestRev = false;
            let closestDist = maxSnapTolSq;
            pool.forEach((s, idx) => {
                if (s.used) return;
                const ds = distSq(s.startX, s.startY, curX, curY);
                if (ds < closestDist) {
                    closestDist = ds;
                    closestIdx = idx;
                    closestRev = false;
                }
                const de = distSq(s.endX, s.endY, curX, curY);
                if (de < closestDist) {
                    closestDist = de;
                    closestIdx = idx;
                    closestRev = true;
                }
            });

            if (closestIdx !== -1) {
                const n = pool[closestIdx]!;
                n.used = true;
                if (!closestRev) {
                    loopD += ` L ${n.startX} ${n.startY}`;
                    const noM = n.d.replace(/^M\s*[-+]?(?:\d*\.\d+|\d+)\s*[-+]?(?:\d*\.\d+|\d+)\s*/i, '');
                    loopD += ' ' + noM;
                    curX = n.endX;
                    curY = n.endY;
                } else {
                    loopD += ` L ${n.endX} ${n.endY} ${n.revBody}`;
                    curX = n.startX;
                    curY = n.startY;
                }
                segCount++;
            } else {
                // Open chain (e.g., plated oval drill slot centerline) — do not force-close into a fake cutout
                break;
            }
        }

        if (closed) {
            combined += (combined ? ' ' : '') + loopD;
        }
    }

    return combined;
}

const TOP_BARE_LAYERS = new Set([
    'Edge.Cuts',
    'F.Cu',
    'F.Mask',
    'F.Paste',
    'F.SilkS',
    'F.Silkscreen',
]);

const BOTTOM_BARE_LAYERS = new Set([
    'Edge.Cuts',
    'B.Cu',
    'B.Mask',
    'B.Paste',
    'B.SilkS',
    'B.Silkscreen',
]);

/**
 * Filters available SVG layer assets down to the physical outer layers visible on a
 * manufactured bare PCB for the requested side ('top' or 'bottom'), excluding CAD-only
 * overlays (Courtyard, Fab) and buried inner copper layers.
 */
export function selectBarePcbSideLayers(
    assets: Map<string, SvgCanvasAsset>,
    side: 'top' | 'bottom'
): Array<[string, SvgCanvasAsset]> {
    const allowed = side === 'bottom' ? BOTTOM_BARE_LAYERS : TOP_BARE_LAYERS;
    const order =
        side === 'bottom'
            ? ['Edge.Cuts', 'B.Cu', 'B.Mask', 'B.Paste', 'B.SilkS', 'B.Silkscreen']
            : ['Edge.Cuts', 'F.Cu', 'F.Mask', 'F.Paste', 'F.SilkS', 'F.Silkscreen'];

    const out: Array<[string, SvgCanvasAsset]> = [];
    for (const name of order) {
        if (!allowed.has(name)) continue;
        const asset = assets.get(name);
        if (asset) out.push([name, asset]);
    }

    const hasSilk = out.some(([n]) => n.includes('Silk'));
    if (!hasSilk) {
        const fabName = side === 'bottom' ? 'B.Fab' : 'F.Fab';
        const fabAsset = assets.get(fabName);
        if (fabAsset) out.push([fabName, fabAsset]);
    }

    return out;
}

/**
 * Renders a realistic 2D bare-PCB composite canvas (after-production appearance)
 * for either the Top or Bottom board face, showing the FR4 solder-mask substrate,
 * copper traces under solder mask, exposed ENIG/HASL pads, and crisp white silkscreen labels.
 */
export function buildBarePcbCompositeCanvas(
    assets: Map<string, SvgCanvasAsset>,
    sideMode: Pcb2dSideMode,
    isFlipped: boolean
): {
    canvas: HTMLCanvasElement;
    viewBox: SvgViewBox;
    pairs: Array<[string, SvgCanvasAsset]>;
} | null {
    const side: 'top' | 'bottom' = isFlipped || sideMode === 'bottom' ? 'bottom' : 'top';
    let pairs = selectBarePcbSideLayers(assets, side);

    if (pairs.length === 0) {
        const fallback = Array.from(assets.entries());
        if (fallback.length === 0) return null;
        pairs = fallback;
    }

    const first = pairs[0]![1];
    const width = first.baseWidth;
    const height = first.baseHeight;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) {
        return { canvas, viewBox: first.viewBox, pairs };
    }

    ctx.clearRect(0, 0, width, height);

    const edgeCutsAsset = assets.get('Edge.Cuts');
    const edgeD = edgeCutsAsset?.svgText ? chainSvgEdgeCutsToD(edgeCutsAsset.svgText) : '';

    const boardGrad = ctx.createLinearGradient(0, 0, width, height);
    if (side === 'bottom') {
        boardGrad.addColorStop(0, '#0B291E');
        boardGrad.addColorStop(0.5, '#0F3528');
        boardGrad.addColorStop(1, '#092219');
    } else {
        boardGrad.addColorStop(0, '#0D3122');
        boardGrad.addColorStop(0.5, '#123D2B');
        boardGrad.addColorStop(1, '#0A261B');
    }

    const scaleX = width / first.viewBox.width;
    const scaleY = height / first.viewBox.height;
    const offsetX = -first.viewBox.minX * scaleX;
    const offsetY = -first.viewBox.minY * scaleY;

    let hasClipped = false;
    ctx.save();
    if (edgeD) {
        ctx.translate(offsetX, offsetY);
        ctx.scale(scaleX, scaleY);
        const edgePath = new Path2D(edgeD);
        ctx.fillStyle = boardGrad;
        ctx.fill(edgePath, 'evenodd');
        ctx.clip(edgePath, 'evenodd');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        hasClipped = true;
    } else {
        const padX = Math.round(width * 0.015);
        const padY = Math.round(height * 0.015);
        ctx.fillStyle = boardGrad;
        ctx.beginPath();
        ctx.roundRect(padX, padY, Math.max(1, width - padX * 2), Math.max(1, height - padY * 2), 10);
        ctx.fill();
        ctx.clip();
        hasClipped = true;
    }

    const tintCanvas = document.createElement('canvas');
    tintCanvas.width = width;
    tintCanvas.height = height;
    const tctx = tintCanvas.getContext('2d');

    for (const [layerName, asset] of pairs) {
        if (!asset.baseCanvas || asset.baseCanvas.width <= 0 || asset.baseCanvas.height <= 0) {
            continue;
        }
        if (!tctx) {
            ctx.globalCompositeOperation = 'lighter';
            ctx.drawImage(asset.baseCanvas, 0, 0, width, height);
            continue;
        }

        tctx.clearRect(0, 0, width, height);
        tctx.globalCompositeOperation = 'source-over';
        tctx.drawImage(asset.baseCanvas, 0, 0, width, height);

        if (layerName.endsWith('.Cu')) {
            tctx.globalCompositeOperation = 'source-in';
            tctx.fillStyle = side === 'bottom' ? '#1E7A56' : '#228B62';
            tctx.fillRect(0, 0, width, height);
            ctx.save();
            ctx.globalAlpha = 0.78;
            ctx.globalCompositeOperation = 'screen';
            ctx.drawImage(tintCanvas, 0, 0);
            ctx.restore();
        } else if (layerName.endsWith('.Mask') || layerName.endsWith('.Paste')) {
            tctx.globalCompositeOperation = 'source-in';
            tctx.fillStyle = layerName.endsWith('.Paste') ? '#FDE68A' : '#F59E0B';
            tctx.fillRect(0, 0, width, height);
            ctx.save();
            ctx.globalAlpha = 0.95;
            ctx.globalCompositeOperation = 'lighter';
            ctx.drawImage(tintCanvas, 0, 0);
            ctx.restore();
        } else if (layerName.includes('Silk') || layerName.endsWith('.Fab')) {
            tctx.globalCompositeOperation = 'source-in';
            tctx.fillStyle = '#F8FAFC';
            tctx.fillRect(0, 0, width, height);
            ctx.save();
            ctx.globalAlpha = 0.98;
            ctx.globalCompositeOperation = 'source-over';
            ctx.drawImage(tintCanvas, 0, 0);
            ctx.restore();
        } else if (layerName === 'Edge.Cuts') {
            tctx.globalCompositeOperation = 'source-in';
            tctx.fillStyle = '#D97706';
            tctx.fillRect(0, 0, width, height);
            ctx.save();
            ctx.globalAlpha = 0.95;
            ctx.globalCompositeOperation = 'source-over';
            ctx.drawImage(tintCanvas, 0, 0);
            ctx.restore();
        } else {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.drawImage(asset.baseCanvas, 0, 0, width, height);
            ctx.restore();
        }
    }

    if (hasClipped) {
        ctx.restore();
    }

    if (edgeD) {
        ctx.save();
        ctx.translate(offsetX, offsetY);
        ctx.scale(scaleX, scaleY);
        ctx.strokeStyle = '#D97706';
        ctx.lineWidth = 0.18;
        ctx.stroke(new Path2D(edgeD));
        ctx.restore();
    }

    ctx.globalCompositeOperation = 'source-over';
    return { canvas, viewBox: first.viewBox, pairs };
}

/**
 * Builds a dual-sided 3D extruded FR4 bare-board slab mesh from 2D SVG layer assets
 * so the 3D Bare PCB View renders immediately while GLB loads or when GLB is unavailable.
 */
export function buildFallbackBare3dSlabMesh(
    assetMap: Map<string, SvgCanvasAsset>,
    viewBox: SvgViewBox,
    maxAniso: number
): { mesh: THREE.Mesh; planeW: number; planeH: number } | null {
    const topComp = buildBarePcbCompositeCanvas(assetMap, 'top', false);
    const botComp = buildBarePcbCompositeCanvas(assetMap, 'bottom', true);
    if (!topComp) return null;

    const maxDim = Math.max(viewBox.width, viewBox.height, 0.001);
    const planeW = (viewBox.width / maxDim) * 10;
    const planeH = (viewBox.height / maxDim) * 10;

    const topTex = new THREE.CanvasTexture(topComp.canvas);
    topTex.colorSpace = THREE.SRGBColorSpace;
    topTex.anisotropy = maxAniso;

    const botTex = new THREE.CanvasTexture(botComp ? botComp.canvas : topComp.canvas);
    botTex.colorSpace = THREE.SRGBColorSpace;
    botTex.anisotropy = maxAniso;

    const edgeMat = new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.55, metalness: 0.15 });
    const topMat = new THREE.MeshStandardMaterial({
        map: topTex,
        roughness: 0.35,
        metalness: 0.2,
        transparent: true,
        alphaTest: 0.02,
    });
    const botMat = new THREE.MeshStandardMaterial({
        map: botTex,
        roughness: 0.35,
        metalness: 0.2,
        transparent: true,
        alphaTest: 0.02,
    });

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(planeW, 0.22, planeH), [
        edgeMat,
        edgeMat,
        topMat,
        botMat,
        edgeMat,
        edgeMat,
    ]);
    return { mesh, planeW, planeH };
}
