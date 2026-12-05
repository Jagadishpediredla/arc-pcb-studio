import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';
import type { Stack3DLayerEntry } from './Pcb2dLayerStack3D';
import {
    createSvgAssetLruCache,
    disposeSvgCanvasAsset,
    extractSchematicRefLabels,
    loadSvgCanvasAsset,
    readSvgTexts,
    RefLabelBox,
    SvgCanvasAsset,
    SvgViewBox,
} from './svgCanvasUtils';
import {
    BoardToSvgTransform,
    computeBoardToSvgTransform,
    extractSvgEdgeCutsBounds,
    normalizeNamedLayerMap,
    resolvePcbComponentBox,
    ResolvedPcbComponentBox,
    SvgBoundsBox,
} from './pcb2dHighlightRenderer';

const COMPARE_LAYER_PRIORITY = [
    'Edge.Cuts',
    'F.Cu',
    'In1.Cu',
    'In2.Cu',
    'In3.Cu',
    'In4.Cu',
    'In5.Cu',
    'In6.Cu',
    'B.Cu',
    'F.SilkS',
    'F.Silkscreen',
    'B.SilkS',
    'B.Silkscreen',
    'F.Mask',
    'B.Mask',
    'F.Paste',
    'B.Paste',
    'F.CrtYd',
    'F.Courtyard',
    'B.CrtYd',
    'B.Courtyard',
    'F.Fab',
    'B.Fab',
];

const COMPARE_LAYER_COLORS: Record<string, string> = {
    'F.Cu': '#EF4444',
    'In1.Cu': '#F59E0B',
    'In2.Cu': '#A855F7',
    'In3.Cu': '#06B6D4',
    'In4.Cu': '#EC4899',
    'In5.Cu': '#F97316',
    'In6.Cu': '#EAB308',
    'B.Cu': '#3B82F6',
    'F.SilkS': '#22D3EE',
    'F.Silkscreen': '#22D3EE',
    'B.SilkS': '#A855F7',
    'B.Silkscreen': '#A855F7',
    'F.Mask': '#8B5CF6',
    'B.Mask': '#14B8A6',
    'F.Paste': '#F472B6',
    'B.Paste': '#FB7185',
    'F.CrtYd': '#38BDF8',
    'B.CrtYd': '#818CF8',
    'Edge.Cuts': '#FBBF24',
    'F.Fab': '#94A3B8',
    'B.Fab': '#64748B',
};

const SHARED_PCB2D_COMPARE_CACHE = createSvgAssetLruCache(48);

function sortCompareLayerNames(names: string[]): string[] {
    return [...names].sort((a, b) => {
        const ia = COMPARE_LAYER_PRIORITY.indexOf(a);
        const ib = COMPARE_LAYER_PRIORITY.indexOf(b);
        return (ia === -1 ? 50 : ia) - (ib === -1 ? 50 : ib);
    });
}

export interface Pcb2dCompareLayersData {
    layers: Stack3DLayerEntry[];
    viewBox: SvgViewBox | null;
    svgEdgeBounds: SvgBoundsBox | null;
    boardToSvg: BoardToSvgTransform | null;
    selectedCompBox: ResolvedPcbComponentBox | null;
    compBoxes: Map<string, ResolvedPcbComponentBox>;
    isLoading: boolean;
}

export function usePcb2dCompareLayers(enabled: boolean): Pcb2dCompareLayersData {
    const {
        project,
        netlist,
        pcb2dResult,
        renderPcb2d,
        isRendering,
        selectedRef,
    } = useEcadStore(
        useShallow((state) => ({
            project: state.project,
            netlist: state.netlist,
            pcb2dResult: state.pcb2dResult,
            renderPcb2d: state.renderPcb2d,
            isRendering: state.isRendering,
            selectedRef: state.selectedRef,
        }))
    );

    const [layers, setLayers] = useState<Stack3DLayerEntry[]>([]);
    const [viewBox, setViewBox] = useState<SvgViewBox | null>(null);
    const [svgEdgeBounds, setSvgEdgeBounds] = useState<SvgBoundsBox | null>(null);
    const [boardToSvg, setBoardToSvg] = useState<BoardToSvgTransform | null>(null);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const compBoxesRef = useRef<Map<string, ResolvedPcbComponentBox>>(new Map());
    const [compBoxesToken, setCompBoxesToken] = useState(0);

    useEffect(() => {
        if (!enabled) return;
        if (!pcb2dResult && project?.pcb_path && !isRendering) {
            void renderPcb2d();
        }
    }, [enabled, pcb2dResult, project?.pcb_path, isRendering, renderPcb2d]);

    useEffect(() => {
        if (!enabled) return;
        const knownLayers = (project?.pcb_layers || []).map((l) => l.canonical_name);
        const named = normalizeNamedLayerMap(
            pcb2dResult?.named_layers,
            pcb2dResult?.artifact_paths,
            knownLayers
        );
        const entries = Object.entries(named);
        const expectedScope = project?.pcb_path
            ? `${project.project_root || ''}::${project.pcb_path}`
            : project?.project_root || null;
        SHARED_PCB2D_COMPARE_CACHE.syncProjectRoot(expectedScope);

        if (entries.length === 0) {
            setLayers([]);
            setViewBox(null);
            setSvgEdgeBounds(null);
            setBoardToSvg(null);
            compBoxesRef.current.clear();
            setCompBoxesToken((t) => t + 1);
            setIsLoading(Boolean(project?.pcb_path && isRendering));
            return;
        }

        let cancelled = false;
        const revKey = pcb2dResult?.revision_hash || '0';
        const nextMap = new Map<string, SvgCanvasAsset>();
        const nextRefs = new Map<string, Array<RefLabelBox & { side: 'top' | 'bottom' }>>();

        const mergeRefMap = (layerName: string, svgText: string) => {
            const side: 'top' | 'bottom' = layerName.startsWith('B.') ? 'bottom' : 'top';
            const parsed = extractSchematicRefLabels(svgText);
            for (const [ref, boxes] of parsed) {
                const tagged = boxes.map((b) => ({ ...b, side }));
                const prev = nextRefs.get(ref);
                if (prev) prev.push(...tagged);
                else nextRefs.set(ref, tagged);
            }
        };

        void (async () => {
            setIsLoading(true);
            try {
                const uncached: Array<[string, string]> = [];
                for (const pair of entries) {
                    const cacheKey = `${pair[1]}::${revKey}`;
                    const cached = SHARED_PCB2D_COMPARE_CACHE.get(cacheKey);
                    if (cached) {
                        nextMap.set(pair[0], cached);
                        if (/Fab|Silk/i.test(pair[0])) mergeRefMap(pair[0], cached.svgText);
                    } else {
                        uncached.push(pair);
                    }
                }

                if (uncached.length > 0) {
                    const texts = await readSvgTexts(uncached.map(([, fp]) => fp));
                    if (cancelled) return;
                    const decoded = await Promise.allSettled(
                        uncached.map(async ([layerName, fp], idx) => {
                            const txt = texts[idx];
                            if (!txt) return null;
                            const asset = await loadSvgCanvasAsset(txt, 2560);
                            if (cancelled || SHARED_PCB2D_COMPARE_CACHE.projectRoot !== expectedScope) {
                                disposeSvgCanvasAsset(asset);
                                return null;
                            }
                            SHARED_PCB2D_COMPARE_CACHE.set(`${fp}::${revKey}`, asset);
                            return [layerName, asset, txt] as const;
                        })
                    );
                    for (const r of decoded) {
                        if (r.status === 'fulfilled' && r.value) {
                            const [lName, asset, txt] = r.value;
                            nextMap.set(lName, asset);
                            if (/Fab|Silk/i.test(lName)) mergeRefMap(lName, txt);
                        }
                    }
                }

                if (cancelled) return;

                const sortedNames = sortCompareLayerNames(Array.from(nextMap.keys()));
                const stackEntries: Stack3DLayerEntry[] = [];
                let firstVb: SvgViewBox | null = null;
                for (const name of sortedNames) {
                    const asset = nextMap.get(name);
                    if (
                        asset &&
                        asset.baseCanvas &&
                        asset.baseCanvas.width > 0 &&
                        asset.baseCanvas.height > 0
                    ) {
                        if (!firstVb) firstVb = asset.viewBox;
                        stackEntries.push({
                            name,
                            asset,
                            color: COMPARE_LAYER_COLORS[name] ?? '#64748B',
                        });
                    }
                }

                const edgeAsset = nextMap.get('Edge.Cuts') || stackEntries[0]?.asset;
                const edgeBounds = firstVb
                    ? extractSvgEdgeCutsBounds(edgeAsset?.svgText, firstVb)
                    : null;

                const resolved = new Map<string, ResolvedPcbComponentBox>();
                let computedTr: BoardToSvgTransform | null = null;
                if (firstVb && project) {
                    const netValueMap = new Map<string, string>();
                    for (const comp of netlist?.components || []) {
                        if (comp.reference) {
                            netValueMap.set(comp.reference.toUpperCase(), comp.value || '');
                        }
                    }
                    computedTr = computeBoardToSvgTransform(
                        project.pcb_footprints || [],
                        firstVb,
                        project.pcb_board_bounds,
                        edgeAsset?.svgText,
                        nextRefs,
                        nextMap.get('Edge.Cuts')?.svgText
                    );
                    if (computedTr) {
                        for (const fp of project.pcb_footprints || []) {
                            const key = fp.reference.toUpperCase();
                            resolved.set(
                                key,
                                resolvePcbComponentBox(fp, netValueMap.get(key) || '', firstVb, computedTr)
                            );
                        }
                    }
                }
                compBoxesRef.current = resolved;
                setCompBoxesToken((t) => t + 1);
                setLayers(stackEntries);
                setViewBox(firstVb);
                setSvgEdgeBounds(edgeBounds);
                setBoardToSvg(computedTr);
                setIsLoading(false);
            } catch {
                if (!cancelled) {
                    setIsLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [enabled, pcb2dResult, project, netlist, isRendering]);

    const selectedCompBox = useMemo(() => {
        if (!selectedRef) return null;
        return compBoxesRef.current.get(selectedRef.toUpperCase()) || null;
    }, [selectedRef, compBoxesToken]);

    return {
        layers,
        viewBox,
        svgEdgeBounds,
        boardToSvg,
        selectedCompBox,
        compBoxes: compBoxesRef.current,
        isLoading,
    };
}
