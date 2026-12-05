import { runWithAutoLayoutLiveListeners, type AutoLayoutLiveCallbacks } from '../../services/ecad/ecadAutoLayoutListeners';
import { beginAutoLayoutUiProfile, finishAndPersistAutoLayoutUiProfile, getActiveAutoLayoutUiProfiler } from '../../services/ecad/autoLayoutProfiler';
import { shouldSuppressInteractive3dPcbWatcherRefresh } from "./ecadPcb3dPlacementActions";
import { prefetchPcb3dGlb } from "../../components/ecad/pcb3dAssetCache";
import { mergeUnifiedPcbWithPath, mergeUnifiedSchematicWithPath } from '../../services/ecad/unifiedValidation';
import { StoreApi } from 'zustand';
import { isTauriRuntime, tauriInvoke } from '../../services/ipc/tauriClient';
import { saveEcadSession } from './ecadSessionPersistence';
import {
    DependencyReport,
    EcadActiveTab,
    EcadNetlistData,
    EcadProjectInfo,
    EcadRenderResult,
    EcadStoreState,
} from './ecadTypes';
import {
    cancelEcadBackgroundPrewarm,
    runEcadTabPrewarm,
    scheduleEcadBackgroundPrewarm,
} from './ecadTabPrewarm';
import { createEcadValidationActions } from './ecadValidationActions';
import { classifyRefreshScope, EcadRefreshQueue } from './ecadRefreshQueue';
import { formatAutoPcbSyncError, markPcbSchematicSynced, scheduleBackgroundPcbUpdateFromSchematic, seedBaselinePcbSyncCacheIfMissing, syncAndRoutePcbOnEntryIfNeeded } from '../../services/ecad/ecadAutoPcbSync';
import { useEcadChoreographyStore } from './ecadChoreographyStore';
import { fetchEcadGitHistory } from '../../services/ecad/ecadGitVcsService';

const refreshQueue = new EcadRefreshQueue();
let openProjectSeq = 0;
let schematicRenderSeq = 0;
let pcb2dRenderSeq = 0;
let pcb3dRenderSeq = 0;
let fgTokenSeq = 0;
const activeFgTokens = new Set<number>();
let inFlightOpen: { key: string; promise: Promise<EcadProjectInfo | null> } | null = null;

function pathStem(p: string | null | undefined): string {
    if (!p) return '';
    const base = String(p).replace(/\\/g, '/').split('/').pop() || '';
    return base.replace(/\.(kicad_pro|kicad_sch|kicad_pcb|glb|gltf)$/i, '').toLowerCase();
}

function isSameProjectIdentity(a: EcadProjectInfo | null | undefined, b: EcadProjectInfo | null | undefined): boolean {
    if (!a || !b) return false;
    return (
        a.project_root === b.project_root &&
        (a.pro_path || '') === (b.pro_path || '') &&
        (a.root_sch_path || '') === (b.root_sch_path || '') &&
        (a.pcb_path || '') === (b.pcb_path || '')
    );
}

function isolateOpenedFileProjectInfo(openedPath: string, info: EcadProjectInfo): EcadProjectInfo {
    const normOpened = openedPath.trim().replace(/\\/g, '/');
    const lower = normOpened.toLowerCase();
    const stem = pathStem(normOpened);
    if (!stem) return info;

    if (lower.endsWith('.kicad_sch')) {
        const proMatches = pathStem(info.pro_path) === stem;
        const pcbMatches = pathStem(info.pcb_path) === stem;
        const schMatches = pathStem(info.root_sch_path) === stem;
        const isolatedPcb = pcbMatches || proMatches ? info.pcb_path : null;
        return {
            ...info,
            name: proMatches ? info.name : stem,
            pro_path: proMatches ? info.pro_path : null,
            root_sch_path: schMatches ? info.root_sch_path : normOpened,
            sheets: schMatches && info.sheets?.length ? info.sheets : [normOpened],
            sch_symbols: schMatches ? info.sch_symbols : [],
            pcb_path: isolatedPcb,
            pcb_layers: isolatedPcb ? info.pcb_layers : [],
            pcb_footprints: isolatedPcb ? info.pcb_footprints : [],
            pcb_board_bounds: isolatedPcb ? info.pcb_board_bounds : null,
        };
    }

    if (lower.endsWith('.kicad_pcb')) {
        const proMatches = pathStem(info.pro_path) === stem;
        const schMatches = pathStem(info.root_sch_path) === stem;
        const pcbMatches = pathStem(info.pcb_path) === stem;
        return {
            ...info,
            name: proMatches ? info.name : stem,
            pro_path: proMatches ? info.pro_path : null,
            pcb_path: pcbMatches ? info.pcb_path : normOpened,
            root_sch_path: schMatches || proMatches ? info.root_sch_path : null,
            sheets: schMatches || proMatches ? info.sheets : [],
            sch_symbols: schMatches || proMatches ? info.sch_symbols : [],
        };
    }

    if (lower.endsWith('.kicad_pro')) {
        const pcbMatches = pathStem(info.pcb_path) === stem;
        const schMatches = pathStem(info.root_sch_path) === stem;
        // Keep matching companion if present, or if the folder only has one schematic/pcb alongside this .kicad_pro
        const rootSch = schMatches ? info.root_sch_path : info.root_sch_path;
        return {
            ...info,
            name: info.name || stem,
            root_sch_path: rootSch,
            pcb_path: pcbMatches || !info.pcb_path ? info.pcb_path : (pathStem(info.pro_path) === stem && !schMatches ? info.pcb_path : info.pcb_path),
        };
    }

    return info;
}

export function createEcadProjectActions(
    set: StoreApi<EcadStoreState>['setState'],
    get: StoreApi<EcadStoreState>['getState']
) {
    return {
        checkDependencies: async (): Promise<DependencyReport | null> => {
            if (!isTauriRuntime()) return null;
            set({ isCheckingDeps: true, installError: null });
            try {
                const report = await tauriInvoke<DependencyReport>('ecad_check_dependencies');
                set({ dependencyReport: report, isCheckingDeps: false });
                return report;
            } catch (e: any) {
                set({ isCheckingDeps: false, installError: e?.message || String(e) });
                return null;
            }
        },

        setCustomKicadPath: async (cliPath: string): Promise<DependencyReport | null> => {
            if (!isTauriRuntime()) return null;
            set({ isCheckingDeps: true, installError: null });
            try {
                const report = await tauriInvoke<DependencyReport>('ecad_set_kicad_path', { cliPath });
                set({ dependencyReport: report, isCheckingDeps: false });
                return report;
            } catch (e: any) {
                set({ isCheckingDeps: false, installError: e?.message || String(e) });
                return null;
            }
        },

        installKiCad: async (slimNo3dModels = false): Promise<DependencyReport | null> => {
            if (!isTauriRuntime()) return null;
            set({
                isInstallingDeps: true,
                installError: null,
                installProgress: {
                    stage: 'starting',
                    downloaded_bytes: 0,
                    total_bytes: null,
                    message: 'Starting KiCad setup...',
                },
            });
            try {
                const report = await tauriInvoke<DependencyReport>('ecad_install_kicad', { slimNo3dModels });
                await tauriInvoke('ecad_prepare_kicad_mcp_env').catch(() => {});
                set({ dependencyReport: report, isInstallingDeps: false, installProgress: null });
                return report;
            } catch (e: any) {
                set({ isInstallingDeps: false, installProgress: null, installError: e?.message || String(e) });
                throw e;
            }
        },

        prepareMcpEnv: async () => {
            if (!isTauriRuntime()) return;
            await tauriInvoke('ecad_prepare_kicad_mcp_env');
        },

        openGlbFile: async (path: string, options?: { silent?: boolean }): Promise<EcadProjectInfo | null> => {
            if (!path) return null;
            ++openProjectSeq;
            ++schematicRenderSeq;
            ++pcb2dRenderSeq;
            ++pcb3dRenderSeq;
            cancelEcadBackgroundPrewarm();
            const cleanPath = path.trim();
            const dir = cleanPath.replace(/[\\/][^\\/]+$/, '') || cleanPath;
            const info: EcadProjectInfo = {
                project_root: dir,
                name: cleanPath.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') || 'Model',
                pro_path: null,
                root_sch_path: null,
                pcb_path: null,
                sheets: [],
                pcb_layers: [],
                pcb_board_bounds: null,
                sch_symbols: [],
                pcb_footprints: [],
            };
            set({
                project: info,
                netlist: null,
                activeTab: 'pcb_3d',
                activeSheetIndex: 0,
                layerVisibility: {},
                pcb2dSideMode: 'all',
                pcb2dLayerMode: 'all',
                pcb2dShiftIndex: 0,
                pcb2dFlipped: false,
                pcb2dRotationDeg: 0,
                pcb2dStack3d: false,
                pcb3dXray: false,
                pcb3dShowParts: true,
                pcb3dShowCopper: true,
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
                schematicSvgs: [],
                pcb2dResult: null,
                pcb3dGlbPath: cleanPath,
                pcb3dRevision: `standalone:${Date.now()}`,
                isRendering: false,
                lastError: options?.silent ? get().lastError : null,
                lastRevision: Date.now(),
            });
            get().addRecentFile({
                path: cleanPath,
                name: cleanPath.split(/[/\\]/).pop() || 'Model',
                openedAt: Date.now(),
                kind: 'pcb',
            });
            return info;
        },

        openProject: async (
            path: string,
            options?: { preferredTab?: EcadActiveTab; preferredSheetIndex?: number; silent?: boolean }
        ): Promise<EcadProjectInfo | null> => {
            if (!path) return null;
            const normPath = path.trim().replace(/\\/g, '/');
            const lower = normPath.toLowerCase();
            if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
                return await get().openGlbFile(path, { silent: options?.silent });
            }
            if (!isTauriRuntime()) return null;
            const openKey = `${lower}::${options?.preferredTab || ''}::${options?.preferredSheetIndex ?? ''}`;
            if (inFlightOpen && inFlightOpen.key === openKey) {
                return await inFlightOpen.promise;
            }
            const seq = ++openProjectSeq;
            const fgTok = ++fgTokenSeq;
            activeFgTokens.add(fgTok);
            cancelEcadBackgroundPrewarm();
            set({ isRendering: true, lastError: options?.silent ? get().lastError : null });
            const runOpen = (async (): Promise<EcadProjectInfo | null> => {
                try {
                if (!(await tauriInvoke<boolean>('file_exists', { path }))) {
                    get().removeRecentFile(path);
                    throw new Error('File or folder no longer exists: ' + path);
                }
                if (seq !== openProjectSeq) return null;
                schematicRenderSeq++;
                pcb2dRenderSeq++;
                pcb3dRenderSeq++;
                const rawInfo = await tauriInvoke<EcadProjectInfo>('ecad_open_project', { path });
                let info = isolateOpenedFileProjectInfo(path, rawInfo);
                if (info?.root_sch_path) {
                    try {
                        const schDir = info.root_sch_path.replace(/\\/g, '/').replace(/\/[^/]+$/, '');
                        const jsonPath = `${schDir}/kicad.json`;
                        const rawJson = await tauriInvoke<string>('read_file', { path: jsonPath }).catch(() => '');
                        if (rawJson) {
                            const parsed = JSON.parse(rawJson);
                            const schBase = (info.root_sch_path.replace(/\\/g, '/').split('/').pop() || '').toLowerCase();
                            const schStem = schBase.replace(/\.kicad_sch$/, '');
                            const jsonSchFile = String(parsed?.sch_file || `${parsed?.project || ''}.kicad_sch`).toLowerCase();
                            const jsonProj = String(parsed?.project || '').toLowerCase();
                            if (schBase && jsonSchFile !== schBase && jsonProj !== schStem) {
                                await tauriInvoke('delete_file', { path: jsonPath }).catch(() => {});
                                await tauriInvoke('ecad_ensure_kicad_json', {
                                    path: info.root_sch_path,
                                    projectName: info.name || schStem,
                                }).catch(() => {});
                            } else if (
                                (info.sch_symbols?.length ?? 0) === 0 &&
                                ((Array.isArray(parsed?.blocks) && parsed.blocks.length > 0) ||
                                    (Array.isArray(parsed?.sheets) && parsed.sheets.length > 0))
                            ) {
                                const syncRes = await tauriInvoke<any>('ecad_lint_and_sync_kicad_json', {
                                    path: jsonPath,
                                    compile: true,
                                }).catch(() => null);
                                if (syncRes?.status === 'COMPILED') {
                                    const refreshed = await tauriInvoke<EcadProjectInfo>('ecad_open_project', {
                                        path: info.root_sch_path,
                                        refreshOnly: true,
                                    }).catch(() => null);
                                    if (refreshed) {
                                        info = isolateOpenedFileProjectInfo(path, refreshed);
                                    }
                                }
                            }
                        }
                    } catch {}
                }
                if (seq !== openProjectSeq) return null;
                const canonicalSavedPath = info.pro_path || info.root_sch_path || info.pcb_path || null;
                if (!canonicalSavedPath) {
                    set({
                        isRendering: false,
                        ...(options?.silent
                            ? {}
                            : { lastError: `No KiCad files (.kicad_pro, .kicad_sch, .kicad_pcb) found in ${path}` }),
                    });
                    return null;
                }
                const initialLayers: Record<string, boolean> = {};
                for (const l of info.pcb_layers || []) {
                    initialLayers[l.canonical_name] = l.visible_default;
                }

                const explicitExt = lower.endsWith('.kicad_pcb') ? 'pcb_3d' : (lower.endsWith('.kicad_sch') ? 'schematic' : undefined);
                let targetTab: EcadActiveTab = options?.preferredTab || explicitExt || get().activeTab || 'schematic';
                if (targetTab === 'schematic' && !info.root_sch_path && info.pcb_path) {
                    targetTab = 'pcb_3d';
                } else if ((targetTab === 'pcb_2d' || targetTab === 'pcb_3d') && !info.pcb_path && info.root_sch_path && !options?.preferredTab) {
                    targetTab = 'schematic';
                }

                const totalSheets = info.sheets?.length || 1;
                const targetSheet =
                    typeof options?.preferredSheetIndex === 'number' &&
                    options.preferredSheetIndex >= 0 &&
                    options.preferredSheetIndex < totalSheets
                        ? options.preferredSheetIndex
                        : 0;

                set({
                    project: info,
                    netlist: null,
                    activeTab: targetTab,
                    activeSheetIndex: targetSheet,
                    layerVisibility: initialLayers,
                    pcb2dSideMode: 'all',
                    pcb2dLayerMode: 'all',
                    pcb2dShiftIndex: 0,
                    pcb2dFlipped: false,
                    pcb2dRotationDeg: 0,
                    pcb2dStack3d: false,
                    pcb3dXray: false,
                    pcb3dShowParts: true,
                    pcb3dShowCopper: true,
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
                    schematicSvgs: [],
                    pcb2dResult: null,
                    pcb3dGlbPath: null,
                    pcb3dRevision: '',
                    autoLayoutProgress: null,
                    liveBuildSnapshot: null,
                    lastAutoLayoutTimings: null,
                    lastAutoLayoutDurationSec: null,
                    lastError: null,
                    lastRevision: Date.now(),
                });

                const choreoStore = useEcadChoreographyStore.getState();
                let hadOpenChoreo = false;
                if (choreoStore.hasPendingIntent()) {
                    let openPcbText: string | null = null;
                    let openSchText: string | null = null;
                    const choreoReads: Promise<void>[] = [];
                    if (info.pcb_path) {
                        choreoReads.push(
                            tauriInvoke<string>('read_file', { path: info.pcb_path })
                                .then((t) => { openPcbText = t; })
                                .catch(() => {})
                        );
                    }
                    if (info.root_sch_path) {
                        choreoReads.push(
                            tauriInvoke<string>('read_file', { path: info.root_sch_path })
                                .then((t) => { openSchText = t; })
                                .catch(() => {})
                        );
                    }
                    if (choreoReads.length > 0) await Promise.all(choreoReads);
                    choreoStore.commitRefreshChoreography({
                        project: info,
                        pcbText: openPcbText,
                        schText: openSchText,
                    });
                    hadOpenChoreo = true;
                }

                if (targetTab === 'pcb_2d' || targetTab === 'pcb_3d') {
                    const tasks: Promise<void>[] = [];
                    if (info.root_sch_path) {
                        tasks.push(
                            tauriInvoke<EcadNetlistData>('ecad_get_components_and_nets', {
                                projectRoot: info.project_root,
                                rootSchPath: info.root_sch_path,
                            })
                                .then((nl) => {
                                    if (nl && seq === openProjectSeq && get().project?.project_root === info.project_root) {
                                        set({ netlist: nl });
                                        if (info.pcb_path && (info.pcb_footprints?.length ?? 0) > 0) {
                                            seedBaselinePcbSyncCacheIfMissing(info.pcb_path, nl, true);
                                        }
                                    }
                                })
                                .catch(() => {})
                        );
                    }
                    if (info.pcb_path) {
                        if (targetTab === 'pcb_2d') tasks.push(get().renderPcb2d());
                        else if (targetTab === 'pcb_3d') tasks.push(get().renderPcb3d());
                    }
                    await Promise.all(tasks);
                } else {
                    const tasks: Promise<void>[] = [];
                    if (info.root_sch_path) {
                        tasks.push(
                            tauriInvoke<EcadNetlistData>('ecad_get_components_and_nets', {
                                projectRoot: info.project_root,
                                rootSchPath: info.root_sch_path,
                            })
                                .then((netlist) => {
                                    set({ netlist });
                                    if (netlist && info.pcb_path && (info.pcb_footprints?.length ?? 0) > 0) {
                                        seedBaselinePcbSyncCacheIfMissing(info.pcb_path, netlist, true);
                                    }
                                })
                                .catch(() => {})
                        );
                    }

                    if (info.root_sch_path) {
                        tasks.push(get().renderSchematic());
                    }

                    await Promise.all(tasks);
                }
                if (hadOpenChoreo) {
                    useEcadChoreographyStore.getState().reanchorStartTimes('pcb');
                }

                saveEcadSession({
                    path: canonicalSavedPath,
                    projectRoot: info.project_root,
                    activeTab: targetTab,
                    activeSheetIndex: targetSheet,
                });
                get().addRecentFile({
                    path: canonicalSavedPath,
                    name: info.name || canonicalSavedPath.split(/[/\\]/).pop() || 'Untitled',
                    openedAt: Date.now(),
                    kind: canonicalSavedPath.endsWith('.kicad_sch')
                        ? 'schematic'
                        : canonicalSavedPath.endsWith('.kicad_pcb')
                        ? 'pcb'
                        : 'project',
                });
                set({ isRendering: false });
                if (
                    (targetTab === 'pcb_2d' || targetTab === 'pcb_3d') &&
                    info.root_sch_path &&
                    (!info.pcb_path || (info.pcb_footprints?.length ?? 0) === 0) &&
                    seq === openProjectSeq
                ) {
                    const liveCallbacks: AutoLayoutLiveCallbacks = {
                        setProgress: (autoLayoutProgress) => set({ autoLayoutProgress }),
                        updateSnapshot: (updater) => set({ liveBuildSnapshot: updater(get().liveBuildSnapshot) }),
                        setTimings: (lastAutoLayoutTimings, lastAutoLayoutDurationSec) =>
                            set({ lastAutoLayoutTimings, lastAutoLayoutDurationSec }),
                    };
                    void syncAndRoutePcbOnEntryIfNeeded({
                        project: get().project,
                        netlist: get().netlist,
                        setNetlist: (nl) => set({ netlist: nl }),
                        setRendering: (rendering) => set({ isRendering: rendering }),
                        setBackgroundSyncing: (syncing) => set({ isBackgroundSyncingPcb: syncing }),
                        liveCallbacks,
                        clearDirtyPlacement: () => set({ pcbPlacementDirty: false }),
                        onAfterSyncAndRoute: () => void get().runUnifiedAudit({ silent: true }),
                        setError: (error) => set({ lastError: error }),
                        refreshProject: (f, files) => get().refreshActiveProject(f, files),
                        isStillActiveProject: (root) => get().project?.project_root === root,
                    });
                }
                if (info.root_sch_path) {
                    void mergeUnifiedSchematicWithPath(info.root_sch_path, null).then((u) => {
                        if (u && !get().ercReport) set({ ercReport: u.report });
                    });
                }
                if (info.pcb_path) {
                    void mergeUnifiedPcbWithPath(info.pcb_path, null).then((u) => {
                        if (u && !get().drcReport) set({ drcReport: u.report });
                    });
                }
                scheduleEcadBackgroundPrewarm({
                    projectRoot: info.project_root,
                    activeTab: targetTab,
                    isStillValid: () => openProjectSeq === seq && get().project?.project_root === info.project_root,
                    getState: get,
                });
                return info;
                } catch (e: any) {
                    if (!options?.silent) {
                        set({ lastError: e?.message || String(e) });
                    }
                    return null;
                } finally {
                    activeFgTokens.delete(fgTok);
                    if (activeFgTokens.size === 0) {
                        set({ isRendering: false });
                    }
                    if (inFlightOpen?.promise === runOpen) {
                        inFlightOpen = null;
                    }
                }
            })();
            inFlightOpen = { key: openKey, promise: runOpen };
            return await runOpen;
        },

        createProject: async (options): Promise<EcadProjectInfo | null> => {
            set({ isRendering: true, lastError: null });
            try {
                const { createBlankKicadProject } = await import('../../services/ecad/ecadProjectManager');
                const res = await createBlankKicadProject({ ...options, openInEditor: options?.openInEditor !== false });
                if (!res.ok) {
                    set({ isRendering: false, lastError: res.error || 'Failed to create KiCad project' });
                    return null;
                }
                set({ isRendering: false, lastError: null });
                return res.project_info || get().project || null;
            } catch (e: any) {
                set({ isRendering: false, lastError: e?.message || String(e) });
                return null;
            }
        },

        loadSampleProject: async (sampleName = 'StickHub', options?: { preferredTab?: EcadActiveTab }): Promise<EcadProjectInfo | null> => {
            set({ isRendering: true, lastError: null });
            try {
                let samplePath: string | null = null;
                if (isTauriRuntime()) {
                    samplePath = await tauriInvoke<string>('ecad_load_sample_project', { sampleName });
                }
                if (!samplePath) {
                    samplePath = 'examples/StickHub/StickHub.kicad_pro';
                }
                return await get().openProject(samplePath, { preferredTab: options?.preferredTab ?? 'pcb_3d' });
            } catch (e: any) {
                try {
                    return await get().openProject('examples/StickHub/StickHub.kicad_pro', { preferredTab: options?.preferredTab ?? 'pcb_3d' });
                } catch {
                    set({ isRendering: false, lastError: e?.message || String(e) });
                    return null;
                }
            }
        },

        refreshActiveProject: async (force = false, changedFiles?: string[], options?: { skipChoreography?: boolean }) => {
            const proj = get().project;
            if (!proj || !isTauriRuntime()) return;
            if (!force && get().autoLayoutProgress) return;
            if (shouldSuppressInteractive3dPcbWatcherRefresh(force)) return;
            const candidates = [proj.pro_path, proj.root_sch_path, proj.pcb_path]
                .filter((path): path is string => Boolean(path));
            if (!candidates.length) return;
            const active = refreshQueue.isInFlight();
            if (active) {
                const endQSpan = getActiveAutoLayoutUiProfiler()?.startSpan(8, 'stage8_refresh_queue_wait');
                refreshQueue.markPending(changedFiles);
                return active.finally(() => { endQSpan?.('coalesced_in_flight'); });
            }
            const scope = classifyRefreshScope(changedFiles);
            const run = (async () => {
                let currentTab = get().activeTab;
                const hasLoadedSch = get().schematicSvgs.length > 0;
                const hasLoaded2d = Boolean(get().pcb2dResult);
                const hasLoaded3d = Boolean(get().pcb3dGlbPath);
                const hasActiveContent =
                    (currentTab === 'schematic' && hasLoadedSch) ||
                    (currentTab === 'pcb_2d' && hasLoaded2d) ||
                    (currentTab === 'pcb_3d' && hasLoaded3d);
                const silentRefresh = !force && hasActiveContent;
                let fgTok: number | null = null;
                if (!silentRefresh) {
                    fgTok = ++fgTokenSeq;
                    activeFgTokens.add(fgTok);
                    set({ isRendering: true, lastError: null });
                } else {
                    set({ lastError: null });
                }
                try {
                    const present = await Promise.all(candidates.map((path) => tauriInvoke<boolean>('file_exists', { path })));
                    if (get().project !== proj) return;
                    const targetPath = candidates.find((_, index) => present[index]);
                    if (!targetPath) {
                        get().clearProject();
                        set({ isRendering: false });
                        return;
                    }
                    let latestProj = proj;
                    if (targetPath) {
                        if (proj.root_sch_path && (force || (proj.sch_symbols?.length ?? 0) === 0)) {
                            try {
                                const schDir = proj.root_sch_path.replace(/\\/g, '/').replace(/\/[^/]+$/, '');
                                const jsonPath = `${schDir}/kicad.json`;
                                const rawJson = await tauriInvoke<string>('read_file', { path: jsonPath }).catch(() => '');
                                if (rawJson) {
                                    const parsed = JSON.parse(rawJson);
                                    if (
                                        (proj.sch_symbols?.length ?? 0) === 0 &&
                                        ((Array.isArray(parsed?.blocks) && parsed.blocks.length > 0) ||
                                            (Array.isArray(parsed?.sheets) && parsed.sheets.length > 0))
                                    ) {
                                        await tauriInvoke('ecad_lint_and_sync_kicad_json', {
                                            path: jsonPath,
                                            compile: true,
                                        }).catch(() => null);
                                    }
                                }
                            } catch {}
                        }
                        const endOpenSpan = getActiveAutoLayoutUiProfiler()?.startSpan(8, 'stage8_ecad_open_project');
                        const rawUpdatedProj = await tauriInvoke<EcadProjectInfo>('ecad_open_project', {
                            path: targetPath,
                            refreshOnly: true,
                        }).catch(() => null);
                        endOpenSpan?.(rawUpdatedProj ? `fps=${rawUpdatedProj.pcb_footprints?.length ?? 0}` : 'null');
                        if (!isSameProjectIdentity(get().project, proj)) return;
                        const updatedProj = rawUpdatedProj ? isolateOpenedFileProjectInfo(targetPath, rawUpdatedProj) : null;
                        if (updatedProj) {
                            latestProj = updatedProj;
                            const nextVis = { ...get().layerVisibility };
                            for (const l of updatedProj.pcb_layers || []) {
                                if (nextVis[l.canonical_name] === undefined) nextVis[l.canonical_name] = l.visible_default;
                            }
                            if (currentTab === 'schematic' && !updatedProj.root_sch_path && updatedProj.pcb_path) {
                                currentTab = 'pcb_3d';
                                scope.pcb = true;
                            } else if (currentTab !== 'schematic' && !updatedProj.pcb_path && updatedProj.root_sch_path) {
                                currentTab = 'schematic';
                                scope.sch = true;
                            }
                            set({
                                project: updatedProj,
                                activeTab: currentTab,
                                layerVisibility: nextVis,
                                ...(!updatedProj.root_sch_path && { schematicSvgs: [], netlist: null, ercReport: null }),
                                ...(!updatedProj.pcb_path && { pcb2dResult: null, pcb3dGlbPath: null }),
                            });
                        }
                    }

                    // Stage choreography timelines from exact before/after diffs before 3D GLB batcher loads
                    // (Skipped after full Auto Layout since placement/routing already streamed live.)
                    if (!options?.skipChoreography) {
                        let pcbTextForChoreo: string | null = null;
                        let schTextForChoreo: string | null = null;
                        const readsChoreo: Promise<void>[] = [];
                        if (scope.pcb && latestProj.pcb_path) {
                            readsChoreo.push(
                                tauriInvoke<string>('read_file', { path: latestProj.pcb_path })
                                    .then((t) => { pcbTextForChoreo = t; })
                                    .catch(() => {})
                            );
                        }
                        if (scope.sch && latestProj.root_sch_path) {
                            readsChoreo.push(
                                tauriInvoke<string>('read_file', { path: latestProj.root_sch_path })
                                    .then((t) => { schTextForChoreo = t; })
                                    .catch(() => {})
                            );
                        }
                        if (readsChoreo.length > 0) await Promise.all(readsChoreo);
                        useEcadChoreographyStore.getState().commitRefreshChoreography({
                            project: latestProj,
                            pcbText: pcbTextForChoreo,
                            schText: schTextForChoreo,
                        });
                    }

                    const activeRenderOpts = silentRefresh ? { background: true } : undefined;
                    if (currentTab === 'schematic' && scope.sch && latestProj.root_sch_path) {
                        await get().renderSchematic(force, activeRenderOpts);
                        const netlist = await tauriInvoke<EcadNetlistData>('ecad_get_components_and_nets', {
                            projectRoot: latestProj.project_root,
                            rootSchPath: latestProj.root_sch_path,
                        }).catch(() => null);
                        if (netlist) set({ netlist });
                    } else if (currentTab === 'pcb_2d' && scope.pcb && latestProj.pcb_path) {
                        const end2d = getActiveAutoLayoutUiProfiler()?.startSpan(8, 'stage8_render_pcb_2d');
                        await get().renderPcb2d(force, activeRenderOpts);
                        end2d?.();
                    } else if (currentTab === 'pcb_3d' && scope.pcb && latestProj.pcb_path) {
                        const end3d = getActiveAutoLayoutUiProfiler()?.startSpan(8, 'stage8_render_pcb_3d');
                        await get().renderPcb3d(force, activeRenderOpts);
                        end3d?.();
                    }

                    // Inactive-tab refreshes run asynchronously in background so the active canvas
                    // updates immediately without blocking on off-screen SVG/3D exports.
                    if (scope.sch && currentTab !== 'schematic' && latestProj.root_sch_path) {
                        if (get().schematicSvgs.length > 0) {
                            void get().renderSchematic(false, { background: true });
                        }
                        if (!scope.pcb) {
                            const updatedNl = await tauriInvoke<EcadNetlistData>('ecad_get_components_and_nets', {
                                projectRoot: latestProj.project_root,
                                rootSchPath: latestProj.root_sch_path,
                            }).catch(() => null);
                            if (updatedNl) set({ netlist: updatedNl });
                        }
                    }
                    // When schematic changes on a project that already has a PCB, keep PCB placement
                    // and routing synced automatically in the background without blocking UI.
                    if (
                        scope.sch &&
                        !scope.pcb &&
                        (currentTab !== 'schematic' || get().splitView) &&
                        latestProj.root_sch_path &&
                        latestProj.pcb_path &&
                        (latestProj.pcb_footprints?.length ?? 0) > 0
                    ) {
                        scheduleBackgroundPcbUpdateFromSchematic(
                            {
                                project: latestProj,
                                netlist: get().netlist,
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
                            },
                            500
                        );
                    }
                    if (scope.pcb && currentTab !== 'pcb_2d' && latestProj.pcb_path && hasLoaded2d) {
                        void get().renderPcb2d(false, { background: true });
                    }
                    if (scope.pcb && currentTab !== 'pcb_3d' && latestProj.pcb_path && hasLoaded3d) {
                        void get().renderPcb3d(false, { background: true });
                    }
                    useEcadChoreographyStore.getState().reanchorStartTimes('pcb');
                    void fetchEcadGitHistory(latestProj.project_root, 'schematic', false);
                    void fetchEcadGitHistory(latestProj.project_root, 'pcb', false);
                    set({ isRendering: false, lastRevision: Date.now() });
                } catch (e: any) {
                    set({ lastError: e?.message || String(e) });
                } finally {
                    if (fgTok !== null) {
                        activeFgTokens.delete(fgTok);
                        if (activeFgTokens.size === 0) set({ isRendering: false });
                    }
                    refreshQueue.setInFlight(null);
                    const next = refreshQueue.consumePending();
                    if (next.retry) void get().refreshActiveProject(false, next.files);
                }
            })();
            refreshQueue.setInFlight(run);
            return run;
        },

        scheduleRefresh: (delayMs = 220, changedFiles?: string[]) => {
            if (!get().project || !isTauriRuntime()) return;
            if (get().autoLayoutProgress) return;
            if (shouldSuppressInteractive3dPcbWatcherRefresh(false)) return;
            refreshQueue.schedule(delayMs, changedFiles, (queued) => {
                void get().refreshActiveProject(false, queued);
            });
        },

        flushRefresh: async () => {
            const queued = refreshQueue.cancelTimer();
            await get().refreshActiveProject(false, queued);
        },

        renderSchematic: async (force = false, options?: { background?: boolean }) => {
            const proj = get().project;
            if (!proj?.root_sch_path || !isTauriRuntime()) return;
            const renderSeq = ++schematicRenderSeq;
            const openSeq = openProjectSeq;
            const bg = Boolean(options?.background);
            let fgTok: number | null = null;
            if (!bg) {
                fgTok = ++fgTokenSeq;
                activeFgTokens.add(fgTok);
                set({ isRendering: true, lastError: null });
            }
            try {
                const res = await tauriInvoke<EcadRenderResult>('ecad_render_schematic', {
                    projectRoot: proj.project_root,
                    rootSchPath: proj.root_sch_path,
                    sheets: proj.sheets || [],
                    theme: null,
                    excludeDrawingSheet: false,
                    force,
                });
                if (openSeq !== openProjectSeq || !isSameProjectIdentity(get().project, proj)) return;
                if (renderSeq !== schematicRenderSeq) return;
                set({
                    schematicSvgs: res.artifact_paths || [],
                    ...(force ? { lastRevision: Date.now() } : {}),
                });
            } catch (e: any) {
                if (!bg) set({ lastError: e?.message || String(e) });
            } finally {
                if (fgTok !== null) {
                    activeFgTokens.delete(fgTok);
                    if (activeFgTokens.size === 0) set({ isRendering: false });
                }
            }
        },

        renderPcb2d: async (force = false, options?: { background?: boolean }) => {
            const proj = get().project;
            if (!proj?.pcb_path || !isTauriRuntime()) return;
            const renderSeq = ++pcb2dRenderSeq;
            const openSeq = openProjectSeq;
            const bg = Boolean(options?.background);
            let fgTok: number | null = null;
            if (!bg) {
                fgTok = ++fgTokenSeq;
                activeFgTokens.add(fgTok);
                set({ isRendering: true, lastError: null });
            }
            try {
                const allBoardLayers = (proj.pcb_layers || []).map((l) => l.canonical_name);
                const res = await tauriInvoke<EcadRenderResult>('ecad_render_pcb_2d', {
                    projectRoot: proj.project_root,
                    pcbPath: proj.pcb_path,
                    layers: allBoardLayers,
                    mirror: false,
                    theme: null,
                    force,
                });
                if (openSeq !== openProjectSeq || !isSameProjectIdentity(get().project, proj)) return;
                if (renderSeq !== pcb2dRenderSeq) return;
                set({
                    pcb2dResult: res,
                    ...(force ? { lastRevision: Date.now() } : {}),
                });
            } catch (e: any) {
                if (!bg) set({ lastError: e?.message || String(e) });
            } finally {
                if (fgTok !== null) {
                    activeFgTokens.delete(fgTok);
                    if (activeFgTokens.size === 0) set({ isRendering: false });
                }
            }
        },

        renderPcb3d: async (force = false, options?: { background?: boolean }) => {
            const proj = get().project;
            if (!proj?.pcb_path || !isTauriRuntime()) return;
            const renderSeq = ++pcb3dRenderSeq;
            const openSeq = openProjectSeq;
            const bg = Boolean(options?.background);
            let fgTok: number | null = null;
            if (!bg) {
                fgTok = ++fgTokenSeq;
                activeFgTokens.add(fgTok);
                set({ isRendering: true, lastError: null });
            }
            try {
                const res = await tauriInvoke<EcadRenderResult>('ecad_render_pcb_3d', {
                    projectRoot: proj.project_root,
                    pcbPath: proj.pcb_path,
                    force,
                });
                if (openSeq !== openProjectSeq || !isSameProjectIdentity(get().project, proj)) return;
                // Always drop superseded 3D GLB renders (including background renders) so stale v55/intermediate GLBs never overwrite newer state.
                if (renderSeq !== pcb3dRenderSeq) return;
                const nextGlbPath = res.artifact_paths?.[0] || null;
                const nextRev = force ? `${res.revision_hash}:${Date.now()}` : res.revision_hash || String(Date.now());
                if (nextGlbPath) prefetchPcb3dGlb(nextGlbPath, nextRev);
                set({
                    pcb3dGlbPath: nextGlbPath,
                    pcb3dRevision: nextRev,
                    ...(force ? { lastRevision: Date.now() } : {}),
                });
            } catch (e: any) {
                if (!bg) set({ lastError: e?.message || String(e) });
            } finally {
                if (fgTok !== null) {
                    activeFgTokens.delete(fgTok);
                    if (activeFgTokens.size === 0) set({ isRendering: false });
                }
            }
        },

        prewarmTab: (tab: EcadActiveTab) => runEcadTabPrewarm(get, tab),

        createPcbFromSchematic: async (options?: { syncOnly?: boolean }): Promise<boolean> => {
            const proj = get().project;
            if (!proj?.root_sch_path || !isTauriRuntime()) return false;
            const trackStages = !options?.syncOnly;
            const callbacks: AutoLayoutLiveCallbacks = {
                setProgress: (autoLayoutProgress) => set({ autoLayoutProgress }),
                updateSnapshot: (updater) => set({ liveBuildSnapshot: updater(get().liveBuildSnapshot) }),
                setTimings: (lastAutoLayoutTimings, lastAutoLayoutDurationSec) =>
                    set({ lastAutoLayoutTimings, lastAutoLayoutDurationSec }),
            };
            refreshQueue.cancelTimer();
            refreshQueue.consumePending();
            set({ isRendering: true, lastError: null });
            try {
                const { result: createdPcbPath, startedAtMs, finalizeTimings } = await runWithAutoLayoutLiveListeners(
                    {
                        trackStages,
                        initialLabel: 'Syncing Schematic & Footprints',
                        callbacks,
                    },
                    () =>
                        tauriInvoke<string>('ecad_create_pcb_from_schematic', {
                            projectRoot: proj.project_root,
                            rootSchPath: proj.root_sch_path,
                            pcbPath: proj.pcb_path || null,
                            syncOnly: Boolean(options?.syncOnly),
                            sideMode: get().pcbPlacementSideMode,
                            densityMode: get().pcbPlacementDensityMode,
                            copperLayersMode: get().pcbCopperLayersMode,
                        })
                );
                if (createdPcbPath && get().project && !get().project?.pcb_path) {
                    set({ project: { ...get().project!, pcb_path: createdPcbPath } });
                }
                if (trackStages) {
                    const now = Date.now();
                    callbacks.setProgress({
                        stage: 8,
                        totalStages: 8,
                        label: 'Rendering 3D & 2D Views',
                        startedAtMs,
                        stageStartedAtMs: now,
                        backendElapsedMs: now - startedAtMs,
                    });
                }
                const tStage8 = Date.now();
                await get().refreshActiveProject(true, undefined, { skipChoreography: true });
                const stage8ElapsedMs = Math.max(1, Date.now() - tStage8);
                markPcbSchematicSynced(get().project?.pcb_path, get().netlist);
                // Keep liveBuildSnapshot mounted until Pcb3DViewer finishes loading the fresh Stage 8 GLB
                // (Pcb3DViewer clears it on mount; fallback clear runs below after finalizeTimings).
                set({ pcbPlacementDirty: false, isRendering: false });
                let auditMs = 0;
                if (trackStages) {
                    const tAudit = Date.now();
                    callbacks.setProgress({
                        stage: 8,
                        totalStages: 8,
                        label: 'Verifying DRC & Connectivity',
                        startedAtMs,
                        stageStartedAtMs: tAudit,
                        backendElapsedMs: tAudit - startedAtMs,
                    });
                    await get().runUnifiedAudit({ silent: true });
                    auditMs = Math.max(1, Date.now() - tAudit);
                }
                const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`);
                finalizeTimings(
                    auditMs > 0
                        ? `3d_glb ${fmtMs(stage8ElapsedMs)} · verify ${fmtMs(auditMs)}`
                        : `3d_glb ${fmtMs(stage8ElapsedMs)}`
                );
                if (get().liveBuildSnapshot) set({ liveBuildSnapshot: null });
                return Boolean(get().project?.pcb_path);
            } catch (e: any) {
                set({
                    isRendering: false,
                    autoLayoutProgress: null,
                    liveBuildSnapshot: null,
                    lastError: formatAutoPcbSyncError(e?.message || String(e)),
                });
                return false;
            }
        },

        autoLayoutAndRoutePcb: async (options?: { resyncSchematic?: boolean; incremental?: boolean }): Promise<boolean> => {
            const proj = get().project;
            if (!proj?.root_sch_path || !isTauriRuntime()) return false;
            const callbacks: AutoLayoutLiveCallbacks = {
                setProgress: (autoLayoutProgress) => set({ autoLayoutProgress }),
                updateSnapshot: (updater) => set({ liveBuildSnapshot: updater(get().liveBuildSnapshot) }),
                setTimings: (lastAutoLayoutTimings, lastAutoLayoutDurationSec) =>
                    set({ lastAutoLayoutTimings, lastAutoLayoutDurationSec }),
            };
            refreshQueue.cancelTimer();
            refreshQueue.consumePending();
            set({ isRendering: true, lastError: null });
            const uiProfiler = beginAutoLayoutUiProfile(proj.project_root);
            try {
                const endIpcSpan = uiProfiler.startSpan(1, 'ipc_ecad_auto_layout_and_route');
                const { result: createdPcbPath, startedAtMs, backendTimings, finalizeTimings } = await runWithAutoLayoutLiveListeners(
                    {
                        trackStages: true,
                        initialLabel: 'Syncing Schematic & Footprints',
                        callbacks,
                    },
                    () =>
                        tauriInvoke<string>('ecad_auto_layout_and_route', {
                            projectRoot: proj.project_root,
                            rootSchPath: proj.root_sch_path,
                            pcbPath: proj.pcb_path || null,
                            resyncSchematic: options?.resyncSchematic ?? true,
                            incremental: Boolean(options?.incremental),
                            sideMode: get().pcbPlacementSideMode,
                            densityMode: get().pcbPlacementDensityMode,
                            copperLayersMode: get().pcbCopperLayersMode,
                        })
                );
                const ipcWallMs = endIpcSpan(backendTimings ? `backend=${backendTimings.totalMs}ms` : 'no_backend_timings');
                if (createdPcbPath && get().project && get().project?.pcb_path !== createdPcbPath) {
                    set({ project: { ...get().project!, pcb_path: createdPcbPath } });
                }
                const now = Date.now();
                callbacks.setProgress({
                    stage: 8,
                    totalStages: 8,
                    label: 'Rendering 3D & 2D Views',
                    startedAtMs,
                    stageStartedAtMs: now,
                    backendElapsedMs: now - startedAtMs,
                });
                uiProfiler.setStage(8, 'stage8_refresh_active_project');
                const endStage8Span = uiProfiler.startSpan(8, 'stage8_refresh_active_project');
                const tStage8 = Date.now();
                await get().refreshActiveProject(true, undefined, { skipChoreography: true });
                const stage8ElapsedMs = Math.max(1, Date.now() - tStage8);
                endStage8Span(`tab=${get().activeTab}`);
                markPcbSchematicSynced(get().project?.pcb_path, get().netlist);
                // Hold live overlay until Pcb3DViewer finishes mounting the new Stage 8 GLB (eliminates snap-back flicker),
                // and keep autoLayoutProgress ticking until Audit/Verify completes.
                set({ pcbPlacementDirty: false, isRendering: false });
                const tAuditStart = Date.now();
                callbacks.setProgress({
                    stage: 8,
                    totalStages: 8,
                    label: 'Verifying DRC & Connectivity',
                    startedAtMs,
                    stageStartedAtMs: tAuditStart,
                    backendElapsedMs: tAuditStart - startedAtMs,
                });
                uiProfiler.setStage(8, 'stage8_post_unified_audit');
                const endAuditSpan = uiProfiler.startSpan(8, 'stage8_post_unified_audit');
                await get().runUnifiedAudit({ silent: true });
                const auditMs = endAuditSpan();
                const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`);
                finalizeTimings(`3d_glb ${fmtMs(stage8ElapsedMs)} · verify ${fmtMs(auditMs)}`);
                if (get().liveBuildSnapshot) set({ liveBuildSnapshot: null });
                await finishAndPersistAutoLayoutUiProfile({
                    backendTotalMs: backendTimings?.totalMs ?? null,
                    ipcWallMs,
                    stage8TotalMs: stage8ElapsedMs,
                    auditMs,
                    stages: get().lastAutoLayoutTimings?.stages ?? [],
                });
                const parity = get().netParityReport;
                const drc = get().drcReport;
                const unroutedNets = parity?.summary?.unrouted_pcb_net_count ?? 0;
                const parityErrors =
                    (parity?.summary?.pin_mismatch_count ?? 0) +
                    (parity?.summary?.missing_components_on_pcb ?? 0) +
                    (parity?.summary?.pcb_short_circuit_count ?? 0) +
                    unroutedNets;
                if ((parity && (!parity.parity_passed || parityErrors > 0)) || (drc && drc.error_count > 0)) {
                    set({ pcbAuditOpen: true });
                }
                return Boolean(get().project?.pcb_path);
            } catch (e: any) {
                void finishAndPersistAutoLayoutUiProfile({
                    backendTotalMs: null,
                    ipcWallMs: null,
                    stage8TotalMs: null,
                    auditMs: null,
                    stages: [],
                });
                set({
                    isRendering: false,
                    autoLayoutProgress: null,
                    liveBuildSnapshot: null,
                    lastError: formatAutoPcbSyncError(e?.message || String(e)),
                });
                return false;
            }
        },

        ...createEcadValidationActions(set, get),
    };
}
