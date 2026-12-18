import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { EcadProjectInfo } from '../../stores/ecad/ecadTypes';
import { isTauriRuntime, type SvgCanvasAsset, type SvgViewBox } from './svgCanvasUtils';

export type SchematicViewMode = 'sheet' | 'block' | 'cards';

export interface DetectedSchematicBlock {
    index: number;
    id: string;
    title: string;
    kind: 'section_block' | 'hierarchical_sheet' | string;
    boundsMm: [number, number, number, number];
    color: string;
}

interface RawDetectedBlockInfo {
    title: string;
    kind: string;
    bounds_mm: [number, number, number, number];
}

interface SnipTargetResolution {
    ok: boolean;
    file: string;
    paper: string;
    paper_mm: [number, number];
    available_blocks: RawDetectedBlockInfo[];
}

export interface SchematicBlocksState {
    paper: string;
    paperMm: [number, number];
    blocks: DetectedSchematicBlock[];
    isLoading: boolean;
}

const BLOCK_DOT_COLORS = [
    '#38BDF8',
    '#10B981',
    '#F59E0B',
    '#A855F7',
    '#EC4899',
    '#06B6D4',
    '#3B82F6',
    '#F97316',
];

const BLOCK_CACHE = new Map<string, { paper: string; paperMm: [number, number]; blocks: DetectedSchematicBlock[] }>();

export function resolveActiveSchPath(
    project: EcadProjectInfo | null,
    activeSvgPath: string | null,
    safeSheetIdx: number
): string | null {
    if (!project) return null;
    const sheets = project.sheets || [];
    if (activeSvgPath && sheets.length > 0) {
        const svgStem = (activeSvgPath.split(/[\\/]/).pop() || '').replace(/\.svg$/i, '').toLowerCase();
        const byStem = sheets.find((s) => {
            const schStem = (s.split(/[\\/]/).pop() || '').replace(/\.kicad_sch$/i, '').toLowerCase();
            return schStem === svgStem;
        });
        if (byStem) return byStem;
    }
    return sheets[safeSheetIdx] || project.root_sch_path || null;
}

export function buildSheetDisplayItems(
    schematicSvgs: string[],
    sheets: string[] | undefined
): { index: number; name: string }[] {
    const list = sheets || [];
    return schematicSvgs.map((svgPath, idx) => {
        const raw = list[idx] || svgPath;
        const fileName = raw.split(/[\\/]/).pop() || `Sheet ${idx + 1}`;
        return { index: idx, name: fileName.replace(/\.(kicad_sch|svg)$/i, '') || `Sheet ${idx + 1}` };
    });
}

export function resolveSelectedComponentValue(
    selectedRef: string | null,
    project: EcadProjectInfo | null,
    netlist: { components?: { reference: string; value?: string }[] } | null
): string {
    if (!selectedRef) return '';
    const upper = selectedRef.toUpperCase();
    return (
        project?.sch_symbols?.find((s) => s.reference.toUpperCase() === upper)?.value ||
        netlist?.components?.find((c) => c.reference.toUpperCase() === upper)?.value ||
        project?.pcb_footprints?.find((f) => f.reference.toUpperCase() === upper)?.value ||
        ''
    );
}

function parseLeadingBlockNumber(title: string): number | null {
    const m = /^\s*(\d+)\s*[.):-]/.exec(title);
    if (!m) return null;
    const n = Number.parseInt(m[1], 10);
    return Number.isFinite(n) ? n : null;
}

function sortDetectedBlocks(raw: RawDetectedBlockInfo[]): RawDetectedBlockInfo[] {
    return [...raw].sort((a, b) => {
        const na = parseLeadingBlockNumber(a.title);
        const nb = parseLeadingBlockNumber(b.title);
        if (na !== null && nb !== null && na !== nb) return na - nb;
        const rowDiff = a.bounds_mm[1] - b.bounds_mm[1];
        if (Math.abs(rowDiff) > 15) return rowDiff;
        return a.bounds_mm[0] - b.bounds_mm[0];
    });
}

/**
 * Converts a block's KiCad schematic bounds in millimeters `[x1, y1, x2, y2]`
 * into SVG viewBox coordinates with subtle clean padding around the dashed frame.
 */
export function blockBoundsToSvgViewBox(
    boundsMm: [number, number, number, number],
    paperMm: [number, number],
    sheetViewBox: SvgViewBox,
    padMm = 3.2
): SvgViewBox {
    const pw = paperMm[0] > 0 ? paperMm[0] : 420;
    const ph = paperMm[1] > 0 ? paperMm[1] : 297;
    const scaleX = sheetViewBox.width / pw;
    const scaleY = sheetViewBox.height / ph;

    const rawX1 = Math.max(0, Math.min(boundsMm[0], boundsMm[2]) - padMm);
    const rawY1 = Math.max(0, Math.min(boundsMm[1], boundsMm[3]) - padMm);
    const rawX2 = Math.min(pw, Math.max(boundsMm[0], boundsMm[2]) + padMm);
    const rawY2 = Math.min(ph, Math.max(boundsMm[1], boundsMm[3]) + padMm);

    const minX = sheetViewBox.minX + rawX1 * scaleX;
    const minY = sheetViewBox.minY + rawY1 * scaleY;
    const width = Math.max(1, (rawX2 - rawX1) * scaleX);
    const height = Math.max(1, (rawY2 - rawY1) * scaleY);

    return {
        ...sheetViewBox,
        minX,
        minY,
        width,
        height,
    };
}

export function useSchematicBlocks(
    schPath: string | null,
    lastRevision: number
): SchematicBlocksState {
    const [state, setState] = useState<SchematicBlocksState>({
        paper: 'A3',
        paperMm: [420, 297],
        blocks: [],
        isLoading: false,
    });

    useEffect(() => {
        if (!schPath || !isTauriRuntime()) {
            setState((prev) =>
                !prev.isLoading && prev.blocks.length === 0 && prev.paper === 'A3'
                    ? prev
                    : { paper: 'A3', paperMm: [420, 297], blocks: [], isLoading: false }
            );
            return;
        }

        const cacheKey = `${schPath}::${lastRevision}`;
        const cached = BLOCK_CACHE.get(cacheKey);
        if (cached) {
            setState((prev) =>
                !prev.isLoading &&
                prev.paper === cached.paper &&
                prev.blocks === cached.blocks
                    ? prev
                    : { ...cached, isLoading: false }
            );
            return;
        }

        let cancelled = false;
        setState((prev) => (prev.isLoading ? prev : { ...prev, isLoading: true }));

        void invoke<SnipTargetResolution>('ecad_inspect_snip_target', {
            file: schPath,
            block: null,
            componentRef: null,
            surroundingsMm: null,
        })
            .then((res) => {
                if (cancelled) return;
                const sectionOnly = (res?.available_blocks || []).filter(
                    (b) => b.kind === 'section_block'
                );
                const sorted = sortDetectedBlocks(sectionOnly);
                const blocks: DetectedSchematicBlock[] = sorted.map((b, idx) => ({
                    index: idx,
                    id: `${idx}:${b.title}`,
                    title: b.title.trim() || `Block ${idx + 1}`,
                    kind: b.kind || 'section_block',
                    boundsMm: b.bounds_mm,
                    color: b.kind === 'hierarchical_sheet'
                        ? '#38BDF8'
                        : BLOCK_DOT_COLORS[idx % BLOCK_DOT_COLORS.length]!,
                }));
                const entry = {
                    paper: res?.paper || 'A3',
                    paperMm: (res?.paper_mm && res.paper_mm[0] > 0 ? res.paper_mm : [420, 297]) as [number, number],
                    blocks,
                };
                if (BLOCK_CACHE.size > 32) BLOCK_CACHE.clear();
                BLOCK_CACHE.set(cacheKey, entry);
                setState({ ...entry, isLoading: false });
            })
            .catch(() => {
                if (!cancelled) {
                    setState({ paper: 'A3', paperMm: [420, 297], blocks: [], isLoading: false });
                }
            });

        return () => {
            cancelled = true;
        };
    }, [schPath, lastRevision]);

    return state;
}

export function isPointInsideViewBox(wx: number, wy: number, vb: SvgViewBox | null): boolean {
    if (!vb) return true;
    return wx >= vb.minX && wx <= vb.minX + vb.width && wy >= vb.minY && wy <= vb.minY + vb.height;
}

interface UseSchematicBlockFocusArgs {
    activeSheetPath: string | null;
    sheetReadyToken: number;
    paperMm: [number, number];
    blocks: DetectedSchematicBlock[];
    totalSheets: number;
    safeSheetIdx: number;
    viewMode: SchematicViewMode;
    setViewMode: React.Dispatch<React.SetStateAction<SchematicViewMode>>;
    activeBlockViewBoxRef: React.MutableRefObject<SvgViewBox | null>;
    assetRef: React.MutableRefObject<SvgCanvasAsset | null>;
    setActiveSheetIndex: (idx: number) => void;
    fitToContent: (vb: SvgViewBox, animate?: boolean) => void;
    onClearCrisp: () => void;
}

export function useSchematicBlockFocus({
    activeSheetPath,
    sheetReadyToken,
    paperMm,
    blocks,
    totalSheets,
    safeSheetIdx,
    viewMode,
    setViewMode,
    activeBlockViewBoxRef,
    assetRef,
    setActiveSheetIndex,
    fitToContent,
    onClearCrisp,
}: UseSchematicBlockFocusArgs) {
    const [activeBlockIndex, setActiveBlockIndex] = useState<number | null>(null);
    const prevSheetReadyRef = useRef<number>(sheetReadyToken);

    useEffect(() => {
        activeBlockViewBoxRef.current = null;
        setViewMode('sheet');
        setActiveBlockIndex(null);
    }, [activeSheetPath]);

    useEffect(() => {
        if (activeBlockIndex !== null && activeBlockIndex >= blocks.length) {
            activeBlockViewBoxRef.current = null;
            setActiveBlockIndex(null);
            if (viewMode === 'block') setViewMode('sheet');
        }
        if (viewMode === 'cards' && blocks.length === 0) {
            setViewMode('sheet');
        }
    }, [blocks.length, activeBlockIndex, viewMode]);

    // Keep isolated block bounds synced after live schematic edits / SVG reloads
    useEffect(() => {
        const asset = assetRef.current;
        const reloaded = prevSheetReadyRef.current !== sheetReadyToken;
        prevSheetReadyRef.current = sheetReadyToken;
        if (!asset || viewMode !== 'block' || activeBlockIndex === null) return;
        const blk = blocks[activeBlockIndex];
        if (!blk) return;
        const blkVb = blockBoundsToSvgViewBox(blk.boundsMm, paperMm, asset.viewBox, 3.2);
        activeBlockViewBoxRef.current = blkVb;
        if (reloaded) {
            onClearCrisp();
            fitToContent(blkVb, false);
        }
    }, [blocks, paperMm, sheetReadyToken, viewMode, activeBlockIndex, assetRef, fitToContent, onClearCrisp]);

    const applyBlockFocus = useCallback(
        (mode: SchematicViewMode, blockIdx: number | null, animate = false) => {
            setViewMode(mode);
            setActiveBlockIndex(blockIdx);
            onClearCrisp();
            const asset = assetRef.current;
            if (!asset) return;
            if (mode === 'block' && blockIdx !== null && blocks[blockIdx]) {
                const blkVb = blockBoundsToSvgViewBox(blocks[blockIdx]!.boundsMm, paperMm, asset.viewBox, 3.2);
                activeBlockViewBoxRef.current = blkVb;
                fitToContent(blkVb, animate);
            } else {
                activeBlockViewBoxRef.current = null;
                if (mode === 'sheet') fitToContent(asset.viewBox, animate);
            }
        },
        [blocks, paperMm, assetRef, fitToContent, onClearCrisp]
    );

    const resetBlockFocus = useCallback(() => {
        activeBlockViewBoxRef.current = null;
        setActiveBlockIndex(null);
        setViewMode('sheet');
        onClearCrisp();
    }, [onClearCrisp]);

    const revealWorldPoint = useCallback(
        (wx: number, wy: number) => {
            const clipVb = activeBlockViewBoxRef.current;
            if (viewMode !== 'cards' && isPointInsideViewBox(wx, wy, clipVb)) return;
            const asset = assetRef.current;
            if (asset && viewMode === 'block' && blocks.length > 0) {
                const hitIdx = blocks.findIndex((b) =>
                    isPointInsideViewBox(wx, wy, blockBoundsToSvgViewBox(b.boundsMm, paperMm, asset.viewBox, 3.2))
                );
                if (hitIdx >= 0) {
                    const blkVb = blockBoundsToSvgViewBox(blocks[hitIdx]!.boundsMm, paperMm, asset.viewBox, 3.2);
                    activeBlockViewBoxRef.current = blkVb;
                    setActiveBlockIndex(hitIdx);
                    setViewMode('block');
                    onClearCrisp();
                    return;
                }
            }
            resetBlockFocus();
        },
        [viewMode, assetRef, blocks, paperMm, onClearCrisp, resetBlockFocus]
    );

    const handleStepTarget = useCallback(
        (delta: -1 | 1) => {
            if (blocks.length === 0) {
                if (totalSheets > 1) setActiveSheetIndex((safeSheetIdx + delta + totalSheets) % totalSheets);
                return;
            }
            const totalSlots = blocks.length + 1;
            const curSlot = viewMode === 'block' && activeBlockIndex !== null ? activeBlockIndex + 1 : 0;
            const nextSlot = (curSlot + delta + totalSlots) % totalSlots;
            if (nextSlot === 0) applyBlockFocus('sheet', null, false);
            else applyBlockFocus('block', nextSlot - 1, false);
        },
        [blocks.length, totalSheets, safeSheetIdx, setActiveSheetIndex, viewMode, activeBlockIndex, applyBlockFocus]
    );

    return {
        viewMode,
        activeBlockIndex,
        activeBlockViewBoxRef,
        applyBlockFocus,
        resetBlockFocus,
        revealWorldPoint,
        handleStepTarget,
    };
}

