import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { EcadActiveTab, EcadInspectorTab, InstallProgressEvent, useEcadStore } from '../../stores/ecadStore';
import { useEcadChoreographyStore } from '../../stores/ecad/ecadChoreographyStore';
import { InlineTooltip } from '../Common/InlineTooltip';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import { NO_BOUNCE_TRANSITION, ZeroBouncePopover } from '../Common/SotaMotion';
import { CircuitSchematicIcon } from '../Common/CircuitSchematicIcon';
import { KicadIcon } from '../Common/KicadIcon';
import {
    exportFabricationPackage,
    sendFabPackageToArcPcbServices,
    exportPcb2d,
    exportPcb3d,
    exportSchematicToImages,
    exportSchematicToPdf,
} from './ecadExportService';
import { exportBomAsExcel } from './bomExportService';
import { DownloadCompletionPopup } from './DownloadCompletionPopup';
import { useDownloadManagerStore } from '../../stores/downloadManagerStore';
import { arcToast } from '../../utils/toast';

interface EcadToolbarProps {
    onNewProject?: () => void;
    onLoadProject?: () => void;
    onCloseProject?: () => void;
    onOpenProjectFile?: () => void;
    onOpenProjectFolder?: () => void;
    onLoadSampleProject?: () => void;
    onOpenArcVerifier?: () => void;
}

export const EcadToolbar: React.FC<EcadToolbarProps> = ({
    onNewProject,
    onLoadProject,
    onCloseProject,
    onOpenProjectFile,
    onOpenProjectFolder: _onOpenProjectFolder,
    onLoadSampleProject: _onLoadSampleProject,
    onOpenArcVerifier,
}) => {
    const {
        project,
        activeTab,
        activeSheetIndex,
        inspectorTab,
        isInspectorOpen,
        validationModal,
        ercReport,
        pcbAuditOpen,
        isAuditingPcb,
        isRendering,
        splitView,
        setSplitView,
        setActiveTab,
        setActiveSheetIndex,
        setInspectorTab,
        setInspectorOpen,
        setValidationModal,
        setPcbAuditOpen,
        runErc,
        autoLayoutAndRoutePcb,
        isRoutingDeferredPcb,
        loadSampleProject,
        openProject,
        clearProject,
        recentFiles,
        clearRecentFiles,
        removeRecentFile,
        syncRecentFiles,
        revealRecentFile,
        deleteRecentFile,
        prewarmTab,
        schematicSvgs,
        dependencyReport,
        isInstallingDeps,
        installProgress,
        checkDependencies,
        installKiCad,
        prepareMcpEnv,
    } = useEcadStore(
        useShallow((state) => ({
        project: state.project,
        activeTab: state.activeTab,
        activeSheetIndex: state.activeSheetIndex,
        inspectorTab: state.inspectorTab,
        isInspectorOpen: state.isInspectorOpen,
        validationModal: state.validationModal,
        ercReport: state.ercReport,
        pcbAuditOpen: state.pcbAuditOpen,
        isAuditingPcb: state.isAuditingPcb,
        isRendering: state.isRendering,
        splitView: state.splitView,
        setSplitView: state.setSplitView,
        setActiveTab: state.setActiveTab,
        setActiveSheetIndex: state.setActiveSheetIndex,
        setInspectorTab: state.setInspectorTab,
        setInspectorOpen: state.setInspectorOpen,
        setValidationModal: state.setValidationModal,
        setPcbAuditOpen: state.setPcbAuditOpen,
        runErc: state.runErc,
        autoLayoutAndRoutePcb: state.autoLayoutAndRoutePcb,
        isRoutingDeferredPcb: state.isRoutingDeferredPcb,
        loadSampleProject: state.loadSampleProject,
        openProject: state.openProject,
        clearProject: state.clearProject,
        recentFiles: state.recentFiles,
        clearRecentFiles: state.clearRecentFiles,
        removeRecentFile: state.removeRecentFile,
        syncRecentFiles: state.syncRecentFiles,
        revealRecentFile: state.revealRecentFile,
        deleteRecentFile: state.deleteRecentFile,
        prewarmTab: state.prewarmTab,
        schematicSvgs: state.schematicSvgs,
        dependencyReport: state.dependencyReport,
        isInstallingDeps: state.isInstallingDeps,
        installProgress: state.installProgress,
        checkDependencies: state.checkDependencies,
        installKiCad: state.installKiCad,
        prepareMcpEnv: state.prepareMcpEnv,
        }))
    );

    const [openMenuOpen, setOpenMenuOpen] = useState(false);
    const [kicadMenuOpen, setKicadMenuOpen] = useState(false);
    const [kicadNotFoundModalOpen, setKicadNotFoundModalOpen] = useState(false);
    const [autoLayoutConfirmOpen, setAutoLayoutConfirmOpen] = useState(false);

    const handleAutoLayoutClick = async () => {
        if (!project?.root_sch_path || isRendering) return;
        let hasExistingLayout = Boolean(project.pcb_path) || (project.pcb_footprints?.length ?? 0) > 0;
        if (!hasExistingLayout && project.project_root) {
            const rootDir = project.project_root.replace(/[\\/]+$/, '');
            const sep = rootDir.includes('\\') ? '\\' : '/';
            const pcbJsonPath = `${rootDir}${sep}pcb.json`;
            try {
                hasExistingLayout = await invoke<boolean>('file_exists', { path: pcbJsonPath });
            } catch {
                // ignore check failures
            }
        }
        if (hasExistingLayout) {
            setAutoLayoutConfirmOpen(true);
            return;
        }
        void autoLayoutAndRoutePcb({ resyncSchematic: true, incremental: false });
    };
    const [isExporting, setIsExporting] = useState(false);
    const [isExportingFab, setIsExportingFab] = useState(false);
    const [isSendingToArcPcb, setIsSendingToArcPcb] = useState(false);
    const [pendingDeleteFile, setPendingDeleteFile] = useState<{ path: string; name: string } | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);
    const [deleteError, setDeleteError] = useState<string | null>(null);
    const [kicadTagDismissed, setKicadTagDismissed] = useState<boolean>(() => {
        try {
            return localStorage.getItem('arc_ecad_kicad_tag_dismissed') === '1';
        } catch {
            return false;
        }
    });

    const handleDismissKicadTag = () => {
        setKicadTagDismissed(true);
        try {
            localStorage.setItem('arc_ecad_kicad_tag_dismissed', '1');
        } catch {
            // ignore storage errors
        }
    };
    const openMenuRef = useRef<HTMLDivElement>(null);
    const kicadMenuRef = useRef<HTMLDivElement>(null);
    const recentActionMenuRef = useRef<HTMLDivElement>(null);
    const [recentActionMenu, setRecentActionMenu] = useState<{
        path: string;
        name: string;
        top: number;
        left: number;
    } | null>(null);

    const normalizeRecentPath = (p?: string | null) =>
        (p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

    useEffect(() => {
        if (!openMenuOpen) {
            setRecentActionMenu(null);
            return;
        }
        void syncRecentFiles();
        const timer = window.setInterval(syncRecentFiles, 2000);
        return () => window.clearInterval(timer);
    }, [openMenuOpen, syncRecentFiles]);

    useEffect(() => {
        if (!openMenuOpen && !kicadMenuOpen && !recentActionMenu) return;
        const onDocMouseDown = (e: MouseEvent) => {
            const target = e.target as Node;
            if (
                openMenuRef.current &&
                !openMenuRef.current.contains(target) &&
                (!recentActionMenuRef.current || !recentActionMenuRef.current.contains(target))
            ) {
                setOpenMenuOpen(false);
                setRecentActionMenu(null);
            }
            if (
                recentActionMenuRef.current &&
                !recentActionMenuRef.current.contains(target)
            ) {
                setRecentActionMenu(null);
            }
            if (kicadMenuRef.current && !kicadMenuRef.current.contains(target)) {
                setKicadMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', onDocMouseDown);
        return () => document.removeEventListener('mousedown', onDocMouseDown);
    }, [openMenuOpen, kicadMenuOpen, recentActionMenu]);

    const tabs: Array<{ id: EcadActiveTab; label: string; icon: string; disabled: boolean }> = [
        { id: 'schematic', label: 'Schematic', icon: 'settings_input_component', disabled: Boolean(project && !project.root_sch_path) },
        { id: 'pcb_3d', label: '3D', icon: 'view_in_ar', disabled: Boolean(project && !project.pcb_path && !project.root_sch_path) },
        { id: 'pcb_2d', label: 'PCB', icon: 'layers', disabled: Boolean(project && !project.pcb_path && !project.root_sch_path) },
    ];

    const sheets = project?.sheets || [];
    const currentSheetName =
        sheets[activeSheetIndex]?.split(/[\\/]/).pop() || 'Root Sheet';

    const [liveInstallProgress, setLiveInstallProgress] = useState<InstallProgressEvent | null>(null);

    useEffect(() => {
        if (!dependencyReport) {
            void checkDependencies();
        }
    }, [dependencyReport, checkDependencies]);

    useEffect(() => {
        if (!isInstallingDeps) {
            setLiveInstallProgress(null);
            return;
        }
        let unlisten: (() => void) | null = null;
        let active = true;
        void listen<InstallProgressEvent>('ecad-install-progress', (ev) => {
            if (active && ev.payload) {
                setLiveInstallProgress(ev.payload);
            }
        }).then((fn) => {
            if (active) unlisten = fn;
            else fn();
        }).catch(() => {});
        return () => {
            active = false;
            unlisten?.();
        };
    }, [isInstallingDeps]);

    const handleInstallKiCad = async () => {
        setKicadNotFoundModalOpen(false);
        const startDownload = useDownloadManagerStore.getState().startDownload;
        try {
            await startDownload(
                {
                    id: 'kicad',
                    title: 'KiCad Suite',
                    subtitle: 'Schematic, PCB & 3D rendering · ~924 MB',
                    icon: 'developer_board',
                    initialStage: 'Resolving official KiCad release...',
                },
                async ({ updateProgress }) => {
                    let unlisten: (() => void) | null = null;
                    try {
                        unlisten = await listen<InstallProgressEvent>('ecad-install-progress', (ev) => {
                            const p = ev.payload;
                            if (!p) return;
                            const pct =
                                p.total_bytes && p.total_bytes > 0
                                    ? Math.min(99, Math.round((p.downloaded_bytes / p.total_bytes) * 100))
                                    : null;
                            updateProgress({
                                stage: p.message || 'Installing KiCad...',
                                percent: pct,
                                downloadedBytes: p.downloaded_bytes,
                                totalBytes: p.total_bytes,
                            });
                        });
                        // Slim install omits the ~900 MB 3D model bundle; Fast-CDN hydrates board STEP models on demand
                        await installKiCad(true);
                        updateProgress({ stage: 'Preparing KiCad MCP environment...', percent: 98 });
                        await prepareMcpEnv().catch(() => {});
                    } finally {
                        unlisten?.();
                    }
                },
                () => void handleInstallKiCad()
            );
            arcToast.success('KiCad installed and verified');
        } catch (err: any) {
            arcToast.error(`KiCad install failed: ${err?.message || err}`);
        }
    };

    const activeInstallProgress = liveInstallProgress || installProgress;
    const kicadInstalled = Boolean(dependencyReport?.kicad?.kicad_cli_path);
    const showKicadTag = false; /* ARC Circuit: standalone pure-Rust engine */
    const kicadInstallLabel = (() => {
        if (!isInstallingDeps) return 'Install KiCad (Optional)';
        if (activeInstallProgress?.total_bytes && activeInstallProgress.total_bytes > 0) {
            const pct = Math.min(99, Math.round((activeInstallProgress.downloaded_bytes / activeInstallProgress.total_bytes) * 100));
            return `Installing KiCad ${pct}%...`;
        }
        return activeInstallProgress?.message || 'Installing KiCad...';
    })();

    const handleOpenInKiCad = async (overrideMode?: 'schematic' | 'pcb' | '3d' | 'project') => {
        if (!project) return;
        const mode =
            overrideMode ||
            (activeTab === 'schematic'
                ? 'schematic'
                : activeTab === 'pcb_2d'
                  ? 'pcb'
                  : activeTab === 'pcb_3d'
                    ? '3d'
                    : 'project');

        let targetPath: string | undefined;
        switch (mode) {
            case 'schematic':
                targetPath = sheets[activeSheetIndex] || project.root_sch_path || project.pro_path;
                break;
            case 'pcb':
            case '3d':
                targetPath = project.pcb_path || project.pro_path;
                break;
            case 'project':
            default:
                targetPath = project.pro_path || project.pcb_path || project.root_sch_path;
                break;
        }

        if (!targetPath) return;
        try {
            await invoke('ecad_open_in_kicad', { path: targetPath, target: mode });
        } catch (e: any) {
            setKicadNotFoundModalOpen(true);
        }
    };

    const getKicadButtonLabel = () => {
        if (isSendingToArcPcb) return 'Sending PCB to Arc...';
        if (isExportingFab) return 'Exporting PCB Fab Package...';
        return 'KiCad & Export';
    };

    const getKicadMenuItems = () => {
        if (activeTab === 'schematic') {
            return [
                {
                    mode: 'schematic' as const,
                    label: 'Open in KiCad Schematic',
                    sub: 'eeschema',
                    icon: 'settings_input_component',
                    color: 'text-accent-indigo',
                    disabled: !project?.root_sch_path && sheets.length === 0,
                },
            ];
        }
        if (activeTab === 'pcb_2d') {
            return [
                {
                    mode: 'pcb' as const,
                    label: 'Open in KiCad PCB',
                    sub: 'pcbnew',
                    icon: 'layers',
                    color: 'text-accent-emerald',
                    disabled: !project?.pcb_path,
                },
            ];
        }
        return [
            {
                mode: '3d' as const,
                label: 'Open in KiCad 3D Viewer',
                sub: '3D View',
                icon: 'view_in_ar',
                color: 'text-accent-blue',
                disabled: !project?.pcb_path,
            },
        ];
    };

    const handleExport = async (format: 'pdf' | 'png') => {
        if (!project) return;
        setIsExporting(true);
        try {
            if (activeTab === 'schematic') {
                if (format === 'pdf') {
                    await exportSchematicToPdf(project, schematicSvgs || []);
                } else {
                    await exportSchematicToImages(project, schematicSvgs || []);
                }
            } else if (activeTab === 'pcb_2d') {
                await exportPcb2d(format, project);
            } else if (activeTab === 'pcb_3d') {
                await exportPcb3d(format, project);
            }
        } catch (err: any) {
            console.error('[EcadToolbar] Export error:', err);
            arcToast.error(`Export failed: ${err?.message || String(err)}`);
        } finally {
            setIsExporting(false);
        }
    };

    const handleExportBomExcel = async () => {
        if (!project || isExporting || isExportingFab) return;
        setIsExporting(true);
        try {
            const currentNetlist = useEcadStore.getState().netlist;
            const res = await exportBomAsExcel(project, currentNetlist);
            arcToast.success(`BOM exported: ${res.fileName} (${res.rowCount} lines · ${res.totalParts} pcs)`);
        } catch (err: any) {
            console.error('[EcadToolbar] BOM export error:', err);
            arcToast.error(`BOM export failed: ${err?.message || String(err)}`);
        } finally {
            setIsExporting(false);
        }
    };

    const handleSendToArcPcbServices = async () => {
        if (!project || isExporting || isExportingFab || isSendingToArcPcb) return;
        if (!project.pcb_path) {
            arcToast.error('Generate or save a PCB layout before ordering on Arc PCB Services.');
            return;
        }
        setIsExporting(true);
        setIsSendingToArcPcb(true);
        try {
            const res = await sendFabPackageToArcPcbServices(project);
            arcToast.success(`Loaded ${res.zip_file_name} into Arc PCB Services`);
        } catch (err: any) {
            console.error('[EcadToolbar] Send to Arc PCB Services error:', err);
            arcToast.error(`Could not send PCB to Arc: ${err?.message || String(err)}`);
        } finally {
            setIsExporting(false);
            setIsSendingToArcPcb(false);
        }
    };

    const handleExportFabPackage = async () => {
        if (!project || isExporting || isExportingFab) return;
        if (!project.pcb_path) {
            arcToast.error('Generate or save a PCB layout before exporting fabrication files.');
            return;
        }
        setIsExporting(true);
        setIsExportingFab(true);
        try {
            const res = await exportFabricationPackage(project);
            const dims =
                res.board_width_mm && res.board_height_mm
                    ? ` (${res.board_width_mm}×${res.board_height_mm} mm)`
                    : '';
            arcToast.success(
                `Fab package exported: ${res.zip_file_name} — ${res.gerber_file_count} Gerber/Drill + ${res.file_count} total files${dims}`
            );
        } catch (err: any) {
            console.error('[EcadToolbar] Fab package export error:', err);
            arcToast.error(`Fab export failed: ${err?.message || String(err)}`);
        } finally {
            setIsExporting(false);
            setIsExportingFab(false);
        }
    };

    const handleInspectorToggle = () => {
        const curTab = useEcadStore.getState().inspectorTab;
        if (isInspectorOpen && (curTab === 'git' || curTab === 'sim')) {
            setInspectorTab('components');
            return;
        }
        if (!isInspectorOpen && (curTab === 'git' || curTab === 'sim')) {
            setInspectorTab('components');
        }
        setInspectorOpen(!isInspectorOpen);
    };

    return (
        <>
            <div
                className="h-12 px-3 bg-card flex items-center justify-between gap-3 shrink-0 select-none"
            style={{ boxShadow: '0 4px 16px rgba(0, 0, 0, 0.35)' }}
        >
            {/* Left: Project + View Tabs + Sheet Picker */}
            <div className="flex items-center min-w-0">
                {/* Folder Icon + Project Name */}
                <div className="flex items-center gap-1.5 shrink-0 pr-3.5">
                    <div ref={openMenuRef} className="relative flex items-center">
                        <InlineTooltip label="Open KiCad" side="bottom" align="left">
                            <button
                                type="button"
                                onClick={() => setOpenMenuOpen((v) => !v)}
                                className="p-1 rounded-md text-text-secondary hover:text-primary-bright flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                            >
                                <span className="material-symbols-outlined text-[18px]">
                                    folder_open
                                </span>
                            </button>
                        </InlineTooltip>

                        <AnimatePresence>
                            {openMenuOpen && (
                                <ZeroBouncePopover
                                    direction="down"
                                    className="absolute left-0 top-8 z-50 w-64 rounded-xl bg-card p-1.5 flex flex-col gap-0.5 border-0"
                                    style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)' }}
                                >
                                    {onNewProject && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setOpenMenuOpen(false);
                                                onNewProject();
                                            }}
                                            className="h-8 px-2.5 rounded-lg text-left text-[12px] font-medium text-text-primary hover:bg-elevated flex items-center gap-2 cursor-pointer transition-colors border-0"
                                        >
                                            <span className="material-symbols-outlined text-[15px] text-primary">
                                                create_new_folder
                                            </span>
                                            <span>Create</span>
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setOpenMenuOpen(false);
                                            if (onLoadProject) {
                                                onLoadProject();
                                            } else {
                                                onOpenProjectFile?.();
                                            }
                                        }}
                                        className="h-8 px-2.5 rounded-lg text-left text-[12px] font-medium text-text-primary hover:bg-elevated flex items-center gap-2 cursor-pointer transition-colors border-0"
                                    >
                                        <span className="material-symbols-outlined text-[15px] text-accent-blue">
                                            folder_open
                                        </span>
                                        <span>Load</span>
                                    </button>
                                    {project && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setRecentActionMenu(null);
                                                setOpenMenuOpen(false);
                                                if (onCloseProject) {
                                                    onCloseProject();
                                                } else {
                                                    clearProject();
                                                }
                                            }}
                                            className="h-8 px-2.5 rounded-lg text-left text-[12px] font-medium text-text-secondary hover:text-text-primary hover:bg-elevated flex items-center gap-2 cursor-pointer transition-colors border-0 bg-transparent"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">
                                                close
                                            </span>
                                            <span>Close Project</span>
                                        </button>
                                    )}

                                    {recentFiles.length > 0 && (
                                        <>
                                            <div className="h-[1px] bg-white/[0.06] my-1 mx-1" />
                                            <div className="px-2.5 py-1 flex items-center justify-between">
                                                <span className="text-[10px] font-semibold text-text-secondary uppercase tracking-wider">
                                                    Recent
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        clearRecentFiles();
                                                    }}
                                                    className="text-[10px] text-text-secondary hover:text-accent-rose cursor-pointer transition-colors"
                                                >
                                                    Clear All
                                                </button>
                                            </div>
                                            <div className="flex flex-col gap-0.5 max-h-52 overflow-y-auto custom-scrollbar">
                                                <TooltipProvider delayDuration={120}>
                                                    {recentFiles.slice(0, 8).map((item) => {
                                                        const normItem = normalizeRecentPath(item.path);
                                                        const normRoot = normalizeRecentPath(project?.project_root);
                                                        const isActiveProject = Boolean(
                                                            project &&
                                                            (
                                                                [project.pro_path, project.root_sch_path, project.pcb_path]
                                                                    .some((p) => p && normalizeRecentPath(p) === normItem) ||
                                                                (normRoot && (normItem === normRoot || normItem.startsWith(`${normRoot}/`)))
                                                            )
                                                        );
                                                        const isMenuForItem = recentActionMenu?.path === item.path;
                                                        return (
                                                        <Tooltip key={item.path}>
                                                            <TooltipTrigger asChild>
                                                                <div
                                                                    onClick={() => {
                                                                        setRecentActionMenu(null);
                                                                        setOpenMenuOpen(false);
                                                                        void openProject(item.path);
                                                                    }}
                                                                    className={`group/recent relative flex items-center justify-between h-7 px-2 rounded-lg text-left transition-colors cursor-pointer select-none ${
                                                                        isActiveProject
                                                                            ? 'bg-elevated text-text-primary'
                                                                            : 'hover:bg-elevated/70'
                                                                    }`}
                                                                >
                                                                    <div className="flex items-center gap-2 min-w-0 flex-1 h-full">
                                                                        <span className={`material-symbols-outlined text-[14px] shrink-0 ${
                                                                            isActiveProject
                                                                                ? 'text-primary-bright'
                                                                                : 'text-text-secondary group-hover/recent:text-primary-bright'
                                                                        }`}>
                                                                            {item.path.endsWith('.kicad_sch')
                                                                                ? 'schema'
                                                                                : item.path.endsWith('.kicad_pcb')
                                                                                ? 'layers'
                                                                                : 'description'}
                                                                        </span>
                                                                        <span className={`text-[11px] truncate flex-1 ${
                                                                            isActiveProject
                                                                                ? 'text-text-primary font-semibold'
                                                                                : 'text-text-secondary group-hover/recent:text-text-primary'
                                                                        }`}>
                                                                            {item.name}
                                                                        </span>
                                                                        {isActiveProject && (
                                                                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                                                                        )}
                                                                    </div>

                                                                    <button
                                                                        type="button"
                                                                        aria-label="Project options"
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            if (isMenuForItem) {
                                                                                setRecentActionMenu(null);
                                                                                return;
                                                                            }
                                                                            const rect = e.currentTarget.getBoundingClientRect();
                                                                            setRecentActionMenu({
                                                                                path: item.path,
                                                                                name: item.name,
                                                                                top: Math.min(rect.top, window.innerHeight - 160),
                                                                                left: Math.min(rect.right + 10, window.innerWidth - 190),
                                                                            });
                                                                        }}
                                                                        className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 ml-1.5 transition-all cursor-pointer border-0 bg-transparent ${
                                                                            isMenuForItem
                                                                                ? 'opacity-100 bg-white/10 text-text-primary'
                                                                                : 'opacity-0 group-hover/recent:opacity-100 text-text-secondary hover:text-text-primary hover:bg-white/10'
                                                                        }`}
                                                                    >
                                                                        <span className="material-symbols-outlined text-[14px]">more_vert</span>
                                                                    </button>
                                                                </div>
                                                            </TooltipTrigger>
                                                            <TooltipContent
                                                                side="right"
                                                                align="center"
                                                                sideOffset={14}
                                                                className="max-w-md p-2 bg-[#0E1015] shadow-[0_14px_36px_rgba(0,0,0,0.7)] border-0 rounded-lg flex flex-col gap-0.5 z-[100060] pointer-events-none select-none"
                                                            >
                                                                <div className="text-[9px] uppercase font-bold tracking-wider text-text-secondary">
                                                                    Location
                                                                </div>
                                                                <div className="font-mono text-[11px] text-text-primary break-all select-all leading-snug">
                                                                    {item.path}
                                                                </div>
                                                            </TooltipContent>
                                                        </Tooltip>
                                                        );
                                                    })}
                                                </TooltipProvider>
                                            </div>
                                        </>
                                    )}
                                </ZeroBouncePopover>
                            )}
                        </AnimatePresence>
                    </div>

                    {project && (
                        project.name.length > 18 ? (
                            <InlineTooltip label={project.name} side="bottom">
                                <span className="text-[13px] font-semibold text-text-primary truncate max-w-[170px] tracking-[-0.2px] cursor-default">
                                    {project.name}
                                </span>
                            </InlineTooltip>
                        ) : (
                            <span className="text-[13px] font-semibold text-text-primary truncate max-w-[170px] tracking-[-0.2px]">
                                {project.name}
                            </span>
                        )
                    )}
                </div>

                <LayoutGroup id="ecad-toolbar-tabs">
                <div className="flex items-center bg-panel rounded-xl p-1 gap-1 shrink-0">
                    {tabs.map((tab) => {
                        const active = !splitView && activeTab === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                disabled={tab.disabled}
                                onClick={() => {
                                    useEcadChoreographyStore.getState().setManualTabOverride(true);
                                    if (splitView) setSplitView(false);
                                    setActiveTab(tab.id);
                                }}
                                onPointerEnter={() => { if (!active && !tab.disabled) void prewarmTab(tab.id); }}
                                onFocus={() => { if (!active && !tab.disabled) void prewarmTab(tab.id); }}
                                className={`relative h-7 px-2.5 rounded-lg text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed border-0 ${
                                    active
                                        ? 'text-on-primary'
                                        : 'bg-transparent text-text-secondary hover:text-text-primary hover:bg-elevated'
                                }`}
                            >
                                {active && (
                                    <motion.span
                                        layoutId="ecad-toolbar-tab"
                                        transition={NO_BOUNCE_TRANSITION}
                                        className="absolute inset-0 rounded-lg bg-primary shadow-sm"
                                    />
                                )}
                                <span className="relative z-10 flex items-center">
                                    {tab.id === 'schematic' ? (
                                        <CircuitSchematicIcon className="w-3.5 h-3.5" />
                                    ) : (
                                        <span className="material-symbols-outlined text-[15px]">{tab.icon}</span>
                                    )}
                                </span>
                                <span className="relative z-10">{tab.label}</span>
                            </button>
                        );
                    })}
                </div>
                </LayoutGroup>
            </div>

            {/* Right: Optional KiCad Status/Install Tag + Unified Action Block */}
            <div className="flex items-center gap-2 shrink-0 select-none">
                {showKicadTag && (
                    <div className="h-7 pl-2.5 pr-1 rounded-xl bg-[#161B24] shadow-[0_2px_10px_rgba(0,0,0,0.35)] border-0 flex items-center gap-1.5 text-[11px] font-medium shrink-0">
                        {kicadInstalled ? (
                            <span className="flex items-center gap-1.5 text-[#10B981]">
                                <span className="w-2 h-2 rounded-full bg-[#10B981] shrink-0" />
                                <span>KiCad Installed</span>
                            </span>
                        ) : (
                            <InlineTooltip label={isInstallingDeps ? kicadInstallLabel : 'Install slim KiCad CLI'} side="bottom">
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (isInstallingDeps) {
                                            useDownloadManagerStore.getState().restoreModal();
                                        } else {
                                            void handleInstallKiCad();
                                        }
                                    }}
                                    className="flex items-center gap-1.5 text-[#E2E8F0] hover:text-white cursor-pointer bg-transparent border-0 p-0 transition-colors"
                                >
                                    <span className={`material-symbols-outlined text-[14px] text-[#94A3B8] ${isInstallingDeps ? 'animate-spin' : ''}`}>
                                        {isInstallingDeps ? 'progress_activity' : 'download'}
                                    </span>
                                    <span>{kicadInstallLabel}</span>
                                </button>
                            </InlineTooltip>
                        )}
                        <button
                            type="button"
                            aria-label="Close KiCad tag"
                            onClick={handleDismissKicadTag}
                            className="w-5 h-5 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#222834] cursor-pointer bg-transparent border-0 transition-colors"
                        >
                            <span className="material-symbols-outlined text-[13px]">close</span>
                        </button>
                    </div>
                )}

                <div className="flex items-center bg-panel rounded-xl p-1 gap-0.5 shrink-0 select-none">
                {/* 1. Electrical & Design Rules Validation */}
                {activeTab === 'schematic' && (
                    <InlineTooltip label="Electrical Rules Check" side="bottom">
                        <button
                            type="button"
                            onClick={() => {
                                if (validationModal === 'erc') {
                                    setValidationModal(null);
                                } else if (ercReport) {
                                    setValidationModal('erc');
                                } else {
                                    void runErc();
                                }
                            }}
                            disabled={!project?.root_sch_path}
                            className={`h-7 px-2.5 rounded-lg disabled:opacity-35 flex items-center gap-1.5 text-[11px] font-medium cursor-pointer transition-colors border-0 ${
                                validationModal === 'erc'
                                    ? 'bg-primary text-on-primary'
                                    : 'bg-transparent text-text-secondary hover:text-text-primary hover:bg-elevated'
                            }`}
                        >
                            <span className="material-symbols-outlined text-[14px] text-accent-emerald">
                                fact_check
                            </span>
                            <span className="font-semibold tracking-tight">ERC</span>
                        </button>
                    </InlineTooltip>
                )}

                {activeTab === 'pcb_3d' && (
                    <InlineTooltip label="Auto Layout & Route" side="bottom">
                        <button
                            type="button"
                            onClick={() => void handleAutoLayoutClick()}
                            disabled={isRendering || isRoutingDeferredPcb || !project?.root_sch_path}
                            className="h-7 px-2.5 rounded-lg border-0 bg-transparent hover:bg-elevated disabled:opacity-40 text-text-primary flex items-center gap-1.5 text-[11px] font-medium cursor-pointer transition-colors"
                        >
                            <span className={`material-symbols-outlined text-[14px] text-[#38BDF8] ${isRendering || isRoutingDeferredPcb ? 'animate-spin' : ''}`}>
                                {isRendering || isRoutingDeferredPcb ? 'progress_activity' : 'route'}
                            </span>
                            <span>Auto Layout</span>
                        </button>
                    </InlineTooltip>
                )}

                {(activeTab === 'pcb_3d' || activeTab === 'pcb_2d') && (
                    <InlineTooltip label="PCB Audit (DRC, Net Parity & Design Rules)" side="bottom">
                        <button
                            type="button"
                            onClick={() => {
                                if (onOpenArcVerifier) {
                                    onOpenArcVerifier();
                                } else {
                                    setPcbAuditOpen(!pcbAuditOpen);
                                }
                            }}
                            disabled={!project?.pcb_path}
                            className={`h-7 px-2.5 rounded-lg disabled:opacity-35 flex items-center gap-1.5 text-[11px] font-medium cursor-pointer transition-colors border-0 ${
                                pcbAuditOpen
                                    ? 'bg-primary text-on-primary'
                                    : 'bg-transparent text-text-secondary hover:text-text-primary hover:bg-elevated'
                            }`}
                        >
                            <span className={`material-symbols-outlined text-[14px] ${pcbAuditOpen ? 'text-on-primary' : 'text-accent-emerald'} ${isAuditingPcb ? 'animate-spin' : ''}`}>
                                {isAuditingPcb ? 'progress_activity' : 'shield'}
                            </span>
                            <span className="font-semibold tracking-tight">Audit</span>
                        </button>
                    </InlineTooltip>
                )}

                {/* Soft divider separating Validation from Workspace Tools */}
                <div className="w-[1px] h-3.5 bg-white/[0.08] mx-0.5 shrink-0" />

                {/* 2. Workspace Tools: Inspector, KiCad Direct Opener */}
                <InlineTooltip label={isInspectorOpen ? 'Close Inspector' : 'Open Inspector'} side="bottom">
                    <button
                        type="button"
                        onClick={handleInspectorToggle}
                        disabled={!project}
                        className={`h-7 w-7 rounded-lg flex items-center justify-center cursor-pointer transition-colors disabled:opacity-35 border-0 ${
                            isInspectorOpen
                                ? 'bg-primary text-on-primary'
                                : 'bg-transparent text-text-secondary hover:text-text-primary hover:bg-elevated'
                        }`}
                    >
                        <span className="material-symbols-outlined text-[15px]">dock_to_left</span>
                    </button>
                </InlineTooltip>

                <div ref={kicadMenuRef} className="hidden relative items-center">
                    <InlineTooltip label={getKicadButtonLabel()} side="bottom" align="right">
                        <button
                            type="button"
                            onClick={() => setKicadMenuOpen((v) => !v)}
                            disabled={!project}
                            aria-label={getKicadButtonLabel()}
                            aria-expanded={kicadMenuOpen}
                            className={`h-7 px-1.5 gap-0.5 rounded-lg disabled:opacity-35 flex items-center justify-center cursor-pointer border-0 transition-colors ${
                                kicadMenuOpen || isExportingFab
                                    ? 'bg-elevated text-text-primary'
                                    : 'bg-transparent text-text-secondary hover:text-text-primary hover:bg-elevated'
                            }`}
                        >
                            {isExportingFab ? (
                                <span className="material-symbols-outlined text-[15px] animate-spin text-accent-emerald">
                                    progress_activity
                                </span>
                            ) : (
                                <KicadIcon className="w-3.5 h-3.5" />
                            )}
                            <span className="material-symbols-outlined text-[13px] opacity-75">expand_more</span>
                        </button>
                    </InlineTooltip>

                        <AnimatePresence>
                            {kicadMenuOpen && (
                                <ZeroBouncePopover
                                    direction="down"
                                    className="absolute right-0 top-9 z-50 w-64 rounded-xl bg-card p-1.5 flex flex-col gap-0.5 border-0 select-none"
                                    style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)' }}
                                >
                                    {getKicadMenuItems().map((item) => (
                                        <button
                                            key={item.mode}
                                            type="button"
                                            onClick={() => {
                                                setKicadMenuOpen(false);
                                                void handleOpenInKiCad(item.mode);
                                            }}
                                            disabled={item.disabled}
                                            className="h-8 px-2.5 rounded-lg text-left text-[12px] text-text-primary hover:bg-elevated flex items-center justify-between cursor-pointer border-0 disabled:opacity-35 transition-colors"
                                        >
                                            <div className="flex items-center gap-2">
                                                <span className={`material-symbols-outlined text-[15px] ${item.color}`}>
                                                    {item.icon}
                                                </span>
                                                <span className="font-medium">{item.label}</span>
                                            </div>
                                            <span className="font-mono text-[10px] text-text-secondary">{item.sub}</span>
                                        </button>
                                    ))}

                                    <div className="h-[1px] bg-white/[0.06] my-1 mx-1" />

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setKicadMenuOpen(false);
                                            void handleExport('pdf');
                                        }}
                                        disabled={isExporting || !project}
                                        className="h-8 px-2.5 rounded-lg text-left text-[12px] text-text-primary hover:bg-elevated flex items-center justify-between cursor-pointer border-0 disabled:opacity-35 transition-colors"
                                    >
                                        <div className="flex items-center gap-2">
                                            <span className="material-symbols-outlined text-[15px] text-red-400">
                                                picture_as_pdf
                                            </span>
                                            <span className="font-medium">Save as PDF</span>
                                        </div>
                                        <span className="font-mono text-[10px] text-text-secondary">
                                            {activeTab === 'schematic' && sheets.length > 1
                                                ? `${sheets.length} Sheets`
                                                : 'PDF'}
                                        </span>
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setKicadMenuOpen(false);
                                            void handleExport('png');
                                        }}
                                        disabled={isExporting || !project}
                                        className="h-8 px-2.5 rounded-lg text-left text-[12px] text-text-primary hover:bg-elevated flex items-center justify-between cursor-pointer border-0 disabled:opacity-35 transition-colors"
                                    >
                                        <div className="flex items-center gap-2">
                                            <span className="material-symbols-outlined text-[15px] text-blue-400">
                                                image
                                            </span>
                                            <span className="font-medium">
                                                {activeTab === 'schematic' && sheets.length > 1
                                                    ? 'Save as Images'
                                                    : 'Save as PNG'}
                                            </span>
                                        </div>
                                        <span className="font-mono text-[10px] text-text-secondary">
                                            {activeTab === 'schematic' && sheets.length > 1
                                                ? `${sheets.length} PNGs`
                                                : 'PNG'}
                                        </span>
                                    </button>

                                    <div className="h-[1px] bg-white/[0.06] my-1 mx-1" />

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setKicadMenuOpen(false);
                                            void handleExportBomExcel();
                                        }}
                                        disabled={isExporting || isExportingFab || !project}
                                        className="h-8 px-2.5 rounded-lg text-left text-[12px] text-text-primary hover:bg-elevated flex items-center justify-between cursor-pointer border-0 disabled:opacity-35 transition-colors"
                                    >
                                        <div className="flex items-center gap-2">
                                            <span className="material-symbols-outlined text-[15px] text-sky-400">
                                                table_view
                                            </span>
                                            <span className="font-medium">Export BOM</span>
                                        </div>
                                        <span className="font-mono text-[10px] text-text-secondary">XLSX</span>
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setKicadMenuOpen(false);
                                            void handleExportFabPackage();
                                        }}
                                        disabled={isExporting || isExportingFab || !project?.pcb_path}
                                        className="h-8 px-2.5 rounded-lg text-left text-[12px] text-text-primary hover:bg-elevated flex items-center justify-between cursor-pointer border-0 disabled:opacity-35 transition-colors"
                                    >
                                        <div className="flex items-center gap-2">
                                            <span className={`material-symbols-outlined text-[15px] text-emerald-400 ${isExportingFab ? 'animate-spin' : ''}`}>
                                                {isExportingFab ? 'progress_activity' : 'inventory_2'}
                                            </span>
                                            <span className="font-medium">
                                                {isExportingFab ? 'Exporting Fab...' : 'Export Fab Package'}
                                            </span>
                                        </div>
                                        <span className="font-mono text-[10px] text-text-secondary">ZIP</span>
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setKicadMenuOpen(false);
                                            void handleSendToArcPcbServices();
                                        }}
                                        disabled={isExporting || isExportingFab || isSendingToArcPcb || !project?.pcb_path}
                                        className="h-8 px-2.5 rounded-lg text-left text-[12px] text-text-primary hover:bg-elevated flex items-center justify-between cursor-pointer border-0 disabled:opacity-35 transition-colors"
                                    >
                                        <div className="flex items-center gap-2">
                                            <span className={`material-symbols-outlined text-[15px] text-sky-400 ${isSendingToArcPcb ? 'animate-spin' : ''}`}>
                                                {isSendingToArcPcb ? 'progress_activity' : 'precision_manufacturing'}
                                            </span>
                                            <span className="font-medium">
                                                {isSendingToArcPcb ? 'Sending to Arc...' : 'Order PCB on Arc'}
                                            </span>
                                        </div>
                                        <span className="font-mono text-[10px] text-sky-400">ARC</span>
                                    </button>
                                </ZeroBouncePopover>
                            )}
                        </AnimatePresence>
                    </div>
                </div>
                </div>
            </div>

            {/* Auto Layout Re-run Confirmation Modal */}
            <AnimatePresence>
                {autoLayoutConfirmOpen && (
                    <div
                        className="fixed inset-0 z-[100070] flex items-center justify-center bg-black/65 backdrop-blur-sm select-none p-4"
                        onClick={() => setAutoLayoutConfirmOpen(false)}
                    >
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 8 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 8 }}
                            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                            onClick={(e) => e.stopPropagation()}
                            className="w-[410px] max-w-full rounded-2xl bg-card p-5 shadow-[0_24px_60px_rgba(0,0,0,0.85)] border-0 flex flex-col gap-3.5"
                        >
                            <div className="flex items-start gap-3">
                                <span className="w-9 h-9 rounded-xl bg-sky-500/15 text-[#38BDF8] flex items-center justify-center shrink-0 mt-0.5">
                                    <span className="material-symbols-outlined text-[20px]">route</span>
                                </span>
                                <div className="flex flex-col gap-1 min-w-0">
                                    <span className="text-[14px] font-semibold text-text-primary">
                                        Recreate PCB Layout &amp; Routing?
                                    </span>
                                    <span className="text-[12px] text-text-secondary leading-relaxed">
                                        Existing <code className="text-text-primary font-mono text-[11px]">pcb.json</code> and <code className="text-text-primary font-mono text-[11px]">.kicad_pcb</code> files will be removed and recreated from scratch using the latest layout and routing engine.
                                    </span>
                                </div>
                            </div>

                            <div className="flex items-center justify-end gap-2 pt-1">
                                <button
                                    type="button"
                                    onClick={() => setAutoLayoutConfirmOpen(false)}
                                    className="h-8 px-3.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[12px] font-medium cursor-pointer transition-colors border-0"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setAutoLayoutConfirmOpen(false);
                                        void autoLayoutAndRoutePcb({ resyncSchematic: true, incremental: false });
                                    }}
                                    className="h-8 px-4 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-[12px] font-semibold cursor-pointer transition-colors border-0 flex items-center gap-1.5"
                                >
                                    <span className="material-symbols-outlined text-[14px]">refresh</span>
                                    <span>Recreate &amp; Route</span>
                                </button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* KiCad Not Found Modal */}
            <AnimatePresence>
                {kicadNotFoundModalOpen && (
                    <div
                        className="fixed inset-0 z-[100070] flex items-center justify-center bg-black/60 select-none"
                        onClick={() => setKicadNotFoundModalOpen(false)}
                    >
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 8 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 8 }}
                            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                            onClick={(e) => e.stopPropagation()}
                            className="w-[380px] rounded-2xl bg-card p-5 shadow-[0_24px_60px_rgba(0,0,0,0.85)] border-0 flex flex-col gap-3.5"
                        >
                            <div className="flex items-center gap-3">
                                <span className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center shrink-0">
                                    <span className="material-symbols-outlined text-[20px]">warning</span>
                                </span>
                                <div className="flex flex-col min-w-0">
                                    <span className="text-[14px] font-semibold text-text-primary">KiCad Not Found</span>
                                    <span className="text-[12px] text-text-secondary leading-snug">
                                        KiCad is not installed or was not detected on this system.
                                    </span>
                                </div>
                            </div>

                            <div className="flex items-center justify-end gap-2 pt-1">
                                <button
                                    type="button"
                                    onClick={() => setKicadNotFoundModalOpen(false)}
                                    className="h-8 px-3.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[12px] font-medium cursor-pointer transition-colors border-0"
                                >
                                    Dismiss
                                </button>
                                <button
                                    type="button"
                                    disabled={isInstallingDeps}
                                    onClick={() => void handleInstallKiCad()}
                                    className="h-8 px-4 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-[12px] font-semibold cursor-pointer transition-colors border-0 flex items-center gap-1.5"
                                >
                                    <span className={`material-symbols-outlined text-[14px] ${isInstallingDeps ? 'animate-spin' : ''}`}>
                                        {isInstallingDeps ? 'progress_activity' : 'download'}
                                    </span>
                                    <span>{isInstallingDeps ? 'Installing...' : 'Install KiCad (Optional)'}</span>
                                </button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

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

            <DownloadCompletionPopup />

            {recentActionMenu &&
                typeof document !== 'undefined' &&
                createPortal(
                <div
                    ref={recentActionMenuRef}
                    style={{ top: recentActionMenu.top, left: recentActionMenu.left }}
                    onMouseDown={(e) => e.stopPropagation()}
                    className="fixed z-[100065] w-44 rounded-xl bg-[#161B24] p-1.5 shadow-[0_18px_48px_rgba(0,0,0,0.85)] border-0 flex flex-col gap-0.5 select-none"
                >
                    <button
                        type="button"
                        onClick={() => {
                            const target = recentActionMenu.path;
                            setRecentActionMenu(null);
                            void revealRecentFile(target);
                        }}
                        className="w-full h-7 px-2.5 rounded-lg flex items-center gap-2 text-[11.5px] font-medium text-text-secondary hover:text-text-primary hover:bg-[#222834] transition-colors cursor-pointer border-0 bg-transparent text-left"
                    >
                        <span className="material-symbols-outlined text-[14px]">folder_open</span>
                        <span>Open in Explorer</span>
                    </button>
                    <button
                        type="button"
                        onClick={async () => {
                            const target = recentActionMenu.path;
                            setRecentActionMenu(null);
                            try {
                                await navigator.clipboard.writeText(target);
                                arcToast.success('Path copied');
                            } catch {
                                arcToast.error('Could not copy path');
                            }
                        }}
                        className="w-full h-7 px-2.5 rounded-lg flex items-center gap-2 text-[11.5px] font-medium text-text-secondary hover:text-text-primary hover:bg-[#222834] transition-colors cursor-pointer border-0 bg-transparent text-left"
                    >
                        <span className="material-symbols-outlined text-[14px]">content_copy</span>
                        <span>Copy Path</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            const target = recentActionMenu.path;
                            setRecentActionMenu(null);
                            removeRecentFile(target);
                        }}
                        className="w-full h-7 px-2.5 rounded-lg flex items-center gap-2 text-[11.5px] font-medium text-text-secondary hover:text-text-primary hover:bg-[#222834] transition-colors cursor-pointer border-0 bg-transparent text-left"
                    >
                        <span className="material-symbols-outlined text-[14px]">close</span>
                        <span>Remove from Recent</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            const item = { path: recentActionMenu.path, name: recentActionMenu.name };
                            setRecentActionMenu(null);
                            setOpenMenuOpen(false);
                            setDeleteError(null);
                            setPendingDeleteFile(item);
                        }}
                        className="w-full h-7 px-2.5 rounded-lg flex items-center gap-2 text-[11.5px] font-medium text-red-400 hover:text-red-300 hover:bg-[#222834] transition-colors cursor-pointer border-0 bg-transparent text-left"
                    >
                        <span className="material-symbols-outlined text-[14px]">delete_forever</span>
                        <span>Delete from Disk</span>
                    </button>
                </div>,
                document.body
            )}
        </>
    );
};
