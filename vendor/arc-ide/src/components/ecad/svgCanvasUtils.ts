import { readFileBinaryFast } from "../../services/fs/binaryIpc";
import type React from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import type { CanvasViewportState } from './useCanvasViewport';
import {
    distanceToSegment,
    normalizeNetName,
    netNamesMatch,
    type SchematicWireSegment,
    type SchematicWireCluster,
    type SymbolVectorTransform,
    type SymbolVectorRect,
    type SymbolVectorLine,
    type SymbolVectorCircle,
    type SymbolVectorPath,
    type SchematicSymbolPrimitives,
} from './ecadSchTypes';
export {
    distanceToSegment,
    normalizeNetName,
    netNamesMatch,
    type SchematicWireSegment,
    type SchematicWireCluster,
    type SymbolVectorTransform,
    type SymbolVectorRect,
    type SymbolVectorLine,
    type SymbolVectorCircle,
    type SymbolVectorPath,
    type SchematicSymbolPrimitives,
};

/**
 * Shared SVG parsing, high-DPI Canvas2D pre-rasterization, wire clustering,
 * and shared vector primitive types for KiCad 2D CAD viewers.
 */

export function isTauriRuntime(): boolean {
    return typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
}



/**
 * Reads local ECAD SVG artifacts via direct Tauri IPC first, falling back to fetch.
 */
export async function readSvgTexts(paths: string[]): Promise<(string | null)[]> {
    if (paths.length === 0) return [];
    if (isTauriRuntime()) {
        try {
            return await invoke<(string | null)[]>('ecad_read_svg_files', { paths });
        } catch {
            // Fall through to asset URL fetch if direct command fails
        }
    }
    return Promise.all(
        paths.map(async (p) => {
            try {
                const res = await fetch(convertFileSrc(p));
                if (!res.ok) return null;
                return await res.text();
            } catch {
                return null;
            }
        })
    );
}

/**
 * Reads `.kicad_sch` sheet files via dedicated Tauri IPC (`ecad_read_sch_files`),
 * falling back to `read_file_binary` and `fetch`.
 */
export async function readSchFiles(paths: string[]): Promise<(string | null)[]> {
    if (paths.length === 0) return [];
    if (isTauriRuntime()) {
        try {
            return await invoke<(string | null)[]>('ecad_read_sch_files', { paths });
        } catch {
            // Fallback to read_file_binary per path if ecad_read_sch_files unavailable
            const out: (string | null)[] = [];
            for (const p of paths) {
                try {
                    const bytes = await readFileBinaryFast(p);
                    if (bytes && bytes.length > 0) {
                        out.push(new TextDecoder().decode(new Uint8Array(bytes)));
                    } else {
                        out.push(null);
                    }
                } catch {
                    out.push(null);
                }
            }
            return out;
        }
    }
    return Promise.all(
        paths.map(async (p) => {
            try {
                const res = await fetch(convertFileSrc(p));
                if (!res.ok) return null;
                return await res.text();
            } catch {
                return null;
            }
        })
    );
}

export interface SvgViewBox {
    minX: number;
    minY: number;
    width: number;
    height: number;
    openIdx: number;
    closeIdx: number;
    headerTag: string;
}

export interface SvgCanvasAsset {
    svgText: string;
    viewBox: SvgViewBox;
    baseCanvas: HTMLCanvasElement;
    baseBitmap?: ImageBitmap | null;
    midBitmap?: ImageBitmap | null;
    midWidth?: number;
    baseWidth: number;
    baseHeight: number;
}

/**
 * Releases GPU ImageBitmap textures and canvas backing stores so Chromium/WebView2
 * immediately reclaims VRAM/RAM on LRU eviction or project switch.
 */
export function disposeSvgCanvasAsset(asset: SvgCanvasAsset | null | undefined): void {
    if (!asset) return;
    try {
        asset.baseBitmap?.close();
    } catch {}
    try {
        asset.midBitmap?.close();
    } catch {}
    asset.baseBitmap = null;
    asset.midBitmap = null;
    try {
        if (asset.baseCanvas) {
            asset.baseCanvas.width = 0;
            asset.baseCanvas.height = 0;
        }
    } catch {}
}

export function isSvgAssetHealthy(asset: SvgCanvasAsset | undefined | null): asset is SvgCanvasAsset {
    if (!asset || !asset.baseCanvas) return false;
    if (asset.baseCanvas.width === 0 || asset.baseCanvas.height === 0) return false;
    try {
        if (asset.baseBitmap && (asset.baseBitmap.width === 0 || asset.baseBitmap.height === 0)) return false;
        if (asset.midBitmap && (asset.midBitmap.width === 0 || asset.midBitmap.height === 0)) return false;
    } catch {
        return false;
    }
    return true;
}

/**
 * Bounded LRU cache for rasterized ECAD SVG assets with strict project-root isolation
 * and automatic GPU ImageBitmap disposal on eviction or project switch.
 * Lives at module scope so tab/screen switches preserve decoded bitmaps instantaneously.
 */
export class SvgAssetLruCache {
    private readonly maxEntries: number;
    private readonly entries = new Map<string, SvgCanvasAsset>();
    private activeProjectRoot: string | null = null;

    constructor(maxEntries = 24) {
        this.maxEntries = Math.max(1, maxEntries);
    }

    get size(): number {
        return this.entries.size;
    }

    get projectRoot(): string | null {
        return this.activeProjectRoot;
    }

    /**
     * Switches active project scope. Only clears & disposes GPU bitmaps when switching
     * from one real project root to a different project root — NEVER on same-project remount.
     */
    syncProjectRoot(projectRoot: string | null): boolean {
        const normalized = projectRoot ? projectRoot.trim() : null;
        if (!normalized) {
            if (this.activeProjectRoot !== null) {
                this.activeProjectRoot = null;
                this.clear();
                return true;
            }
            return false;
        }
        if (this.activeProjectRoot === null) {
            this.activeProjectRoot = normalized;
            return false;
        }
        if (this.activeProjectRoot !== normalized) {
            this.activeProjectRoot = normalized;
            this.clear();
            return true;
        }
        return false;
    }

    has(key: string): boolean {
        const existing = this.entries.get(key);
        if (!existing) return false;
        if (!isSvgAssetHealthy(existing)) {
            this.entries.delete(key);
            disposeSvgCanvasAsset(existing);
            return false;
        }
        return true;
    }

    get(key: string): SvgCanvasAsset | undefined {
        const existing = this.entries.get(key);
        if (!existing) return undefined;
        if (!isSvgAssetHealthy(existing)) {
            this.entries.delete(key);
            disposeSvgCanvasAsset(existing);
            return undefined;
        }
        this.entries.delete(key);
        this.entries.set(key, existing);
        return existing;
    }

    set(key: string, asset: SvgCanvasAsset): void {
        const prev = this.entries.get(key);
        if (prev && prev !== asset) {
            disposeSvgCanvasAsset(prev);
            this.entries.delete(key);
        } else if (prev === asset) {
            this.entries.delete(key);
        }
        this.entries.set(key, asset);
        while (this.entries.size > this.maxEntries) {
            const oldestKey = this.entries.keys().next().value;
            if (oldestKey === undefined) break;
            const oldest = this.entries.get(oldestKey);
            this.entries.delete(oldestKey);
            disposeSvgCanvasAsset(oldest);
        }
    }

    delete(key: string): void {
        const existing = this.entries.get(key);
        if (existing) {
            this.entries.delete(key);
            disposeSvgCanvasAsset(existing);
        }
    }

    clear(): void {
        for (const asset of this.entries.values()) {
            disposeSvgCanvasAsset(asset);
        }
        this.entries.clear();
    }
}

export function createSvgAssetLruCache(maxEntries = 48): SvgAssetLruCache {
    return new SvgAssetLruCache(maxEntries);
}

export interface RefLabelBox {
    ref: string;
    x: number;
    y: number;
    fontSize: number;
}

function parseNumericAttr(tag: string, attr: string): number | null {
    const m = new RegExp(`\\b${attr}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag);
    if (!m) return null;
    const val = parseFloat(m[1]);
    return Number.isFinite(val) && val > 0 ? val : null;
}

export function parseSvgViewBox(svgText: string): SvgViewBox {
    const openIdx = svgText.indexOf('<svg');
    const closeIdx = openIdx >= 0 ? svgText.indexOf('>', openIdx) : -1;
    const headerTag = openIdx >= 0 && closeIdx > openIdx ? svgText.slice(openIdx, closeIdx + 1) : '<svg>';

    const vbMatch = /\bviewBox\s*=\s*["']\s*([-\d.eE+]+)[,\s]+([-\d.eE+]+)[,\s]+([-\d.eE+]+)[,\s]+([-\d.eE+]+)\s*["']/i.exec(
        headerTag
    );
    if (vbMatch) {
        const minX = parseFloat(vbMatch[1]);
        const minY = parseFloat(vbMatch[2]);
        const width = Math.max(parseFloat(vbMatch[3]) || 100, 0.001);
        const height = Math.max(parseFloat(vbMatch[4]) || 100, 0.001);
        return { minX, minY, width, height, openIdx, closeIdx, headerTag };
    }

    const w = parseNumericAttr(headerTag, 'width') ?? 297;
    const h = parseNumericAttr(headerTag, 'height') ?? 210;
    return { minX: 0, minY: 0, width: w, height: h, openIdx, closeIdx, headerTag };
}

function replaceSvgHeaderAttrs(
    svgText: string,
    vb: SvgViewBox,
    pxWidth: number,
    pxHeight: number,
    crop?: { x: number; y: number; w: number; h: number }
): string {
    if (vb.openIdx < 0 || vb.closeIdx <= vb.openIdx) return svgText;

    let tag = vb.headerTag
        .replace(/\bwidth\s*=\s*["'][^"']*["']/gi, '')
        .replace(/\bheight\s*=\s*["'][^"']*["']/gi, '')
        .replace(/\bpreserveAspectRatio\s*=\s*["'][^"']*["']/gi, '');

    if (crop) {
        tag = tag.replace(/\bviewBox\s*=\s*["'][^"']*["']/gi, '');
        tag = tag.replace(
            /^<svg\b/i,
            `<svg width="${pxWidth}" height="${pxHeight}" viewBox="${crop.x.toFixed(4)} ${crop.y.toFixed(4)} ${crop.w.toFixed(4)} ${crop.h.toFixed(4)}" preserveAspectRatio="none"`
        );
    } else {
        const hasVb = /\bviewBox\s*=/i.test(tag);
        const vbAttr = hasVb ? '' : ` viewBox="${vb.minX} ${vb.minY} ${vb.width} ${vb.height}"`;
        tag = tag.replace(
            /^<svg\b/i,
            `<svg width="${pxWidth}" height="${pxHeight}"${vbAttr} preserveAspectRatio="none"`
        );
    }

    return svgText.slice(0, vb.openIdx) + tag + svgText.slice(vb.closeIdx + 1);
}

export async function decodeSvgToCanvas(
    svgText: string,
    vb: SvgViewBox,
    pxWidth: number,
    pxHeight: number,
    crop?: { x: number; y: number; w: number; h: number },
    backgroundColor?: string
): Promise<HTMLCanvasElement> {
    const safeW = Math.max(1, Math.round(pxWidth));
    const safeH = Math.max(1, Math.round(pxHeight));
    const patched = replaceSvgHeaderAttrs(svgText, vb, safeW, safeH, crop);
    const blob = new Blob([patched], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    try {
        const img = new Image();
        img.decoding = 'auto';
        await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = (err) => reject(err);
            img.src = url;
            if (img.complete && img.naturalWidth > 0) resolve();
        });
        if (typeof img.decode === 'function') {
            try {
                await img.decode();
            } catch {
                // Already loaded via onload; drawImage can still proceed safely
            }
        }
        const canvas = document.createElement('canvas');
        canvas.width = safeW;
        canvas.height = safeH;
        const ctx = canvas.getContext('2d', { alpha: !backgroundColor });
        if (ctx) {
            if (backgroundColor) {
                ctx.fillStyle = backgroundColor;
                ctx.fillRect(0, 0, safeW, safeH);
            }
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, safeW, safeH);
        }
        // Defer revokeObjectURL to allow GPU compositor to complete rasterization without texture dropping
        setTimeout(() => {
            try { URL.revokeObjectURL(url); } catch {}
        }, 3500);
        return canvas;
    } catch (err) {
        setTimeout(() => {
            try { URL.revokeObjectURL(url); } catch {}
        }, 200);
        throw err;
    }
}

export async function decodeSvgToBitmap(
    svgText: string,
    vb: SvgViewBox,
    pxWidth: number,
    pxHeight: number,
    crop?: { x: number; y: number; w: number; h: number }
): Promise<HTMLCanvasElement | ImageBitmap> {
    const canvas = await decodeSvgToCanvas(svgText, vb, pxWidth, pxHeight, crop);
    if (typeof createImageBitmap === 'function') {
        try {
            return await createImageBitmap(canvas);
        } catch {
            return canvas;
        }
    }
    return canvas;
}

export async function loadSvgCanvasAsset(
    svgText: string,
    maxRasterSide = 4096
): Promise<SvgCanvasAsset> {
    const vb = parseSvgViewBox(svgText);
    const aspect = vb.width / vb.height;
    let baseWidth: number;
    let baseHeight: number;
    if (aspect >= 1) {
        baseWidth = maxRasterSide;
        baseHeight = Math.max(64, Math.round(maxRasterSide / aspect));
    } else {
        baseHeight = maxRasterSide;
        baseWidth = Math.max(64, Math.round(maxRasterSide * aspect));
    }
    const baseCanvas = await decodeSvgToCanvas(svgText, vb, baseWidth, baseHeight);
    let baseBitmap: ImageBitmap | null = null;
    let midBitmap: ImageBitmap | null = null;
    const midWidth = Math.min(2048, baseWidth);
    const midHeight = Math.max(64, Math.round(midWidth / Math.max(aspect, 1e-4)));
    if (typeof createImageBitmap === 'function') {
        try {
            baseBitmap = await createImageBitmap(baseCanvas);
            if (midWidth < baseWidth * 0.75) {
                midBitmap = await createImageBitmap(baseCanvas, {
                    resizeWidth: midWidth,
                    resizeHeight: midHeight,
                    resizeQuality: 'high',
                });
            }
        } catch {
            baseBitmap = null;
            midBitmap = null;
        }
    }
    return { svgText, viewBox: vb, baseCanvas, baseBitmap, midBitmap, midWidth, baseWidth, baseHeight };
}

/**
 * Extracts placed schematic `<text>` reference coordinates once on SVG load
 * without mounting the SVG into the browser DOM.
 */
export function extractSchematicRefLabels(svgText: string): Map<string, RefLabelBox[]> {
    const map = new Map<string, RefLabelBox[]>();
    const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
    let match: RegExpExecArray | null;

    while ((match = textRe.exec(svgText)) !== null) {
        const attrs = match[1];
        const rawBody = match[2];
        const inner = rawBody.replace(/<[^>]+>/g, '').trim();
        if (!inner || inner.length > 24 || /\s/.test(inner)) continue;

        let xm = /\bx\s*=\s*["']([-\d.eE+]+)["']/i.exec(attrs);
        let ym = /\by\s*=\s*["']([-\d.eE+]+)["']/i.exec(attrs);
        if (!xm || !ym) {
            xm = xm || /\bx\s*=\s*["']([-\d.eE+]+)["']/i.exec(rawBody);
            ym = ym || /\by\s*=\s*["']([-\d.eE+]+)["']/i.exec(rawBody);
        }

        let x = xm ? parseFloat(xm[1]) : NaN;
        let y = ym ? parseFloat(ym[1]) : NaN;

        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            const trm = /\btransform\s*=\s*["'][^"']*translate\(\s*([-\d.eE+]+)[,\s]+([-\d.eE+]+)\s*\)/i.exec(attrs);
            if (trm) {
                x = parseFloat(trm[1]);
                y = parseFloat(trm[2]);
            }
        }
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;

        const fsm = /\bfont-size\s*=\s*["']([-\d.eE+]+)["']/i.exec(attrs) ||
            /\bfont-size\s*=\s*["']([-\d.eE+]+)["']/i.exec(rawBody);
        const fontSize = fsm ? parseFloat(fsm[1]) || 1.27 : 1.27;

        const entry: RefLabelBox = { ref: inner, x, y, fontSize };
        const upperKey = inner.toUpperCase();
        const list = map.get(upperKey) || [];
        list.push(entry);
        map.set(upperKey, list);
        if (inner !== upperKey) {
            const exactList = map.get(inner) || [];
            exactList.push(entry);
            map.set(inner, exactList);
        }
    }
    return map;
}

export { extractSchematicSymbolPrimitives, extractSchematicWires } from './svgSchematicPrimitives';

export interface CrispCropLayer {
    canvas: HTMLCanvasElement | ImageBitmap;
    x: number;
    y: number;
    w: number;
    h: number;
    pixelWidth: number;
    pixelHeight: number;
}

export function scheduleSchematicCrispCrop(params: {
    w: number;
    h: number;
    vp: CanvasViewportState;
    dpr: number;
    asset: SvgCanvasAsset | null | undefined;
    clipViewBox: SvgViewBox | null;
    crispRef: React.MutableRefObject<CrispCropLayer | null>;
    crispGenRef: React.MutableRefObject<number>;
    getCurrentAsset: () => SvgCanvasAsset | null | undefined;
    scheduleDraw: (immediate?: boolean) => void;
}): void {
    const { w, h, vp, dpr, asset, clipViewBox, crispRef, crispGenRef, getCurrentAsset, scheduleDraw } = params;
    if (!asset) return;
    const vb = asset.viewBox;
    const clipVb = clipViewBox || vb;
    const screenPxPerUnit = vp.scale * dpr;
    const basePxPerUnit = asset.baseWidth / Math.max(vb.width, 1e-4);

    // Activate 1:1 native SVG crop for full view (86%+) or whenever screen density approaches/exceeds base raster
    if (vp.scale < vp.fittedScale * 0.86 && screenPxPerUnit <= basePxPerUnit * 0.72) {
        if (crispRef.current) {
            crispRef.current = null;
            scheduleDraw(false);
        }
        return;
    }

    const halfW = w / (2 * vp.scale);
    const halfH = h / (2 * vp.scale);
    const visMinX = Math.max(clipVb.minX, vp.cx - halfW);
    const visMinY = Math.max(clipVb.minY, vp.cy - halfH);
    const visMaxX = Math.min(clipVb.minX + clipVb.width, vp.cx + halfW);
    const visMaxY = Math.min(clipVb.minY + clipVb.height, vp.cy + halfH);

    const minX = Math.max(clipVb.minX, vp.cx - halfW * 1.15);
    const minY = Math.max(clipVb.minY, vp.cy - halfH * 1.15);
    const cropW = Math.min(clipVb.minX + clipVb.width, vp.cx + halfW * 1.15) - minX;
    const cropH = Math.min(clipVb.minY + clipVb.height, vp.cy + halfH * 1.15) - minY;
    if (cropW <= 0 || cropH <= 0) return;

    const existing = crispRef.current;
    if (existing && visMinX >= existing.x && visMaxX <= existing.x + existing.w && visMinY >= existing.y && visMaxY <= existing.y + existing.h) {
        const existingDensity = existing.pixelWidth / Math.max(existing.w, 1e-4);
        if (existingDensity >= screenPxPerUnit * 0.95 && existingDensity <= screenPxPerUnit * 1.45) {
            return;
        }
    }

    const oversample = 1.18;
    let outW = Math.max(64, Math.round(cropW * screenPxPerUnit * oversample));
    let outH = Math.max(64, Math.round(cropH * screenPxPerUnit * oversample));
    const maxSide = Math.max(outW, outH);
    if (maxSide > 4096) {
        const shrink = 4096 / maxSide;
        outW = Math.max(64, Math.round(outW * shrink));
        outH = Math.max(64, Math.round(outH * shrink));
    }

    const gen = ++crispGenRef.current;
    void decodeSvgToBitmap(asset.svgText, vb, outW, outH, { x: minX, y: minY, w: cropW, h: cropH })
        .then((bmp) => {
            if (gen !== crispGenRef.current || getCurrentAsset() !== asset) {
                if ('close' in bmp && typeof bmp.close === 'function') bmp.close();
                return;
            }
            if (!bmp || bmp.width === 0 || bmp.height === 0) {
                if ('close' in bmp && typeof bmp.close === 'function') bmp.close();
                return;
            }
            const prev = crispRef.current?.canvas;
            if (prev && prev !== bmp && 'close' in prev && typeof prev.close === 'function') {
                prev.close();
            }
            crispRef.current = { canvas: bmp, x: minX, y: minY, w: cropW, h: cropH, pixelWidth: outW, pixelHeight: outH };
            scheduleDraw(false);
        })
        .catch(() => {});
}

