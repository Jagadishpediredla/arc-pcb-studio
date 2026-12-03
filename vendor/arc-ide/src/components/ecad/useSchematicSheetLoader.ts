import { useCallback, useEffect, useRef, useState } from 'react';
import { EcadProjectInfo, SchematicSymbolMeta } from '../../stores/ecadStore';
import type { EcadNetlistData } from '../../stores/ecad/ecadTypes';
import type { KicadSheetGraphResult, SchematicSymbolPrimitives, SchematicWireCluster, SchematicWireSegment, SchPinPoint } from './ecadSchTypes';
import {
    mapWireClustersToNetsStrict,
    parseKicadSchSheet,
    reconcileKicadGraphWithNetlist,
} from './kicadSchematicConnectivity';
import type { ResolvedSchematicSymbol } from './schematicCanvasRenderer';
import { attachSvgPrimitivesToGraph } from './svgSchematicPrimitives';
import {
    createSvgAssetLruCache,
    disposeSvgCanvasAsset,
    extractSchematicRefLabels,
    extractSchematicSymbolPrimitives,
    extractSchematicWires,
    isSvgAssetHealthy,
    loadSvgCanvasAsset,
    readSchFiles,
    readSvgTexts,
    RefLabelBox,
    SvgCanvasAsset,
    SvgViewBox,
} from './svgCanvasUtils';

const GLOBAL_SCHEMATIC_ASSET_CACHE = createSvgAssetLruCache(16);
const GLOBAL_SCHEMATIC_GRAPH_CACHE = new Map<string, KicadSheetGraphResult>();
const GLOBAL_SCHEMATIC_TEXT_CACHE = new Map<string, string>();

function syncSchematicCachesForProject(projectRoot: string | null): void {
    const switched = GLOBAL_SCHEMATIC_ASSET_CACHE.syncProjectRoot(projectRoot);
    if (switched) {
        GLOBAL_SCHEMATIC_GRAPH_CACHE.clear();
        GLOBAL_SCHEMATIC_TEXT_CACHE.clear();
    }
}

function setBoundedMapEntry<T>(map: Map<string, T>, key: string, value: T, maxEntries = 24): void {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
    }
}

function resolveActiveSchPath(project: EcadProjectInfo | null, activeSvgPath: string | null, safeSheetIdx: number): string | null {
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

export interface SheetLoaderArgs {
    project: EcadProjectInfo | null;
    netlist: EcadNetlistData | null;
    schematicSvgs: string[];
    activeSvgPath: string | null;
    safeSheetIdx: number;
    lastRevision: number;
    fitToContent: (vb: SvgViewBox, animate?: boolean) => void;
    scheduleDraw: (immediate?: boolean) => void;
}

export function useSchematicSheetLoader({
    project,
    netlist,
    schematicSvgs,
    activeSvgPath,
    safeSheetIdx,
    lastRevision: _lastRevision,
    fitToContent,
    scheduleDraw,
}: SheetLoaderArgs) {
    const [loadError, setLoadError] = useState<string | null>(null);
    const [hasAsset, setHasAsset] = useState<boolean>(false);
    const [isLoadingSheet, setIsLoadingSheet] = useState<boolean>(false);
    const [sheetReadyToken, setSheetReadyToken] = useState<number>(0);

    const assetRef = useRef<SvgCanvasAsset | null>(null);
    const allSheetsRefLabelsRef = useRef<Map<number, Map<string, RefLabelBox[]>>>(new Map());
    const currentSheetSymbolsRef = useRef<Map<string, ResolvedSchematicSymbol[]>>(new Map());
    const currentSheetPrimitivesRef = useRef<Map<string, SchematicSymbolPrimitives[]>>(new Map());
    const currentSheetWiresRef = useRef<{ segments: SchematicWireSegment[]; clusters: SchematicWireCluster[] }>({
        segments: [],
        clusters: [],
    });
    const currentSheetNetPinsRef = useRef<Map<string, SchPinPoint[]>>(new Map());
    const currentSheetGraphRef = useRef<KicadSheetGraphResult | null>(null);
    const currentSvgLabelsRef = useRef<Map<string, RefLabelBox[]>>(new Map());
    const currentSchTextRef = useRef<string | null>(null);
    const isDirtyFromSvgRef = useRef<boolean>(false);
    const lastFittedSheetKeyRef = useRef<string>('');
    const loadGenRef = useRef<number>(0);
    const projectRef = useRef(project);
    projectRef.current = project;
    const netlistRef = useRef(netlist);
    netlistRef.current = netlist;
    const currentProjectRoot = project ? `${project.project_root || ''}::${project.root_sch_path || ''}` : null;

    // Sync module-level cache project scope in an effect (NEVER wipe on same-project tab remount!)
    useEffect(() => {
        syncSchematicCachesForProject(currentProjectRoot);
        allSheetsRefLabelsRef.current = new Map();
    }, [currentProjectRoot]);

    // Pre-index SVG text labels across multi-sheet projects for cross-sheet symbol jumping
    useEffect(() => {
        if (schematicSvgs.length <= 1) {
            allSheetsRefLabelsRef.current = new Map();
            return;
        }
        let cancelled = false;
        const expectedRoot = currentProjectRoot;
        void readSvgTexts(schematicSvgs).then((texts) => {
            if (cancelled || GLOBAL_SCHEMATIC_ASSET_CACHE.projectRoot !== expectedRoot) return;
            const mapBySheet = new Map<number, Map<string, RefLabelBox[]>>();
            texts.forEach((txt, idx) => {
                if (txt) mapBySheet.set(idx, extractSchematicRefLabels(txt));
            });
            allSheetsRefLabelsRef.current = mapBySheet;
        });
        return () => {
            cancelled = true;
        };
    }, [schematicSvgs, currentProjectRoot]);

    const rebuildCurrentSheetSymbolMap = useCallback(
        (
            sheetIdx: number,
            svgLabels: Map<string, RefLabelBox[]>,
            primitivesMap: Map<string, SchematicSymbolPrimitives[]>,
            viewBox?: { minX: number; minY: number; width: number; height: number } | null,
            paperMm?: [number, number] | null
        ) => {
            const map = new Map<string, ResolvedSchematicSymbol[]>();
            const schSymbols: SchematicSymbolMeta[] = projectRef.current?.sch_symbols || [];
            const valMap = new Map<string, string>();
            for (const c of netlistRef.current?.components || []) {
                valMap.set(c.reference.toUpperCase(), c.value);
            }

            for (const [key, primList] of primitivesMap.entries()) {
                const upper = key.toUpperCase();
                if (primList.length === 0) continue;
                const schSym = schSymbols.find((s) => s.sheet_index === sheetIdx && s.reference.toUpperCase() === upper);
                map.set(
                    upper,
                    primList.map((p) => ({
                        reference: p.reference,
                        value: p.value || schSym?.value || valMap.get(upper) || '',
                        sheetIndex: sheetIdx,
                        cx: p.cx,
                        cy: p.cy,
                        width: p.width,
                        height: p.height,
                        isPower: Boolean(p.isPower || upper.startsWith('#')),
                    }))
                );
            }

            const pw = paperMm && paperMm[0] > 0 ? paperMm[0] : (viewBox && viewBox.width > 0 && viewBox.width < 340 ? 297 : 420);
            const ph = paperMm && paperMm[1] > 0 ? paperMm[1] : (viewBox && viewBox.height > 0 && viewBox.height < 250 ? 210 : 297);
            const scaleX = viewBox && viewBox.width > 0 ? viewBox.width / pw : 1;
            const scaleY = viewBox && viewBox.height > 0 ? viewBox.height / ph : 1;
            const offX = viewBox ? viewBox.minX : 0;
            const offY = viewBox ? viewBox.minY : 0;

            for (const sym of schSymbols) {
                if (sym.sheet_index !== sheetIdx) continue;
                const key = sym.reference.toUpperCase();
                if (map.has(key)) continue;
                map.set(key, [{
                    reference: sym.reference,
                    value: sym.value || valMap.get(key) || '',
                    sheetIndex: sheetIdx,
                    cx: offX + sym.x * scaleX,
                    cy: offY + sym.y * scaleY,
                    width: sym.width * scaleX,
                    height: sym.height * scaleY,
                    isPower: key.startsWith('#'),
                }]);
            }

            for (const [key, boxes] of svgLabels.entries()) {
                const upper = key.toUpperCase();
                if (upper.startsWith('#') || map.has(upper)) continue;
                map.set(
                    upper,
                    boxes.map((b) => ({
                        reference: b.ref,
                        value: valMap.get(upper) || '',
                        sheetIndex: sheetIdx,
                        cx: b.x,
                        cy: b.y,
                        width: Math.max(b.fontSize * 10, 14),
                        height: Math.max(b.fontSize * 10, 14),
                    }))
                );
            }

            currentSheetSymbolsRef.current = map;
        },
        []
    );

    // Reconcile wire clusters if XML netlist arrives asynchronously after SVG/SCH load
    useEffect(() => {
        if (!netlist?.nets || netlist.nets.length === 0) return;
        if (currentSheetGraphRef.current) {
            reconcileKicadGraphWithNetlist(currentSheetGraphRef.current, netlist.nets);
            currentSheetWiresRef.current = {
                segments: currentSheetGraphRef.current.segments,
                clusters: currentSheetGraphRef.current.clusters,
            };
        } else if (currentSheetWiresRef.current.clusters.length > 0) {
            mapWireClustersToNetsStrict(
                currentSheetWiresRef.current.clusters,
                currentSheetPrimitivesRef.current,
                currentSvgLabelsRef.current,
                netlist.nets
            );
        }
        scheduleDraw(false);
    }, [netlist, sheetReadyToken, scheduleDraw]);

    useEffect(() => {
        if (!activeSvgPath) {
            assetRef.current = null;
            currentSheetGraphRef.current = null;
            currentSheetSymbolsRef.current.clear();
            currentSheetPrimitivesRef.current.clear();
            currentSheetNetPinsRef.current.clear();
            currentSheetWiresRef.current = { segments: [], clusters: [] };
            setHasAsset(false);
            setIsLoadingSheet(false);
            scheduleDraw(false);
            return;
        }

        let cancelled = false;
        setLoadError(null);
        const gen = ++loadGenRef.current;
        // activeSvgPath is already SHA-256 content-addressed by Rust render.rs!
        // Keying by activeSvgPath preserves GPU ImageBitmaps across unrelated refreshes & eliminates blink.
        const assetCacheKey = activeSvgPath;
        const activeSchPath = resolveActiveSchPath(projectRef.current, activeSvgPath, safeSheetIdx);
        const graphCacheKey = activeSchPath ? `${activeSchPath}::${activeSvgPath}` : '';

        const applySheetData = (asset: SvgCanvasAsset, graph: KicadSheetGraphResult | null) => {
            assetRef.current = asset;
            const labels = extractSchematicRefLabels(asset.svgText);
            currentSvgLabelsRef.current = labels;
            allSheetsRefLabelsRef.current.set(safeSheetIdx, labels);

            if (graph) {
                attachSvgPrimitivesToGraph(asset.svgText, graph);
                reconcileKicadGraphWithNetlist(graph, netlist?.nets || []);
                currentSheetGraphRef.current = graph;
                currentSheetPrimitivesRef.current = graph.symbolPrimitives;
                currentSheetWiresRef.current = { segments: graph.segments, clusters: graph.clusters };
                currentSheetNetPinsRef.current = graph.netToPinPoints;
                rebuildCurrentSheetSymbolMap(safeSheetIdx, labels, graph.symbolPrimitives, asset.viewBox);
            } else {
                currentSheetGraphRef.current = null;
                const primitives = extractSchematicSymbolPrimitives(asset.svgText);
                currentSheetPrimitivesRef.current = primitives;
                rebuildCurrentSheetSymbolMap(safeSheetIdx, labels, primitives, asset.viewBox);
                const { segments, clusters } = extractSchematicWires(asset.svgText);
                mapWireClustersToNetsStrict(clusters, primitives, labels, netlist?.nets || []);
                currentSheetWiresRef.current = { segments, clusters };
                currentSheetNetPinsRef.current = new Map();
            }

            setHasAsset(true);
            setIsLoadingSheet(false);

            const sheetKey = `${projectRef.current?.project_root || ''}::${safeSheetIdx}`;
            if (lastFittedSheetKeyRef.current !== sheetKey) {
                lastFittedSheetKeyRef.current = sheetKey;
                fitToContent(asset.viewBox, false);
            } else {
                scheduleDraw(true);
            }
            setSheetReadyToken((v) => v + 1);
        };

        syncSchematicCachesForProject(currentProjectRoot);
        const cachedAsset = GLOBAL_SCHEMATIC_ASSET_CACHE.get(assetCacheKey) || null;
        const cachedGraph = graphCacheKey ? GLOBAL_SCHEMATIC_GRAPH_CACHE.get(graphCacheKey) || null : null;
        const cachedText = graphCacheKey ? GLOBAL_SCHEMATIC_TEXT_CACHE.get(graphCacheKey) || null : null;

        if (cachedAsset && (!graphCacheKey || (cachedGraph && cachedText))) {
            currentSchTextRef.current = cachedText;
            isDirtyFromSvgRef.current = false;
            applySheetData(cachedAsset, cachedGraph);
            return;
        }

        if (!assetRef.current) {
            setIsLoadingSheet(true);
        }
        const expectedRoot = currentProjectRoot;
        Promise.all([
            cachedAsset ? Promise.resolve(cachedAsset.svgText) : readSvgTexts([activeSvgPath]).then((r) => r[0] || null),
            cachedGraph || !activeSchPath
                ? Promise.resolve(null)
                : readSchFiles([activeSchPath]).then((r) => r[0] || null).catch(() => null),
        ])
            .then(async ([svgText, schText]) => {
                if (cancelled || gen !== loadGenRef.current || GLOBAL_SCHEMATIC_ASSET_CACHE.projectRoot !== expectedRoot) return;
                if (!svgText || !svgText.trim()) {
                    throw new Error('Failed to read schematic SVG');
                }
                const newlyDecoded = !(cachedAsset && isSvgAssetHealthy(cachedAsset));
                const asset = newlyDecoded ? await loadSvgCanvasAsset(svgText, 4096) : cachedAsset;
                if (cancelled || gen !== loadGenRef.current || GLOBAL_SCHEMATIC_ASSET_CACHE.projectRoot !== expectedRoot) {
                    if (newlyDecoded) disposeSvgCanvasAsset(asset);
                    return;
                }
                if (newlyDecoded) {
                    GLOBAL_SCHEMATIC_ASSET_CACHE.set(assetCacheKey, asset);
                }
                let graph: KicadSheetGraphResult | null = cachedGraph;
                if (schText && schText.trim()) {
                    currentSchTextRef.current = schText;
                    if (graphCacheKey) {
                        setBoundedMapEntry(GLOBAL_SCHEMATIC_TEXT_CACHE, graphCacheKey, schText, 24);
                    }
                    if (!graph) {
                        graph = parseKicadSchSheet(schText, netlist?.nets || []);
                        if (graphCacheKey) {
                            setBoundedMapEntry(GLOBAL_SCHEMATIC_GRAPH_CACHE, graphCacheKey, graph, 24);
                        }
                    }
                }
                isDirtyFromSvgRef.current = false;

                applySheetData(asset, graph);
            })
            .catch((e) => {
                if (!cancelled) {
                    setIsLoadingSheet(false);
                    setHasAsset(false);
                    setLoadError(e?.message || String(e));
                }
            });

        return () => {
            cancelled = true;
        };
    }, [activeSvgPath, safeSheetIdx, currentProjectRoot, fitToContent, rebuildCurrentSheetSymbolMap, scheduleDraw]);

    const applyImmediateSchText = useCallback(
        (schText: string) => {
            if (!schText || !schText.trim()) return;
            currentSchTextRef.current = schText;
            isDirtyFromSvgRef.current = true;
            const graph = parseKicadSchSheet(schText, netlist?.nets || []);
            if (assetRef.current?.svgText) {
                attachSvgPrimitivesToGraph(assetRef.current.svgText, graph);
            }
            reconcileKicadGraphWithNetlist(graph, netlist?.nets || []);
            currentSheetGraphRef.current = graph;
            currentSheetPrimitivesRef.current = graph.symbolPrimitives;
            currentSheetWiresRef.current = { segments: graph.segments, clusters: graph.clusters };
            currentSheetNetPinsRef.current = graph.netToPinPoints;
            rebuildCurrentSheetSymbolMap(safeSheetIdx, currentSvgLabelsRef.current, graph.symbolPrimitives);
            GLOBAL_SCHEMATIC_GRAPH_CACHE.clear();
            GLOBAL_SCHEMATIC_TEXT_CACHE.clear();
            setSheetReadyToken((v) => v + 1);
            scheduleDraw(true);
        },
        [netlist?.nets, rebuildCurrentSheetSymbolMap, safeSheetIdx, scheduleDraw]
    );

    if (
        assetRef.current?.svgText &&
        currentSheetGraphRef.current?.labels &&
        currentSheetGraphRef.current.labels.some((lb) => !lb.primitives)
    ) {
        attachSvgPrimitivesToGraph(assetRef.current.svgText, currentSheetGraphRef.current);
    }

    return {
        loadError,
        hasAsset,
        isLoadingSheet,
        sheetReadyToken,
        assetRef,
        allSheetsRefLabelsRef,
        currentSheetSymbolsRef,
        currentSheetPrimitivesRef,
        currentSheetWiresRef,
        currentSheetNetPinsRef,
        currentSheetGraphRef,
        currentSchTextRef,
        isDirtyFromSvgRef,
        applyImmediateSchText,
    };
}
