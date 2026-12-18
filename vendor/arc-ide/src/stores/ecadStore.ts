import { createEcadPcb3dPlacementActions } from "./ecad/ecadPcb3dPlacementActions";
import { create } from 'zustand';
import { isTauriRuntime, tauriInvoke } from '../services/ipc/tauriClient';
import { ALL_POWER_RAILS_KEY, ALL_SIGNAL_NETS_KEY, type PowerThermalSimResult, type RailOverrideInput } from '../components/ecad/pcb3dPowerThermalTypes';
import { augmentPowerThermalWithSignals } from '../components/ecad/pcb3dSignalAnalyzer';
import { EcadActiveTab, EcadNetlistData, EcadStoreState, Pcb2dRotationDeg, Pcb2dSideMode, PcbCopperLayersMode, PcbLayerPresetId, PcbPlacementDensityMode, PcbPlacementSideMode } from './ecad/ecadTypes';
import {
    clearSavedEcadSession,
    clearSavedRecentEcadFiles,
    getLastActiveEcadTab,
    getSavedEcadSession,
    getSavedRecentEcadFiles,
    normalizeFsPath,
    saveLastActiveEcadTab,
    purgeDeletedPathsFromSavedSessions,
    removeSavedRecentEcadFile,
    saveEcadSession,
    saveRecentEcadFile,
} from './ecad/ecadSessionPersistence';
import { readStorageString, writeStorageString } from '../services/storage/workspaceStorage';
import { createEcadProjectActions } from './ecad/ecadProjectActions';
import { syncAndRoutePcbOnEntryIfNeeded } from '../services/ecad/ecadAutoPcbSync';
import { useEcadChoreographyStore } from './ecad/ecadChoreographyStore';
import { arcToast } from '../utils/toast';

export * from './ecad/ecadTypes';
export {
    clearSavedEcadSession,
    clearSavedRecentEcadFiles,
    findBestKicadFileInMap,
    getLastActiveEcadTab,
    getSavedEcadSession,
    getSavedRecentEcadFiles,
    isPathInsideWorkspace,
    isValidKicadSessionPath,
    resolveStartupEcadCandidate,
    removeSavedRecentEcadFile,
    saveRecentEcadFile,
} from './ecad/ecadSessionPersistence';

export function getOppositePcbLayerName(name: string): string {
    if (name.startsWith('F.')) return 'B.' + name.slice(2);
    if (name.startsWith('B.')) return 'F.' + name.slice(2);
    if (name.startsWith('F_')) return 'B_' + name.slice(2);
    if (name.startsWith('B_')) return 'F_' + name.slice(2);
    return name;
}

const PLACEMENT_SIDE_STORAGE_KEY = 'arc_pcb_placement_side_mode';
const PLACEMENT_DENSITY_STORAGE_KEY = 'arc_pcb_placement_density_mode';
const COPPER_LAYERS_STORAGE_KEY = 'arc_pcb_copper_layers_mode';

function getInitialPlacementSideMode(): PcbPlacementSideMode {
    const raw = readStorageString(PLACEMENT_SIDE_STORAGE_KEY, 'top_only');
    return raw === 'double_sided' ? 'double_sided' : 'top_only';
}

function getInitialPlacementDensityMode(): PcbPlacementDensityMode {
    const raw = readStorageString(PLACEMENT_DENSITY_STORAGE_KEY, 'balanced');
    if (raw === 'compact' || raw === 'relaxed') return raw;
    return 'balanced';
}

function getInitialCopperLayersMode(): PcbCopperLayersMode {
    const raw = readStorageString(COPPER_LAYERS_STORAGE_KEY, '2');
    if (raw === '2' || raw === '4' || raw === '6' || raw === 'auto') return raw;
    return '2';
}

function getInitialActiveTab(): EcadActiveTab {
    return getLastActiveEcadTab();
}

function getInitialActiveSheetIndex(): number {
    const saved = getSavedEcadSession(readStorageString('projectPath') || undefined);
    return typeof saved?.activeSheetIndex === 'number' && saved.activeSheetIndex >= 0
        ? saved.activeSheetIndex
        : 0;
}

let recentFileCheck: Promise<void> | undefined;

export const useEcadStore = create<EcadStoreState>((set, get) => ({
    dependencyReport: null,
    isCheckingDeps: false,
    isInstallingDeps: false,
    installProgress: null,
    installError: null,

    project: null,
    netlist: null,
    activeTab: getInitialActiveTab(),
    activeSheetIndex: getInitialActiveSheetIndex(),
    inspectorTab: 'components',
    isInspectorOpen: false,
    isLayerPanelOpen: false,
    splitView: false,
    displayUnit: 'mm',

    schematicSvgs: [],
    pcb2dResult: null,
    pcb2dSideMode: 'all',
    pcb2dLayerMode: 'all',
    pcb2dShiftIndex: 0,
    pcb2dFlipped: false,
    pcb2dRotationDeg: 0,
    pcb2dStack3d: false,
    pcb2dBareBoardView: false,
    pcb3dGlbPath: null,
    pcb3dRevision: '',
    pcb3dXray: false,
    pcb3dShowParts: true,
    pcb3dShowCopper: true,
    pcb3dDimOthers: true,
    pcbSimDomain: 'power',
    pcbSimMode: 'thermal',
    pcbSimResult: null,
    pcbSimLoading: false,
    pcbSimError: null,
    pcbSimRailNet: null,
    pcbSimSignalFilter: 'all',
    pcbSimSignalNet: ALL_SIGNAL_NETS_KEY,
    pcbSimLoadOverrides: {},
    pcbSimAirflowMS: 0,
    pcbPlacementSideMode: getInitialPlacementSideMode(),
    pcbPlacementDensityMode: getInitialPlacementDensityMode(),
    pcbCopperLayersMode: getInitialCopperLayersMode(),
    layerVisibility: {},
    viewportMeta: {
        schematicZoomPct: 100,
        schematicCenterX: 0,
        schematicCenterY: 0,
        cursorXMm: null,
        cursorYMm: null,
        cursorSnapLabel: null,
        pcb2dZoomPct: 100,
        pcb2dCenterX: 0,
        pcb2dCenterY: 0,
        pcb3dPreset: 'iso',
        pcb3dDistanceRatio: 1,
    },

    selectedRef: null,
    selectedNet: null,
    ercReport: null,
    drcReport: null,
    netParityReport: null,
    pcbAuditOpen: false,
    isAuditingPcb: false,
    isBackgroundSyncingPcb: false,
    validationModal: null,
    isValidating: null,

    isRendering: false,
    isDetectingProject: false,
    isSnipLocked: false,
    autoLayoutProgress: null,
    liveBuildSnapshot: null,
    lastAutoLayoutTimings: null,
    lastAutoLayoutDurationSec: null,
    moveRouteStartedAtMs: null,
    moveRouteLabel: null,
    lastMoveRouteTimings: null,
    lastError: null,
    lastRevision: 0,

    recentFiles: getSavedRecentEcadFiles(),
    syncRecentFiles: async () => {
        if (!isTauriRuntime()) return;
        recentFileCheck ??= (async () => {
            const entries = get().recentFiles;
            const results = await Promise.allSettled(entries.map(({ path }) =>
                tauriInvoke<boolean>('file_exists', { path }, { timeoutMs: 3000 })
            ));
            for (const [index, result] of results.entries()) {
                const entry = entries[index];
                if (result.status === 'fulfilled' && !result.value && get().recentFiles.includes(entry)) {
                    get().removeRecentFile(entry.path);
                }
            }
        })().finally(() => { recentFileCheck = undefined; });
        return recentFileCheck;
    },
    revealRecentFile: async (path) => {
        try {
            await tauriInvoke('reveal_in_explorer', { path });
        } catch (error) {
            await get().syncRecentFiles();
            set({ lastError: String(error) });
        }
    },
    deleteRecentFile: async (path) => {
        const sep = path.includes('\\') ? '\\' : '/';
        const lastSlash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
        const parentDir = lastSlash > 0 ? path.slice(0, lastSlash) : '';
        const fileName = lastSlash >= 0 ? path.slice(lastSlash + 1) : path;
        const lowerName = fileName.toLowerCase();
        const isKicadBundle = /\.(kicad_pro|kicad_sch|kicad_pcb)$/i.test(lowerName);
        const stem = fileName.replace(/\.(kicad_pro|kicad_sch|kicad_pcb|kicad_prl)$/i, '');
        const normParent = normalizeFsPath(parentDir);
        const isStandaloneCircuitFolder =
            isKicadBundle &&
            (normParent.includes('/.arc/circuits/') || normParent.includes('/arc/circuits/'));

        const deletedPaths = new Set<string>([normalizeFsPath(path)]);
        try {
            if (isStandaloneCircuitFolder && parentDir) {
                await tauriInvoke('delete_file', { path: parentDir });
            } else if (isKicadBundle && parentDir && stem) {
                const bundleCandidates = [
                    path,
                    `${parentDir}${sep}${stem}.kicad_pro`,
                    `${parentDir}${sep}${stem}.kicad_sch`,
                    `${parentDir}${sep}${stem}.kicad_pcb`,
                    `${parentDir}${sep}${stem}.kicad_prl`,
                    `${parentDir}${sep}kicad.json`,
                ];
                const uniqueCandidates = Array.from(new Set(bundleCandidates));
                for (const cand of uniqueCandidates) {
                    deletedPaths.add(normalizeFsPath(cand));
                    await tauriInvoke('delete_file', { path: cand });
                }
            } else {
                await tauriInvoke('delete_file', { path });
            }
        } catch (error) {
            arcToast.error(`Failed to delete ${stem || fileName}`);
            throw error;
        }

        // Remove all matching recent entries (entire folder if standalone circuit, or bundle files)
        const currentRecents = get().recentFiles || [];
        for (const item of currentRecents) {
            const normItem = normalizeFsPath(item?.path);
            if (!normItem) continue;
            if (
                (isStandaloneCircuitFolder && normParent && (normItem === normParent || normItem.startsWith(`${normParent}/`))) ||
                deletedPaths.has(normItem)
            ) {
                get().removeRecentFile(item.path);
            }
        }

        purgeDeletedPathsFromSavedSessions(
            deletedPaths,
            isStandaloneCircuitFolder ? parentDir : null
        );

        const active = get().project;
        const activeFiles = active
            ? [active.pro_path, active.root_sch_path, active.pcb_path, ...active.sheets]
                  .filter(Boolean)
                  .map((f) => normalizeFsPath(f))
            : [];
        const matchesActive =
            active &&
            ((isStandaloneCircuitFolder && normParent && normalizeFsPath(active.project_root) === normParent) ||
                activeFiles.some((f) => deletedPaths.has(f)));

        if (matchesActive) {
            get().clearProject();
        }
        arcToast.success(`Deleted ${isKicadBundle ? stem : fileName} from disk`);
    },
    addRecentFile: (file) => {
        if (!file?.path) return;
        const norm = normalizeFsPath(file.path);
        const current = get().recentFiles || [];
        const filtered = current.filter((item) => item?.path && normalizeFsPath(item.path) !== norm && item.path !== file.path);
        const updated = [file, ...filtered].slice(0, 20);
        saveRecentEcadFile(file);
        set({ recentFiles: updated });
    },
    clearRecentFiles: () => {
        clearSavedRecentEcadFiles();
        set({ recentFiles: [] });
    },
    removeRecentFile: (filePath) => {
        const norm = normalizeFsPath(filePath);
        const current = get().recentFiles || [];
        const updated = current.filter((item) => item?.path && normalizeFsPath(item.path) !== norm && item.path !== filePath);
        removeSavedRecentEcadFile(filePath, updated);
        set({ recentFiles: updated });
    },

    setDetectingProject: (detecting) => set({ isDetectingProject: detecting }),
    setSnipLocked: (locked) => {
        if (locked) useEcadChoreographyStore.getState().snapForSnip();
        set({ isSnipLocked: locked });
    },

    ...createEcadProjectActions(set, get),
    ...createEcadPcb3dPlacementActions(set, get),

    setActiveTab: (tab) => {
        set((s) => ({
            activeTab: tab,
            ...(tab !== 'schematic'
                ? {
                      viewportMeta: {
                          ...s.viewportMeta,
                          cursorXMm: null,
                          cursorYMm: null,
                          cursorSnapLabel: null,
                      },
                  }
                : {}),
        }));
        const state = get();
        saveLastActiveEcadTab(tab);
        saveEcadSession({ activeTab: tab, projectRoot: state.project?.project_root });
        if (tab === 'schematic' && state.schematicSvgs.length === 0 && state.project?.root_sch_path) {
            void state.renderSchematic();
        } else if (tab === 'pcb_2d' || tab === 'pcb_3d') {
            if (state.project?.root_sch_path && !state.netlist) {
                const targetRoot = state.project.project_root;
                void tauriInvoke<EcadNetlistData>('ecad_get_components_and_nets', {
                    projectRoot: state.project.project_root,
                    rootSchPath: state.project.root_sch_path,
                })
                    .then((nl) => {
                        if (nl && get().project?.project_root === targetRoot) set({ netlist: nl });
                    })
                    .catch(() => {});
            }
            if (state.project?.root_sch_path) {
                // First entry with no .kicad_pcb yet waits for explicit Auto Create & Route;
                // existing boards detect schematic hash drift on tab switch and run live incremental placement & FastRoute.
                void syncAndRoutePcbOnEntryIfNeeded({
                    project: state.project,
                    netlist: state.netlist,
                    setNetlist: (nl) => set({ netlist: nl }),
                    setRendering: (rendering) => set({ isRendering: rendering }),
                    setBackgroundSyncing: (syncing) => set({ isBackgroundSyncingPcb: syncing }),
                    liveCallbacks: {
                        setProgress: (autoLayoutProgress) => set({ autoLayoutProgress }),
                        updateSnapshot: (updater) => set({ liveBuildSnapshot: updater(get().liveBuildSnapshot) }),
                        setTimings: (lastAutoLayoutTimings, lastAutoLayoutDurationSec) =>
                            set({ lastAutoLayoutTimings, lastAutoLayoutDurationSec }),
                    },
                    clearDirtyPlacement: () => set({ pcbPlacementDirty: false }),
                    onAfterSyncAndRoute: () => void get().runUnifiedAudit({ silent: true }),
                    setError: (error) => set({ lastError: error }),
                    refreshProject: (f, files) => get().refreshActiveProject(f, files),
                    isStillActiveProject: (root) => get().project?.project_root === root,
                }).then((didSync) => {
                    if (didSync) return;
                    const cur = get();
                    if (tab === 'pcb_2d' && cur.pcbPlacementDirty && cur.project?.pcb_path) {
                        void cur.runDeferredPcbRouting({ stayIn3d: false });
                    } else if (tab === 'pcb_2d' && !cur.pcb2dResult && cur.project?.pcb_path) {
                        void cur.renderPcb2d();
                    } else if (tab === 'pcb_3d' && !cur.pcb3dGlbPath && cur.project?.pcb_path) {
                        void cur.renderPcb3d();
                    }
                });
            } else if (tab === 'pcb_2d' && state.pcbPlacementDirty && state.project?.pcb_path) {
                void state.runDeferredPcbRouting({ stayIn3d: false });
            } else if (tab === 'pcb_2d' && !state.pcb2dResult && state.project?.pcb_path) {
                void state.renderPcb2d();
            } else if (tab === 'pcb_3d' && !state.pcb3dGlbPath && state.project?.pcb_path) {
                void state.renderPcb3d();
            }
        }
    },

    setActiveSheetIndex: (idx) => {
        set({ activeSheetIndex: idx });
        saveEcadSession({ activeSheetIndex: idx, projectRoot: get().project?.project_root });
    },

    setInspectorTab: (tab) => set({ inspectorTab: tab, isInspectorOpen: true }),
    setInspectorOpen: (open) => set({ isInspectorOpen: open }),
    setPcbSimDomain: (domain) =>
        set((state) => {
            const isSigMode = state.pcbSimMode.startsWith('sig_');
            const nextMode =
                domain === 'signals'
                    ? isSigMode
                        ? state.pcbSimMode
                        : 'sig_buses'
                    : isSigMode
                      ? 'thermal'
                      : state.pcbSimMode;
            return { pcbSimDomain: domain, pcbSimMode: nextMode };
        }),
    setPcbSimMode: (mode) =>
        set({
            pcbSimMode: mode,
            pcbSimDomain: mode.startsWith('sig_') ? 'signals' : 'power',
        }),
    setPcbSimRailNet: (net) => set({ pcbSimRailNet: net }),
    setPcbSimSignalFilter: (role) => set({ pcbSimSignalFilter: role }),
    setPcbSimSignalNet: (net) => set({ pcbSimSignalNet: net }),
    setPcbSimLoadOverride: (net, amps, autoRun = true) => {
        const next = { ...get().pcbSimLoadOverrides, [net]: amps };
        set({ pcbSimLoadOverrides: next });
        if (autoRun) void get().runPcbPowerThermalSim(next, get().pcbSimAirflowMS);
    },
    togglePcbSimAirflow: (autoRun = true) => {
        const nextAir = get().pcbSimAirflowMS > 0 ? 0 : 1.5;
        set({ pcbSimAirflowMS: nextAir });
        if (autoRun) void get().runPcbPowerThermalSim(get().pcbSimLoadOverrides, nextAir);
    },
    runPcbPowerThermalSim: async (overridesMap, airflow) => {
        const pcbPath = get().project?.pcb_path;
        if (!pcbPath || !isTauriRuntime()) {
            set({ pcbSimError: 'Open a KiCad PCB project to simulate', pcbSimLoading: false });
            return;
        }
        const effectiveOverrides = overridesMap ?? get().pcbSimLoadOverrides;
        const effectiveAirflow = airflow ?? get().pcbSimAirflowMS;
        set({ pcbSimLoading: true, pcbSimError: null });
        try {
            const railOverrides: RailOverrideInput[] = Object.entries(effectiveOverrides)
                .filter(([, amps]) => Number.isFinite(amps) && amps > 0)
                .map(([net, totalLoadA]) => ({ net, totalLoadA }));
            let res = await tauriInvoke<PowerThermalSimResult>('ecad_simulate_pcb_power_thermal', {
                request: {
                    pcbPath,
                    ambientC: 25,
                    airflowMS: effectiveAirflow,
                    vertical: false,
                    railOverrides,
                },
            });
            if (!Array.isArray(res.signals)) {
                try {
                    const pcbText = await tauriInvoke<string>('read_file', { path: pcbPath });
                    if (typeof pcbText === 'string' && pcbText.length > 0) {
                        res = augmentPowerThermalWithSignals(pcbText, res);
                    }
                } catch {
                    // Fallback signal analysis skipped if file read unavailable
                }
            }
            const prevRail = get().pcbSimRailNet;
            const nextRail =
                prevRail === ALL_POWER_RAILS_KEY || (prevRail && res.rails.some((r) => r.net === prevRail))
                    ? prevRail
                    : res.rails.find((r) => !r.ground)?.net ?? res.rails[0]?.net ?? null;
            const prevSig = get().pcbSimSignalNet;
            const sigs = res.signals ?? [];
            const nextSig =
                prevSig === ALL_SIGNAL_NETS_KEY || (prevSig && sigs.some((s) => s.net === prevSig))
                    ? prevSig
                    : ALL_SIGNAL_NETS_KEY;
            set({
                pcbSimResult: res,
                pcbSimRailNet: nextRail,
                pcbSimSignalNet: nextSig,
                pcbSimLoading: false,
            });
        } catch (err) {
            set({
                pcbSimError: err instanceof Error ? err.message : String(err),
                pcbSimLoading: false,
            });
        }
    },
    resetPcbSimState: () =>
        set({
            pcbSimResult: null,
            pcbSimError: null,
            pcbSimLoading: false,
            pcbSimRailNet: null,
            pcbSimSignalFilter: 'all',
            pcbSimSignalNet: ALL_SIGNAL_NETS_KEY,
            pcbSimLoadOverrides: {},
        }),
    setLayerPanelOpen: (open) => set({ isLayerPanelOpen: open }),
    setSplitView: (split) => {
        set({ splitView: split });
        if (!split) return;
        const state = get();
        if (state.project?.root_sch_path && state.schematicSvgs.length === 0) {
            void state.renderSchematic();
        }
        if (state.project?.pcb_path && !state.pcb2dResult) {
            void state.renderPcb2d();
        }
    },
    toggleDisplayUnit: () =>
        set((st) => ({ displayUnit: st.displayUnit === 'mm' ? 'mil' : 'mm' })),
    applyLayerPreset: (preset: PcbLayerPresetId) => {
        const layers = get().project?.pcb_layers || [];
        if (preset === 'default') {
            get().resetDefaultLayerVisibility();
            return;
        }
        if (preset === 'all') {
            get().setAllLayerVisibility(true);
            const rendered = get().pcb2dResult?.named_layers || {};
            if (layers.some((l) => !rendered[l.canonical_name]) && get().project?.pcb_path) {
                void get().renderPcb2d();
            }
            return;
        }
        const next: Record<string, boolean> = {};
        const rendered = get().pcb2dResult?.named_layers || {};
        let needsRender = false;
        for (const l of layers) {
            const n = l.canonical_name;
            let vis = false;
            if (preset === 'top') {
                vis = n === 'F.Cu' || n === 'F.SilkS' || n === 'F.Silkscreen' || n === 'F.Mask' || n === 'Edge.Cuts';
            } else if (preset === 'bottom') {
                vis = n === 'B.Cu' || n === 'B.SilkS' || n === 'B.Silkscreen' || n === 'B.Mask' || n === 'Edge.Cuts';
            } else if (preset === 'fab') {
                vis = n === 'Edge.Cuts' || n.includes('Silk') || n.includes('Fab') || n.includes('CrtYd') || n.includes('Courtyard');
            }
            next[n] = vis;
            if (vis && !rendered[n]) needsRender = true;
        }
        set({ layerVisibility: next });
        if (needsRender && get().project?.pcb_path) {
            void get().renderPcb2d();
        }
    },

    setPcb2dSideMode: (mode) => {
        const prevMode = get().pcb2dSideMode;
        const curVis = get().layerVisibility;
        const projectLayers = get().project?.pcb_layers || [];
        const allKnownNames = new Set<string>([
            ...projectLayers.map((l) => l.canonical_name),
            ...Object.keys(curVis),
        ]);
        const next: Record<string, boolean> = { ...curVis };
        if (mode === 'bottom') {
            for (const name of allKnownNames) {
                const pl = projectLayers.find((l) => l.canonical_name === name);
                const isFront = name.startsWith('F.');
                const isBack = name.startsWith('B.');
                if (isBack) {
                    const frontCounterpart = 'F.' + name.slice(2);
                    if (prevMode !== 'bottom' && curVis[frontCounterpart] !== undefined) {
                        next[name] = Boolean(curVis[frontCounterpart] || curVis[name]);
                    } else if (curVis[name] !== undefined && prevMode === 'bottom') {
                        next[name] = Boolean(curVis[name]);
                    } else if (allKnownNames.has(frontCounterpart)) {
                        const frontPl = projectLayers.find((l) => l.canonical_name === frontCounterpart);
                        next[name] = Boolean(frontPl?.visible_default ?? pl?.visible_default ?? curVis[name]);
                    } else {
                        next[name] = pl ? Boolean(pl.visible_default) : Boolean(curVis[name]);
                    }
                    if (name === 'B.Cu' || name === 'B.SilkS' || name === 'B.Silkscreen') {
                        next[name] = true;
                    }
                } else if (isFront) {
                    next[name] = false;
                } else {
                    next[name] = name === 'Edge.Cuts' ? true : pl ? Boolean(pl.visible_default) : Boolean(curVis[name]);
                }
            }
        } else if (mode === 'top') {
            for (const name of allKnownNames) {
                const pl = projectLayers.find((l) => l.canonical_name === name);
                const isFront = name.startsWith('F.');
                const isBack = name.startsWith('B.');
                if (isFront) {
                    const backCounterpart = 'B.' + name.slice(2);
                    if (prevMode === 'bottom' && curVis[backCounterpart] !== undefined) {
                        next[name] = Boolean(curVis[backCounterpart] || curVis[name]);
                    } else if (curVis[name] !== undefined && prevMode === 'top') {
                        next[name] = Boolean(curVis[name]);
                    } else if (allKnownNames.has(backCounterpart)) {
                        const backPl = projectLayers.find((l) => l.canonical_name === backCounterpart);
                        next[name] = Boolean(backPl?.visible_default ?? pl?.visible_default ?? curVis[name]);
                    } else {
                        next[name] = pl ? Boolean(pl.visible_default) : Boolean(curVis[name]);
                    }
                    if (name === 'F.Cu' || name === 'F.SilkS' || name === 'F.Silkscreen') {
                        next[name] = true;
                    }
                } else if (isBack) {
                    next[name] = pl ? Boolean(pl.visible_default) : false;
                } else {
                    next[name] = name === 'Edge.Cuts' ? true : pl ? Boolean(pl.visible_default) : Boolean(curVis[name]);
                }
            }
        } else {
            for (const name of allKnownNames) {
                const pl = projectLayers.find((l) => l.canonical_name === name);
                next[name] = pl ? Boolean(pl.visible_default) : Boolean(curVis[name]);
            }
        }
        set({
            pcb2dSideMode: mode,
            pcb2dFlipped: mode === 'bottom',
            ...(allKnownNames.size > 0 ? { layerVisibility: next } : {}),
        });
        const rendered = get().pcb2dResult?.named_layers || {};
        if (projectLayers.some((l) => next[l.canonical_name] && !rendered[l.canonical_name]) && get().project?.pcb_path) {
            void get().renderPcb2d();
        }
    },

    setPcb2dLayerMode: (mode, shiftIndex) =>
        set(() => ({
            pcb2dLayerMode: mode,
            ...(typeof shiftIndex === 'number' ? { pcb2dShiftIndex: Math.max(0, shiftIndex) } : {}),
        })),
    setPcb2dShiftIndex: (index) => set({ pcb2dShiftIndex: Math.max(0, index) }),
    stepPcb2dShiftLayer: (delta, layerCount) =>
        set((s) => {
            if (layerCount <= 0) return { pcb2dShiftIndex: 0 };
            const next = ((s.pcb2dShiftIndex + delta) % layerCount + layerCount) % layerCount;
            return { pcb2dLayerMode: 'shift', pcb2dShiftIndex: next };
        }),
    setPcb2dFlipped: (flipped) => set({ pcb2dFlipped: flipped }),
    setPcb2dRotationDeg: (deg) => set({ pcb2dRotationDeg: deg }),
    rotatePcb2d90: () =>
        set((s) => ({
            pcb2dRotationDeg: (((s.pcb2dRotationDeg + 90) % 360) as Pcb2dRotationDeg),
        })),
    setPcb2dStack3d: (stack3d) => {
        set({ pcb2dStack3d: stack3d });
        const st = get();
        if (stack3d && st.pcb2dBareBoardView && !st.pcb3dGlbPath && st.project?.pcb_path) {
            void st.renderPcb3d(false);
        }
    },
    setPcb2dBareBoardView: (bareView) => {
        const st = get();
        if (bareView) {
            set({
                pcb2dBareBoardView: true,
                ...(st.pcb2dLayerMode !== 'all' ? { pcb2dLayerMode: 'all' } : {}),
            });
            if (st.pcb2dSideMode === 'all') {
                get().setPcb2dSideMode(st.pcb2dFlipped ? 'bottom' : 'top');
            }
            if (st.pcb2dStack3d && !st.pcb3dGlbPath && st.project?.pcb_path) {
                void st.renderPcb3d(false);
            }
        } else {
            set({ pcb2dBareBoardView: false });
        }
    },
    setPcb3dXray: (xray) => set({ pcb3dXray: xray }),
    setPcb3dShowParts: (showParts) => set({ pcb3dShowParts: showParts }),
    setPcb3dShowCopper: (showCopper) => set({ pcb3dShowCopper: showCopper }),
    setPcb3dDimOthers: (dimOthers) => set({ pcb3dDimOthers: dimOthers }),
    setPcbPlacementSideMode: (mode) => {
        writeStorageString(PLACEMENT_SIDE_STORAGE_KEY, mode);
        set({ pcbPlacementSideMode: mode });
    },
    setPcbPlacementDensityMode: (mode) => {
        writeStorageString(PLACEMENT_DENSITY_STORAGE_KEY, mode);
        set({ pcbPlacementDensityMode: mode });
    },
    setPcbCopperLayersMode: (mode) => {
        writeStorageString(COPPER_LAYERS_STORAGE_KEY, mode);
        set({ pcbCopperLayersMode: mode });
    },
    dismissLayerCongestionWarning: () => {
        const cur = get().lastAutoLayoutTimings;
        if (cur?.layerWarning) {
            set({ lastAutoLayoutTimings: { ...cur, layerWarning: null } });
        }
    },
    updateViewportMeta: (patch) =>
        set((s) => ({
            viewportMeta: {
                ...s.viewportMeta,
                ...patch,
            },
        })),
    setValidationModal: (modal) => set({ validationModal: modal }),
    setPcbAuditOpen: (open) => set({ pcbAuditOpen: open }),
    setBackgroundSyncingPcb: (syncing) => set({ isBackgroundSyncingPcb: syncing }),

    toggleLayerVisibility: (layerName) => {
        const nextVal = !get().layerVisibility[layerName];
        set((s) => ({
            layerVisibility: {
                ...s.layerVisibility,
                [layerName]: nextVal,
            },
        }));
        if (nextVal && !get().pcb2dResult?.named_layers?.[layerName] && get().project?.pcb_path) {
            void get().renderPcb2d();
        }
    },

    setAllLayerVisibility: (visible) =>
        set((s) => {
            const next: Record<string, boolean> = {};
            const layers = s.project?.pcb_layers || [];
            if (layers.length > 0) {
                for (const l of layers) next[l.canonical_name] = visible;
            } else {
                for (const k of Object.keys(s.layerVisibility)) next[k] = visible;
            }
            return { layerVisibility: next };
        }),

    resetDefaultLayerVisibility: () => {
        const layers = get().project?.pcb_layers || [];
        const next: Record<string, boolean> = {};
        let needsRender = false;
        const rendered = get().pcb2dResult?.named_layers || {};
        for (const l of layers) {
            next[l.canonical_name] = Boolean(l.visible_default);
            if (l.visible_default && !rendered[l.canonical_name]) {
                needsRender = true;
            }
        }
        set({ layerVisibility: next });
        if (needsRender && get().project?.pcb_path) {
            void get().renderPcb2d();
        }
    },

    selectRef: (refDes) => {
        set({ selectedRef: refDes });
        if (!refDes) return;
        const state = get();
        const fps = state.project?.pcb_footprints || [];
        const upper = refDes.toUpperCase();
        const matchedFp = fps.find((fp) => fp.reference.toUpperCase() === upper);
        if (matchedFp) {
            const targetSide: Pcb2dSideMode =
                matchedFp.side === 'bottom' || matchedFp.layer?.startsWith('B.') ? 'bottom' : 'top';
            state.setPcb2dSideMode(targetSide);
        }
    },

    selectNet: (netName) => set(() => ({ selectedNet: netName })),

    clearProject: () => {
        useEcadChoreographyStore.getState().skipAll();
        const activeWs = readStorageString('projectPath').trim() || get().project?.project_root || undefined;
        clearSavedEcadSession(activeWs);
        set({
            project: null,
            netlist: null,
            activeTab: 'schematic',
            activeSheetIndex: 0,
            schematicSvgs: [],
            pcb2dResult: null,
            pcb2dSideMode: 'all',
            pcb2dFlipped: false,
            pcb2dRotationDeg: 0,
            pcb2dStack3d: false,
            pcb2dBareBoardView: false,
            pcb3dGlbPath: null,
            pcb3dRevision: '',
            pcb3dXray: false,
            pcb3dShowParts: true,
            pcbSimResult: null,
            pcbSimError: null,
            pcbSimLoading: false,
            pcbSimRailNet: null,
            pcbSimSignalFilter: 'all',
            pcbSimSignalNet: ALL_SIGNAL_NETS_KEY,
            pcbSimLoadOverrides: {},
            autoLayoutProgress: null,
            liveBuildSnapshot: null,
            lastAutoLayoutTimings: null,
            lastAutoLayoutDurationSec: null,
            moveRouteStartedAtMs: null,
            moveRouteLabel: null,
            lastMoveRouteTimings: null,
            isInspectorOpen: false,
            isLayerPanelOpen: false,
            splitView: false,
            displayUnit: 'mm',
            isDetectingProject: false,
            isRendering: false,
            lastError: null,
            selectedRef: null,
            selectedNet: null,
            ercReport: null,
            drcReport: null,
            netParityReport: null,
            pcbAuditOpen: false,
            isAuditingPcb: false,
            isBackgroundSyncingPcb: false,
            validationModal: null,
        });
    },
}));
