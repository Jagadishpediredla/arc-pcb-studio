import { readFileBinaryFast, writeFileBinaryFast } from "../../services/fs/binaryIpc";
import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { invoke } from '@tauri-apps/api/core';
import { subscribeTauriEvent } from '../../utils/tauriEvents';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
    clearSavedEcadSession,
    findBestKicadFileInMap,
    getLastActiveEcadTab,
    resolveStartupEcadCandidate,
    useEcadStore,
} from '../../stores/ecadStore';
import { useFileZustandStore } from '../../store/FileStore';
import { EcadToolbar } from './EcadToolbar';
import { SchematicViewer } from './SchematicViewer';
const Pcb2DViewer = React.lazy(() => import('./Pcb2DViewer').then((m) => ({ default: m.Pcb2DViewer })));
const Pcb3DViewer = React.lazy(() => import('./Pcb3DViewer').then((m) => ({ default: m.Pcb3DViewer })));
import { EcadPipelineStageBar } from './EcadPipelineStageBar';
import { ComponentInspector } from './ComponentInspector';
import { NetInspector } from './NetInspector';
import { BomInspector } from './BomInspector';
import { EcadGitHistoryPanel } from './EcadGitHistoryPanel';
import { Pcb3dSimPanel } from './Pcb3dSimPanel';
import { EcadValidationOverlay } from './EcadValidationOverlay';
import { EcadStatusBar } from './EcadStatusBar';
import { EcadLoadingOverlay } from './EcadLoadingOverlay';
import { ArcPcbVerifierModal } from './ArcPcbVerifierModal';
import { NewKicadProjectModal } from './NewKicadProjectModal';
import { LoadKicadProjectModal } from './LoadKicadProjectModal';
import { InlineTooltip } from '../Common/InlineTooltip';

function formatRelativeTime(ts: number): string {
    const diff = Math.floor((Date.now() - ts) / 1000);
    if (diff < 60) return 'Just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
}

export interface EcadWorkspaceProps {
    initialPath?: string;
    isActive?: boolean;
    onUpdateFile?: (content: string) => void;
}

export const EcadWorkspace: React.FC<EcadWorkspaceProps> = ({ initialPath, isActive = true }) => {
    const {
        project,
        activeTab,
        splitView,
        activeSheetIndex,
        inspectorTab,
        isInspectorOpen,
        validationModal,
        pcbAuditOpen,
        isValidating,
        isRendering,
        isDetectingProject,
        lastError,
        checkDependencies,
        openProject,
        clearProject,
        loadSampleProject,
        runErc,
        scheduleRefresh,
        setDetectingProject,
        setInspectorTab,
        setInspectorOpen,
        setValidationModal,
        setPcbAuditOpen,
        recentFiles,
        clearRecentFiles,
        removeRecentFile,
        syncRecentFiles,
        revealRecentFile,
        deleteRecentFile,
        pcbSimLoading,
        runPcbPowerThermalSim,
    } = useEcadStore(
        useShallow((state) => ({
        project: state.project,
        activeTab: state.activeTab,
        splitView: state.splitView,
        activeSheetIndex: state.activeSheetIndex,
        inspectorTab: state.inspectorTab,
        isInspectorOpen: state.isInspectorOpen,
        validationModal: state.validationModal,
        pcbAuditOpen: state.pcbAuditOpen,
        isValidating: state.isValidating,
        isRendering: state.isRendering,
        isDetectingProject: state.isDetectingProject,
        lastError: state.lastError,
        checkDependencies: state.checkDependencies,
        openProject: state.openProject,
        clearProject: state.clearProject,
        loadSampleProject: state.loadSampleProject,
        runErc: state.runErc,
        scheduleRefresh: state.scheduleRefresh,
        setDetectingProject: state.setDetectingProject,
        setInspectorTab: state.setInspectorTab,
        setInspectorOpen: state.setInspectorOpen,
        setValidationModal: state.setValidationModal,
        setPcbAuditOpen: state.setPcbAuditOpen,
        recentFiles: state.recentFiles,
        clearRecentFiles: state.clearRecentFiles,
        removeRecentFile: state.removeRecentFile,
        syncRecentFiles: state.syncRecentFiles,
        revealRecentFile: state.revealRecentFile,
        deleteRecentFile: state.deleteRecentFile,
        pcbSimLoading: state.pcbSimLoading,
        runPcbPowerThermalSim: state.runPcbPowerThermalSim,
        }))
    );

    const workspaceProjectPath = useFileZustandStore((s) => s.projectPath);
    const workspaceFiles = useFileZustandStore((s) => s.files);
    const isFilesReady = useFileZustandStore((s) => s.isFilesReady);

    const viewportStageRef = useRef<HTMLDivElement>(null);
    const autoDetectAttemptKeyRef = useRef<string>('');
    const detectGenRef = useRef<number>(0);

    const [fitSignal] = useState(0);
    const [userClosedProject, setUserClosedProject] = useState(false);

    useEffect(() => {
        if (project) setUserClosedProject(false);
    }, [project]);
    const [pendingDeleteFile, setPendingDeleteFile] = useState<{ path: string; name: string } | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);
    const [deleteError, setDeleteError] = useState<string | null>(null);
    const [visitedTabs, setVisitedTabs] = useState<{ schematic: boolean; pcb_2d: boolean; pcb_3d: boolean }>(() => ({
        schematic: activeTab === 'schematic' || splitView,
        pcb_2d: activeTab === 'pcb_2d' || splitView,
        pcb_3d: activeTab === 'pcb_3d',
    }));

    useEffect(() => {
        if (!isActive || (!validationModal && !pcbAuditOpen)) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            if (pcbAuditOpen) setPcbAuditOpen(false);
            if (validationModal) setValidationModal(null);
        };
        window.addEventListener('keydown', handleKeyDown, true);
        return () => window.removeEventListener('keydown', handleKeyDown, true);
    }, [isActive, validationModal, pcbAuditOpen, setValidationModal, setPcbAuditOpen]);

    useEffect(() => {
        setVisitedTabs((prev) => {
            if (splitView) {
                if (prev.schematic && prev.pcb_2d) return prev;
                return { ...prev, schematic: true, pcb_2d: true };
            }
            return prev[activeTab] ? prev : { ...prev, [activeTab]: true };
        });
    }, [activeTab, splitView]);

    useEffect(() => {
        const handleEnsureTabMounted = (ev: Event) => {
            const tab = (ev as CustomEvent)?.detail?.tab;
            if (tab === 'schematic' || tab === 'pcb_2d' || tab === 'pcb_3d') {
                setVisitedTabs((prev) => (prev[tab] ? prev : { ...prev, [tab]: true }));
                const st = useEcadStore.getState();
                if (tab === 'schematic' && st.schematicSvgs.length === 0 && st.project?.root_sch_path) {
                    void st.renderSchematic();
                } else if (tab === 'pcb_2d' && !st.pcb2dResult && st.project?.pcb_path) {
                    void st.renderPcb2d();
                } else if (tab === 'pcb_3d' && !st.pcb3dGlbPath && st.project?.pcb_path) {
                    void st.renderPcb3d();
                }
            }
        };
        window.addEventListener('arc-ecad-ensure-tab-mounted', handleEnsureTabMounted);
        return () => window.removeEventListener('arc-ecad-ensure-tab-mounted', handleEnsureTabMounted);
    }, []);

    useEffect(() => {
        void checkDependencies();
    }, [checkDependencies]);

    const startupResolution = resolveStartupEcadCandidate({
        initialPath,
        workspaceProjectPath,
        workspaceFiles,
        isFilesReady,
    });

    // Auto-detect & load the last ECAD file or workspace KiCad project quickly
    useEffect(() => {
        if (userClosedProject || useEcadStore.getState().project) {
            setDetectingProject(false);
            return;
        }

        if (startupResolution.waitForFiles) {
            setDetectingProject(true);
            return;
        }

        const candidate = startupResolution.candidatePath;
        if (!candidate) {
            setDetectingProject(false);
            return;
        }

        const attemptKey = `${candidate}::${startupResolution.silentFallback ? '1' : '0'}`;
        if (autoDetectAttemptKeyRef.current === attemptKey) return;
        autoDetectAttemptKeyRef.current = attemptKey;

        const gen = ++detectGenRef.current;
        setDetectingProject(true);

        void (async () => {
            try {
                const rememberedTab =
                    startupResolution.savedSession?.activeTab ??
                    getLastActiveEcadTab(workspaceProjectPath || undefined);
                if (rememberedTab && useEcadStore.getState().activeTab !== rememberedTab) {
                    useEcadStore.setState({ activeTab: rememberedTab });
                }
                const info = await openProject(candidate, {
                    preferredTab: rememberedTab,
                    preferredSheetIndex: startupResolution.savedSession?.activeSheetIndex,
                    silent: startupResolution.silentFallback,
                });
                if (!info && startupResolution.savedSession) {
                    clearSavedEcadSession(workspaceProjectPath || undefined);
                    const fallbackFile = findBestKicadFileInMap(workspaceFiles);
                    if (fallbackFile && detectGenRef.current === gen) {
                        await openProject(fallbackFile);
                    }
                }
            } finally {
                if (detectGenRef.current === gen) {
                    setDetectingProject(false);
                }
            }
        })();
    }, [
        startupResolution.candidatePath,
        startupResolution.waitForFiles,
        startupResolution.silentFallback,
        startupResolution.savedSession?.activeTab,
        startupResolution.savedSession?.activeSheetIndex,
        workspaceProjectPath,
        workspaceFiles,
        userClosedProject,
        openProject,
        setDetectingProject,
    ]);

    useEffect(() => {
        if (!isActive) return;
        void syncRecentFiles();
        if (project) return;
        const timer = window.setInterval(syncRecentFiles, 2000);
        return () => window.clearInterval(timer);
    }, [isActive, Boolean(project), syncRecentFiles]);

    useEffect(() => {
        const unlistenChange = subscribeTauriEvent<{ changed_files?: string[] }>('ecad-project-changed', ({ payload }) => {
            void syncRecentFiles();
            const files = Array.isArray(payload?.changed_files) ? payload.changed_files : [];
            const renderable = files.filter((f) => {
                const lower = String(f).toLowerCase();
                return !lower.endsWith('kicad.json');
            });
            if (files.length > 0 && renderable.length === 0) return;
            scheduleRefresh(180, renderable.length > 0 ? renderable : undefined);
        });

        const handleOpenEvent = (ev: Event) => {
            const path = (ev as CustomEvent)?.detail?.path;
            if (typeof path === 'string' && path.trim()) {
                void openProject(path.trim());
            }
        };
        window.addEventListener('arc-ecad-open-project', handleOpenEvent);

        return () => {
            unlistenChange();
            window.removeEventListener('arc-ecad-open-project', handleOpenEvent);
        };
    }, [openProject, scheduleRefresh, syncRecentFiles]);

    const handleBrowseProject = async (mode: 'file' | 'folder' = 'file') => {
        try {
            const selected = await openDialog(
                mode === 'folder'
                    ? {
                          directory: true,
                          multiple: false,
                      }
                    : {
                          multiple: false,
                          filters: [
                              {
                                  name: 'KiCad & 3D Circuit Files',
                                  extensions: ['kicad_pro', 'kicad_sch', 'kicad_pcb', 'glb', 'gltf'],
                              },
                          ],
                      }
            );
            if (typeof selected === 'string' && selected) {
                await openProject(selected);
            }
        } catch (e) {
            console.warn('[EcadWorkspace] Open dialog failed:', e);
        }
    };

    const [newProjectModalOpen, setNewProjectModalOpen] = useState(false);
    const [loadProjectModalOpen, setLoadProjectModalOpen] = useState(false);
    const inspectorTabs = [
        { id: 'components' as const, label: 'Parts' },
        { id: 'nets' as const, label: 'Nets' },
        { id: 'bom' as const, label: 'BOM' },
    ];

    const workspaceView = (
        <div className="relative flex flex-col w-full h-full bg-panel text-text-primary overflow-hidden">
            <EcadToolbar
                onNewProject={() => setNewProjectModalOpen(true)}
                onLoadProject={() => setLoadProjectModalOpen(true)}
                onCloseProject={() => {
                    setUserClosedProject(true);
                    clearProject();
                }}
                onOpenProjectFile={() => void handleBrowseProject('file')}
                onOpenProjectFolder={() => void handleBrowseProject('folder')}
                onLoadSampleProject={() => void loadSampleProject()}
                onOpenArcVerifier={() => setPcbAuditOpen(!pcbAuditOpen)}
            />

            {validationModal === 'erc' && project && (
                <EcadValidationOverlay
                    validationModal={validationModal}
                    isValidating={isValidating}
                    onRerun={() => void runErc()}
                    onClose={() => setValidationModal(null)}
                />
            )}

            <div className="flex-1 flex min-h-0 overflow-hidden">
                <div className="relative flex-1 flex min-w-0 min-h-0 h-full overflow-hidden">
                    {!project ? (
                        !userClosedProject &&
                        (isDetectingProject ||
                            isRendering ||
                            startupResolution.hasKnownProject ||
                            startupResolution.waitForFiles) &&
                        !lastError ? (
                            <EcadLoadingOverlay
                                label={
                                    activeTab === 'pcb_3d'
                                        ? '3D Model'
                                        : activeTab === 'pcb_2d'
                                          ? 'PCB Layout'
                                          : 'Schematic'
                                }
                                kind={
                                    activeTab === 'pcb_3d'
                                        ? '3d'
                                        : activeTab === 'pcb_2d'
                                          ? 'pcb'
                                          : 'schematic'
                                }
                            />
                        ) : (
                            <div className="flex-1 flex flex-col items-center justify-center gap-5 bg-panel p-6 overflow-y-auto select-none">
                                <div
                                    className="rounded-2xl bg-card p-6 flex flex-col items-center text-center gap-4 max-w-[440px] w-full"
                                    style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.45)' }}
                                >
                                    <div className="w-12 h-12 rounded-xl bg-elevated flex items-center justify-center">
                                        <span className="material-symbols-outlined text-[26px] text-primary">
                                            developer_board
                                        </span>
                                    </div>
                                    <h2 className="text-base font-semibold text-text-primary">
                                        Circuit Workspace
                                    </h2>
                                    <div className="flex items-center justify-center gap-2.5 pt-1">
                                        <button
                                            type="button"
                                            onClick={() => setNewProjectModalOpen(true)}
                                            className="h-9 px-4 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-[13px] font-semibold cursor-pointer transition-colors flex items-center gap-1.5 border-0"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">create_new_folder</span>
                                            <span>Create Project</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setLoadProjectModalOpen(true)}
                                            className="h-9 px-4 rounded-xl bg-elevated hover:bg-elevated-hover text-text-primary text-[13px] font-semibold cursor-pointer transition-colors flex items-center gap-1.5 border-0"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">folder_open</span>
                                            <span>Load Project</span>
                                        </button>
                                    </div>
                                </div>

                                {recentFiles.length > 0 && (
                                    <div
                                        className="rounded-2xl bg-card p-4 flex flex-col gap-2 max-w-[440px] w-full"
                                        style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.45)' }}
                                    >
                                        <div className="flex items-center justify-between px-1 mb-0.5">
                                            <div className="flex items-center gap-2 text-[13px] font-semibold text-text-primary">
                                                <span className="material-symbols-outlined text-[16px] text-text-secondary">history</span>
                                                <span>Recent Files</span>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => clearRecentFiles()}
                                                className="text-[11px] text-text-secondary hover:text-[#EF4444] cursor-pointer transition-colors"
                                            >
                                                Clear All
                                            </button>
                                        </div>
                                        <div className="flex flex-col gap-1 max-h-[220px] overflow-y-auto">
                                            {recentFiles.slice(0, 6).map((file) => (
                                                <div
                                                    key={file.path}
                                                    onClick={() => void openProject(file.path)}
                                                    className="w-full px-3 py-2 rounded-xl text-left hover:bg-elevated flex items-center justify-between gap-3 group transition-colors cursor-pointer"
                                                >
                                                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                                        <span className="material-symbols-outlined text-[16px] text-accent-blue shrink-0">
                                                            {file.path.endsWith('.kicad_sch')
                                                                ? 'schema'
                                                                : file.path.endsWith('.kicad_pcb')
                                                                ? 'layers'
                                                                : 'description'}
                                                        </span>
                                                        <span className="text-[12.5px] font-medium text-text-primary truncate flex-1">
                                                            {file.name}
                                                        </span>
                                                    </div>
                                                    <div className="flex items-center gap-2 shrink-0">
                                                        <span className="text-[10px] text-text-secondary">
                                                            {formatRelativeTime(file.openedAt)}
                                                        </span>
                                                        <div className="opacity-0 group-hover:opacity-100 flex items-center gap-1 transition-opacity">
                                                            <button
                                                                type="button"
                                                                title="Reveal in File Explorer"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    void revealRecentFile(file.path);
                                                                }}
                                                                className="w-5 h-5 rounded flex items-center justify-center text-text-secondary hover:text-white hover:bg-white/10 transition-all cursor-pointer border-0"
                                                            >
                                                                <span className="material-symbols-outlined text-[14px]">folder_open</span>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                title="Remove from Recent"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    removeRecentFile(file.path);
                                                                }}
                                                                className="w-5 h-5 rounded flex items-center justify-center text-text-secondary hover:text-white hover:bg-white/10 transition-all cursor-pointer border-0"
                                                            >
                                                                <span className="material-symbols-outlined text-[14px]">close</span>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                title="Delete File From Disk"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    setDeleteError(null);
                                                                    setPendingDeleteFile(file);
                                                                }}
                                                                className="w-5 h-5 rounded flex items-center justify-center text-text-secondary hover:text-red-400 hover:bg-red-500/10 transition-all cursor-pointer border-0"
                                                            >
                                                                <span className="material-symbols-outlined text-[14px]">delete</span>
                                                            </button>
                                                        </div>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )
                    ) : (
                        <div
                            ref={viewportStageRef}
                            className="relative flex-1 flex min-w-0 h-full overflow-hidden"
                        >
                            <EcadPipelineStageBar />
                            {(() => {
                                const isSplit = Boolean(splitView && project?.root_sch_path && project?.pcb_path);
                                const showSch = isSplit || activeTab === 'schematic';
                                const showPcb2d = isSplit || activeTab === 'pcb_2d';
                                const showPcb3d = !isSplit && activeTab === 'pcb_3d';
                                return (
                                    <>
                                        {visitedTabs.schematic && (
                                            <div
                                                data-ecad-tab="schematic"
                                                className={
                                                    showSch
                                                        ? isSplit
                                                            ? 'flex flex-1 basis-1/2 min-w-0 h-full'
                                                            : 'flex flex-1 min-w-0 h-full'
                                                        : 'hidden'
                                                }
                                            >
                                                <SchematicViewer fitSignal={fitSignal} isActive={isActive && showSch} />
                                            </div>
                                        )}
                                        {isSplit && <div className="w-px h-full bg-white/[0.08] shrink-0" />}
                                        {visitedTabs.pcb_2d && (
                                            <div
                                                data-ecad-tab="pcb_2d"
                                                className={
                                                    showPcb2d
                                                        ? isSplit
                                                            ? 'flex flex-1 basis-1/2 min-w-0 h-full'
                                                            : 'flex flex-1 min-w-0 h-full'
                                                        : 'hidden'
                                                }
                                            >
                                                <React.Suspense fallback={<EcadLoadingOverlay label="PCB Layout" kind="pcb" />}><Pcb2DViewer fitSignal={fitSignal} isActive={isActive && showPcb2d} /></React.Suspense>
                                            </div>
                                        )}
                                        {visitedTabs.pcb_3d && (
                                            <div
                                                data-ecad-tab="pcb_3d"
                                                className={showPcb3d ? 'flex flex-1 min-w-0 h-full' : 'hidden'}
                                            >
                                                <React.Suspense fallback={<EcadLoadingOverlay label="3D Model" kind="3d" />}><Pcb3DViewer fitSignal={fitSignal} isActive={isActive && showPcb3d} /></React.Suspense>
                                            </div>
                                        )}
                                    </>
                                );
                            })()}
                        </div>
                    )}
                </div>

                {isInspectorOpen && project && (
                    <div
                        className={`w-72 shrink-0 p-3 flex flex-col gap-3 overflow-hidden ${
                            inspectorTab === 'sim' ? 'bg-[#0A0D13]' : 'bg-card shadow-card'
                        }`}
                        style={{ boxShadow: '-8px 0 24px rgba(0, 0, 0, 0.4)' }}
                    >
                        <div className="flex items-center justify-between gap-1">
                            {inspectorTab === 'git' ? (
                                <div className="flex items-center gap-1.5 px-1.5 h-7 flex-1 min-w-0">
                                    <span className="material-symbols-outlined text-[16px] text-[#3B82F6]">
                                        history
                                    </span>
                                    <span className="text-[12px] font-semibold text-white truncate">
                                        {activeTab === 'schematic'
                                            ? 'Schematic'
                                            : activeTab === 'pcb_2d'
                                            ? 'PCB 2D'
                                            : 'PCB 3D'}
                                    </span>
                                </div>
                            ) : inspectorTab === 'sim' ? (
                                <div className="flex items-center justify-between gap-1.5 px-1 h-7 flex-1 min-w-0">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="material-symbols-outlined text-[16px] text-[#F59E0B] shrink-0">
                                            bolt
                                        </span>
                                        <span className="text-[12px] font-semibold text-white truncate">
                                            Power & Signals
                                        </span>
                                    </div>
                                    <button
                                        type="button"
                                        title="Re-run Simulation"
                                        disabled={pcbSimLoading}
                                        onClick={() => void runPcbPowerThermalSim()}
                                        className="w-7 h-7 rounded-lg bg-elevated hover:bg-elevated-hover flex items-center justify-center text-text-secondary hover:text-text-primary cursor-pointer border-0 disabled:opacity-40"
                                    >
                                        <span className={`material-symbols-outlined text-[15px] ${pcbSimLoading ? 'animate-spin' : ''}`}>
                                            refresh
                                        </span>
                                    </button>
                                </div>
                            ) : (
                                <div className="flex items-center gap-1 bg-panel rounded-lg p-0.5 flex-1">
                                    {inspectorTabs.map((t) => (
                                        <button
                                            key={t.id}
                                            type="button"
                                            onClick={() => setInspectorTab(t.id)}
                                            className={`flex-1 h-7 rounded-md text-[11px] font-medium cursor-pointer ${
                                                inspectorTab === t.id
                                                    ? 'bg-primary text-on-primary'
                                                    : 'text-text-secondary hover:text-text-primary'
                                            }`}
                                        >
                                            {t.label}
                                        </button>
                                    ))}
                                </div>
                            )}
                            <button
                                type="button"
                                onClick={() => setInspectorOpen(false)}
                                className="w-7 h-7 rounded-lg bg-elevated hover:bg-elevated-hover flex items-center justify-center text-text-secondary hover:text-text-primary cursor-pointer"
                            >
                                <span className="material-symbols-outlined text-[15px]">close</span>
                            </button>
                        </div>

                        <div className="flex-1 min-h-0 overflow-hidden">
                            {inspectorTab === 'components' && <ComponentInspector />}
                            {inspectorTab === 'nets' && <NetInspector />}
                            {inspectorTab === 'bom' && <BomInspector />}
                            {inspectorTab === 'git' && <EcadGitHistoryPanel />}
                            {inspectorTab === 'sim' && <Pcb3dSimPanel />}
                        </div>
                    </div>
                )}
            </div>

            <EcadStatusBar />

            <ArcPcbVerifierModal
                isOpen={pcbAuditOpen}
                onClose={() => setPcbAuditOpen(false)}
                activePcbPath={project?.pcb_path}
                projectName={project?.name}
            />

            {/* Delete Component File Confirmation Modal */}
            <AnimatePresence>
                {pendingDeleteFile && (
                    <div
                        className="fixed inset-0 z-[100070] flex items-center justify-center bg-black/60 select-none"
                        onClick={() => setPendingDeleteFile(null)}
                    >
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 8 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 8 }}
                            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                            onClick={(e) => e.stopPropagation()}
                            className="w-[360px] rounded-2xl bg-card p-4 shadow-[0_24px_60px_rgba(0,0,0,0.85)] border-0 flex flex-col gap-3"
                        >
                            <div className="flex items-center gap-2.5">
                                <span className="w-8 h-8 rounded-lg bg-red-500/10 text-red-400 flex items-center justify-center shrink-0">
                                    <span className="material-symbols-outlined text-[18px]">delete_forever</span>
                                </span>
                                <div className="flex flex-col min-w-0">
                                    <span className="text-[13px] font-semibold text-text-primary">Delete File From Disk</span>
                                    <span className="text-[11px] text-text-secondary truncate">{pendingDeleteFile.name}</span>
                                </div>
                            </div>

                            <div className="bg-elevated rounded-xl p-2.5">
                                <div className="font-mono text-[10.5px] text-text-secondary break-all leading-relaxed select-all">
                                    {pendingDeleteFile.path}
                                </div>
                            </div>

                            {deleteError && <p role="alert" className="text-xs text-red-400 break-words">{deleteError}</p>}
                            <div className="flex items-center justify-end gap-2 pt-1">
                                <button
                                    type="button"
                                    onClick={() => setPendingDeleteFile(null)}
                                    className="h-8 px-3 rounded-lg text-[12px] font-medium text-text-secondary hover:text-text-primary hover:bg-elevated cursor-pointer transition-colors border-0"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={async () => {
                                        setIsDeleting(true);
                                        const targetPath = pendingDeleteFile.path;
                                        try {
                                            setDeleteError(null);
                                            await deleteRecentFile(targetPath);
                                            setPendingDeleteFile(null);
                                        } catch (error) {
                                            setDeleteError(String(error));
                                        } finally {
                                            setIsDeleting(false);
                                        }
                                    }}
                                    className="h-8 px-3 rounded-lg text-[12px] font-medium bg-red-600 hover:bg-red-500 text-white cursor-pointer transition-colors border-0 flex items-center gap-1.5 disabled:opacity-50"
                                >
                                    {isDeleting ? 'Deleting...' : 'Delete Permanently'}
                                </button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>
            <NewKicadProjectModal
                isOpen={newProjectModalOpen}
                onClose={() => setNewProjectModalOpen(false)}
                onSwitchToLoad={() => setLoadProjectModalOpen(true)}
            />
            <LoadKicadProjectModal
                isOpen={loadProjectModalOpen}
                onClose={() => setLoadProjectModalOpen(false)}
                onLoadSample={async () => { await loadSampleProject(); }}
            />
        </div>
    );

    return workspaceView;
};
