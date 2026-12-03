import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { SketchFile } from '../../types';
import { MarkdownPreview } from './MarkdownPreview';
import { useFileZustandStore } from '../../store/FileStore';
import { useShallow } from 'zustand/react/shallow';
import { localADK } from '../../services/local_adk';
import { artifactManager } from '../../services/ArtifactManager';
import { getCompatStorage } from '../../utils/arcStorage';
import { invoke } from '@tauri-apps/api/core';
import { formatBoardName } from '../../utils/formatBoardName';
import { MetadataService, CompilationStats } from '../../services/MetadataService';
import { useStorefront } from '../ArcWorld/storefront/StorefrontContext';
import { ShoppingCart, ClipboardList, Package, CheckCircle2, AlertCircle } from 'lucide-react';
const CircuitWorkspace = React.lazy(() => import('../CircuitRenderer/CircuitWorkspace'));
import { AnimatePresence } from 'framer-motion';
import { ProductInspector } from '../ArcWorld/storefront/components/ProductInspector';

interface CommandCenterProps {
    isActive: boolean;
    activeFile: string;
    selectedBoard: string;
    projectPath?: string;
    onUpdateFile: (name: string, content: string) => void;
    onOpenFile?: (path: string, content?: string) => void;
}

interface ProjectDocItem {
    name: string;
    path: string;
    relativePath: string;
    section: 'context' | 'artifact' | 'circuit';
    displayName: string;
    description: string;
    icon: string;
    isCircuit?: boolean;
}

interface FsNode {
    name: string;
    path: string;
    type: 'file' | 'folder';
    children?: FsNode[];
}

const HIDDEN_DOC_NAMES = new Set(['readme.md']);

const flattenFiles = (node: FsNode): FsNode[] => {
    if (node.type === 'file') return [node];
    return (node.children || []).flatMap(flattenFiles);
};

const toRelativeFolderPath = (basePath: string, fullPath: string): string => {
    const normalizedBase = basePath.replace(/\//g, '\\').toLowerCase();
    const normalizedFull = fullPath.replace(/\//g, '\\');
    const lowerFull = normalizedFull.toLowerCase();

    if (!lowerFull.startsWith(normalizedBase)) {
        return normalizedFull.split('\\').slice(-1)[0] || normalizedFull;
    }

    const relative = normalizedFull.slice(basePath.length).replace(/^\\+/, '');
    return relative || normalizedFull.split('\\').slice(-1)[0] || normalizedFull;
};

const isBoardSelected = (value: string | undefined | null): boolean => {
    if (!value) return false;
    const normalized = value.trim().toLowerCase();
    return normalized !== '' && normalized !== 'no board' && normalized !== 'select board';
};

const toTitle = (value: string): string => value
    .replace(/\.md$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());

const getDocPresentation = (name: string, section: 'context' | 'artifact' | 'circuit') => {
    const lower = name.toLowerCase();

    if (section === 'circuit') {
        return { displayName: toTitle(name), description: 'Circuit schematic/netlist', icon: 'electric_bolt' };
    }

    if (section === 'context') {
        if (lower === 'hardware_desc.md') {
            return { displayName: 'Hardware', description: 'Board, sensors, pins and wiring', icon: 'memory_alt' };
        }
        if (lower === 'system_spec.md') {
            return { displayName: 'System', description: 'System behavior and architecture', icon: 'account_tree' };
        }
        if (lower === 'software_spec.md') {
            return { displayName: 'Software', description: 'Logic, libraries and software design', icon: 'terminal' };
        }
        return { displayName: toTitle(name), description: 'Project context document', icon: 'description' };
    }

    if (lower === 'task.md') {
        return { displayName: 'Task', description: 'Current task checklist', icon: 'task_alt' };
    }
    if (lower === 'implementation_plan.md') {
        return { displayName: 'Implementation Plan', description: 'Execution plan and milestones', icon: 'timeline' };
    }
    if (lower === 'walkthrough.md') {
        return { displayName: 'Walkthrough', description: 'Summary and validation notes', icon: 'menu_book' };
    }

    return { displayName: toTitle(name), description: 'Project artifact document', icon: 'description' };
};

export const CommandCenterView: React.FC<CommandCenterProps> = ({
    isActive,
    activeFile,
    selectedBoard,
    projectPath,
    onUpdateFile,
    onOpenFile
}) => {
    const files = useFileZustandStore(useShallow(state => state.files));
    const [contextDocs, setContextDocs] = useState<ProjectDocItem[]>([]);
    const [artifactDocs, setArtifactDocs] = useState<ProjectDocItem[]>([]);
    const [circuitDocs, setCircuitDocs] = useState<ProjectDocItem[]>([]);
    const [loading, setLoading] = useState(false);
    const [activeDoc, setActiveDoc] = useState<ProjectDocItem | null>(null);
    const [activeDocContent, setActiveDocContent] = useState('');
    const [isContextExpanded, setIsContextExpanded] = useState(false);
    const [isCircuitEditing, setIsCircuitEditing] = useState(false);
    const [stats, setStats] = useState({ lines: 0, size: '0 KB', files: 0 });
    const [activeArtifactSessionId, setActiveArtifactSessionId] = useState<string>(() => getCompatStorage('activeSessionId') || '');
    const [boardSpecs, setBoardSpecs] = useState<{ clock: string; flash: string; ram: string; mcu: string }>({
        clock: 'N/A',
        flash: 'N/A',
        ram: 'N/A',
        mcu: 'N/A'
    });
    const [compilationStats, setCompilationStats] = useState<CompilationStats | null>(null);
    const { cartItems, bomResult, bomText, selectedProduct, setSelectedProduct } = useStorefront();

    const isActiveRef = useRef(isActive);
    isActiveRef.current = isActive;

    const displayBoardName = useMemo(() => (
        isBoardSelected(selectedBoard) ? formatBoardName(selectedBoard) : 'No Board Selected'
    ), [selectedBoard]);

    useEffect(() => {
        if (!isActive) return;
        let cancelled = false;
        const fetchBoardSpecs = async () => {
            if (!isBoardSelected(selectedBoard)) {
                setBoardSpecs({ clock: 'N/A', flash: 'N/A', ram: 'N/A', mcu: 'N/A' });
                return;
            }

            try {
                const specs = await invoke<{ clock: string; flash: string; ram: string; mcu: string }>('get_board_specs', { fqbn: selectedBoard });
                if (!cancelled) setBoardSpecs(specs);
            } catch (error) {
                console.error('[CommandCenter] Failed to get board specs:', error);
                if (!cancelled) {
                    setBoardSpecs({
                        clock: 'Unknown',
                        flash: 'Unknown',
                        ram: 'Unknown',
                        mcu: selectedBoard.split(':').pop() || 'Unknown'
                    });
                }
            }
        };

        void fetchBoardSpecs();
        return () => { cancelled = true; };
    }, [selectedBoard, isActive]);

    useEffect(() => {
        if (!isActive) return;
        let totalLines = 0;
        let totalSize = 0;
        const fileList = Object.values(files) as SketchFile[];

        for (let i = 0; i < fileList.length; i++) {
            const content = fileList[i]?.content;
            if (!content) continue;
            totalSize += content.length;
            let lines = 1;
            for (let j = 0; j < content.length; j++) {
                if (content.charCodeAt(j) === 10) lines++;
            }
            totalLines += lines;
        }

        setStats({
            lines: totalLines,
            files: fileList.length,
            size: `${(totalSize / 1024).toFixed(2)} KB`
        });
    }, [files, isActive]);

    useEffect(() => {
        if (!isActive) return;
        let cancelled = false;
        let refreshTimer: ReturnType<typeof setTimeout> | null = null;
        const loadStats = async () => {
            if (!activeFile) return;
            try {
                const metadata = await MetadataService.getForFile(activeFile);
                if (!cancelled) setCompilationStats(metadata?.lastCompilationStats || null);
            } catch (e) {
                console.error('[CommandCenter] Failed to load compilation stats:', e);
            }
        };

        void loadStats();
        const handleRefresh = () => {
            if (refreshTimer) clearTimeout(refreshTimer);
            refreshTimer = setTimeout(() => {
                refreshTimer = null;
                if (!cancelled) void loadStats();
            }, 300);
        };
        window.addEventListener('compile-output', handleRefresh);
        return () => {
            cancelled = true;
            if (refreshTimer) clearTimeout(refreshTimer);
            window.removeEventListener('compile-output', handleRefresh);
        };
    }, [activeFile, isActive]);

    const loadSectionDocs = useCallback(async (sectionName: 'specs' | 'documents', section: 'context' | 'artifact') => {
        if (!projectPath) return { docs: [], circuits: [] };

        const searchFolders = sectionName === 'specs' ? ['specs', 'docs', 'others/connections'] : [sectionName];
        let allDocs: any[] = [];
        let allCircuits: any[] = [];

        for (const folderName of searchFolders) {
            const folderPath = `${projectPath}/${folderName}`;
            if (!(await localADK.fileExists(folderPath))) {
                continue;
            }

            const tree = await localADK.listFilesRecursive(folderPath);
            const allFiles = flattenFiles(tree);
            
            const docs = allFiles
                .filter((item) => item.name.toLowerCase().endsWith('.md'))
                .filter((item) => !HIDDEN_DOC_NAMES.has(item.name.toLowerCase()))
                .map((item) => ({
                    name: item.name,
                    path: item.path,
                    relativePath: toRelativeFolderPath(folderPath, item.path),
                    section,
                    ...getDocPresentation(item.name, section)
                }));

            const circuits = allFiles
                .filter((item) => item.name.toLowerCase().endsWith('.json'))
                .map((item) => ({
                    name: item.name,
                    path: item.path,
                    relativePath: toRelativeFolderPath(folderPath, item.path),
                    section: 'circuit' as const,
                    isCircuit: true,
                    ...getDocPresentation(item.name, 'circuit')
                }));

            allDocs = [...allDocs, ...docs];
            allCircuits = [...allCircuits, ...circuits];
        }

        allDocs.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
        allCircuits.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

        return { docs: allDocs, circuits: allCircuits };
    }, [projectPath]);

    const loadProjectDocs = useCallback(async () => {
        setLoading(true);
        try {
            const { docs: specsDocs, circuits: specsCircuits } = await loadSectionDocs('specs', 'context');
            
            // Heuristic Filtering for circuits (only show JSONs with cmps/nets)
            const validatedCircuits: ProjectDocItem[] = [];
            for (const c of specsCircuits) {
                try {
                    const content = await localADK.readFile(c.path);
                    const parsed = JSON.parse(content);
                    if (parsed && (parsed.cmps || parsed.nets)) {
                        validatedCircuits.push(c as ProjectDocItem);
                    }
                } catch (e) {}
            }

            setContextDocs(specsDocs as ProjectDocItem[]);
            setCircuitDocs(validatedCircuits);

            if (activeArtifactSessionId && projectPath) {
                artifactManager.setProjectPath(projectPath);
                await artifactManager.bindToSession(activeArtifactSessionId);
                const sessionArtifacts = await artifactManager.list();
                const docs = sessionArtifacts
                    .filter((item) => item.name.toLowerCase().endsWith('.md'))
                    .filter((item) => !HIDDEN_DOC_NAMES.has(item.name.toLowerCase()))
                    .map((item) => ({
                        name: item.name,
                        path: item.name,
                        relativePath: item.name,
                        section: 'artifact' as const,
                        ...getDocPresentation(item.name, 'artifact')
                    }))
                    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
                setArtifactDocs(docs as ProjectDocItem[]);
            } else {
                setArtifactDocs([]);
            }
        } catch (error) {
            console.error('[CommandCenter] Failed to load project docs:', error);
            setContextDocs([]);
            setArtifactDocs([]);
            setCircuitDocs([]);
        } finally {
            setLoading(false);
        }
    }, [activeArtifactSessionId, loadSectionDocs, projectPath]);

    useEffect(() => {
        const syncSession = (sessionId?: string) => setActiveArtifactSessionId(sessionId || getCompatStorage('activeSessionId') || '');
        syncSession();
        const handleSessionChange = (event: Event) => {
            const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
            syncSession(detail?.sessionId);
        };
        const handleArtifactsUpdated = (event: Event) => {
            const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
            syncSession(detail?.sessionId);
            if (isActiveRef.current) void loadProjectDocs();
        };
        window.addEventListener('arc-session-context-changed', handleSessionChange as EventListener);
        window.addEventListener('arc-artifacts-updated', handleArtifactsUpdated as EventListener);
        return () => {
            window.removeEventListener('arc-session-context-changed', handleSessionChange as EventListener);
            window.removeEventListener('arc-artifacts-updated', handleArtifactsUpdated as EventListener);
        };
    }, [loadProjectDocs]);

    useEffect(() => {
        if (isActive) loadProjectDocs();
    }, [loadProjectDocs, projectPath, activeArtifactSessionId, isActive]);
    useEffect(() => {
        if (!isActive) return;
        let unlistenPromise: Promise<(() => void) | void> | null = null;
        let disposed = false;

        const setupDocWatcher = async () => {
            const directories: string[] = [];
            if (projectPath) {
                directories.push(`${projectPath}/specs`);
                // Ensure Office documents and other artifacts in 'docs' are watched
                directories.push(`${projectPath}/docs`);
            }
            if (activeArtifactSessionId) {
                try {
                    const sessionDir = await invoke<string>('artifact_get_session_dir', { projectRoot: projectPath || null, sessionId: activeArtifactSessionId });
                    if (sessionDir) directories.push(sessionDir);
                } catch (error) {
                    console.warn('[CommandCenter] Failed to resolve artifact session dir:', error);
                }
            }

            if (disposed) return;
            const watchDirs = Array.from(new Set(directories.filter(Boolean)));
            if (watchDirs.length === 0) return;

            try {
                await invoke('start_doc_watcher', { directories: watchDirs });
                if (disposed) {
                    invoke('stop_doc_watcher').catch(() => {});
                    return;
                }
                const { listen } = await import('@tauri-apps/api/event');
                if (disposed) {
                    invoke('stop_doc_watcher').catch(() => {});
                    return;
                }
                unlistenPromise = listen<any>('doc-file-changed', async (event) => {
                    const changed = Array.isArray(event.payload?.paths) ? event.payload.paths as string[] : [];
                    if (!changed.some((p) => p.toLowerCase().endsWith('.md') || p.toLowerCase().includes('.md.metadata.json'))) {
                        return;
                    }
                    if (!disposed) {
                        await loadProjectDocs();
                    }
                });
            } catch (error) {
                console.warn('[CommandCenter] Failed to start doc watcher:', error);
            }
        };

        void setupDocWatcher();
        return () => {
            disposed = true;
            invoke('stop_doc_watcher').catch(() => {});
            if (unlistenPromise) {
                unlistenPromise.then((unlisten) => {
                    if (typeof unlisten === 'function') unlisten();
                }).catch(() => {});
            }
        };
    }, [isActive, projectPath, activeArtifactSessionId, loadProjectDocs]);


    const openDoc = useCallback(async (doc: ProjectDocItem) => {
        try {
            const artifact = doc.section === 'artifact'
                ? await artifactManager.get(doc.name)
                : null;
            
            const content = artifact 
                ? artifact.content 
                : await localADK.readFile(doc.path);

            // Update path if it's an artifact so onOpenFile gets the real path
            const updatedDoc = artifact && artifact.path 
                ? { ...doc, path: artifact.path } 
                : doc;

            setActiveDoc(updatedDoc);
            setActiveDocContent(content);
        } catch (error) {
            console.error('[CommandCenter] Failed to open document:', error);
        }
    }, []);

    const renderDocGrid = (docs: ProjectDocItem[], emptyMessage: string) => {
        if (loading && docs.length === 0) {
            return <div className="text-center py-8 text-text-tertiary text-sm">Loading documents...</div>;
        }

        if (docs.length === 0) {
            return (
                <div className="rounded-xl bg-card px-6 py-10 text-center">
                    <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-text-tertiary/40">{emptyMessage}</p>
                </div>
            );
        }

        return (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {docs.map((doc) => (
                    <button
                        key={doc.path}
                        onClick={() => openDoc(doc)}
                        className="group rounded-lg bg-card bg-[image:var(--gradient-card)] shadow-card px-4 py-4 text-left transition-all hover:bg-none hover:bg-card-hover"
                    >
                        <div className="flex items-start justify-between gap-4">
                            <div className="flex items-start gap-3 min-w-0">
                                <span className="material-symbols-outlined text-[20px] text-primary shrink-0 mt-0.5">{doc.icon}</span>
                                <div className="min-w-0">
                                    <div className="text-[15px] font-semibold text-text-primary truncate">{doc.displayName}</div>
                                    <div className="mt-1 text-[12px] text-text-tertiary truncate">{doc.description}</div>
                                </div>
                            </div>
                            <span className="material-symbols-outlined text-base text-text-tertiary/70 group-hover:text-primary transition-colors shrink-0">
                                east
                            </span>
                        </div>
                    </button>
                ))}
            </div>
        );
    };

    return (
        <div className="flex flex-1 overflow-hidden h-full font-sans text-text-primary relative bg-app">
            <div className="flex flex-col w-full h-full">
                <div className="flex-1 overflow-y-auto custom-scrollbar scroll-smooth">
                    <div className="p-8">
                        <div className="max-w-5xl mx-auto space-y-6">
                            <div className="text-center mb-8">
                                <div className="inline-flex items-center gap-2 mb-3 px-3 py-1 rounded-full bg-primary/10 border border-primary/20 shadow-[0_0_12px_rgba(var(--primary-rgb),0.2)]">
                                    <span className="material-symbols-outlined text-xs text-primary">auto_awesome</span>
                                    <span className="text-[10px] font-bold text-primary uppercase tracking-[0.2em]">Agent Command Center</span>
                                </div>
                                <h1 className="text-4xl font-bold text-text-primary tracking-tight mb-2">System Status</h1>
                                <p className="text-text-secondary text-sm">
                                    Active Target: <span className="text-primary/80 font-sans tracking-wide">{displayBoardName}</span>
                                </p>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                <div className="bg-card bg-[image:var(--gradient-card)] rounded-xl p-6 flex flex-col items-center text-center shadow-card">
                                    <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center mb-3">
                                        <span className="material-symbols-outlined text-xl">developer_board</span>
                                    </div>
                                    <span className="text-[10px] text-text-tertiary uppercase font-bold tracking-widest mb-1">Target Device</span>
                                    <span className="text-lg font-bold text-text-primary">{displayBoardName}</span>
                                    <span className="text-[9px] mt-2 px-2 py-0.5 rounded-full bg-bg-hover text-text-tertiary">
                                        {isBoardSelected(selectedBoard) ? 'Configured' : 'Not selected'}
                                    </span>
                                </div>

                                <div className="bg-card bg-[image:var(--gradient-card)] rounded-xl p-6 flex flex-col items-center text-center shadow-card">
                                    <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center mb-3">
                                        <span className="material-symbols-outlined text-xl">memory</span>
                                    </div>
                                    <span className="text-[10px] text-text-tertiary uppercase font-bold tracking-widest mb-1">Source Size</span>
                                    <span className="text-lg font-sans text-text-primary">
                                        {compilationStats ? `${(compilationStats.flashUsed / 1024).toFixed(2)} KB` : stats.size}
                                    </span>
                                    <div className="flex flex-col items-center mt-2 gap-1">
                                        <span className="text-[9px] text-text-tertiary">Board Flash: {boardSpecs.flash}</span>
                                    </div>
                                </div>

                                <div className="bg-card bg-[image:var(--gradient-card)] rounded-xl p-6 flex flex-col items-center text-center shadow-card">
                                    <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center mb-3">
                                        <span className="material-symbols-outlined text-xl">speed</span>
                                    </div>
                                    <span className="text-[10px] text-text-tertiary uppercase font-bold tracking-widest mb-1">Clock Speed</span>
                                    <span className="text-lg font-sans text-text-primary">{boardSpecs.clock}</span>
                                    <div className="flex flex-col items-center mt-2 gap-1">
                                        <span className="text-[9px] text-text-tertiary">RAM: {boardSpecs.ram}</span>
                                    </div>
                                </div>
                            </div>

                            <div className="bg-card bg-[image:var(--gradient-card)] shadow-card rounded-xl p-5 flex items-center justify-around">
                                <div className="text-center">
                                    <div className="text-2xl font-bold text-text-primary tracking-tight">{stats.files}</div>
                                    <div className="text-[9px] text-text-muted uppercase tracking-[0.1em] font-bold">Files</div>
                                </div>
                                <div className="w-px h-6 bg-bg-hover"></div>
                                <div className="text-center">
                                    <div className="text-2xl font-bold text-text-primary tracking-tight">{stats.lines}</div>
                                    <div className="text-[9px] text-text-muted uppercase tracking-[0.1em] font-bold">Lines</div>
                                </div>
                                <div className="w-px h-6 bg-bg-hover"></div>
                                <div className="text-center max-w-[160px]">
                                    <div className="text-lg font-bold text-text-primary truncate">{files[activeFile]?.name || '-'}</div>
                                    <div className="text-[9px] text-text-muted uppercase tracking-[0.1em] font-bold">Active</div>
                                </div>
                            </div>

                            <section className="space-y-4">
                                <div>
                                    <h2 className="text-xl font-bold text-text-primary flex items-center gap-2">
                                        <span className="material-symbols-outlined text-emerald-400">memory</span>
                                        Project Context
                                    </h2>
                                </div>
                                {(() => {
                                    const primaryNames = new Set(['hardware_desc.md', 'system_spec.md', 'software_spec.md']);
                                    const primary = contextDocs.filter(d => primaryNames.has(d.name.toLowerCase()));
                                    const additional = contextDocs.filter(d => !primaryNames.has(d.name.toLowerCase()));

                                    return (
                                        <div className="space-y-6">
                                            {renderDocGrid(primary, 'No core specifications found (hardware_desc.md, system_spec.md, or software_spec.md).')}
                                            
                                            {additional.length > 0 && (
                                                <div className="flex flex-col items-center">
                                                    {!isContextExpanded ? (
                                                        <button 
                                                            onClick={() => setIsContextExpanded(true)}
                                                            className="p-2 text-text-tertiary hover:text-primary transition-all mt-2"
                                                        >
                                                            <span className="material-symbols-outlined text-2xl">expand_more</span>
                                                        </button>
                                                    ) : (
                                                        <div className="w-full animate-in fade-in slide-in-from-top-2 duration-300">
                                                            <div className="mt-4 mb-4">
                                                                {renderDocGrid(additional, '')}
                                                            </div>
                                                            <div className="flex justify-center">
                                                                <button 
                                                                    onClick={() => setIsContextExpanded(false)}
                                                                    className="p-2 text-text-tertiary hover:text-primary transition-all"
                                                                >
                                                                    <span className="material-symbols-outlined text-2xl rotate-180">expand_more</span>
                                                                </button>
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })()}
                            </section>

                            <section className="space-y-4">
                                <div>
                                    <h2 className="text-xl font-bold text-text-primary flex items-center gap-2">
                                        <span className="material-symbols-outlined text-primary">description</span>
                                        Artifacts
                                    </h2>
                                </div>
                                {renderDocGrid(artifactDocs, 'No session artifact markdown files found for the active chat session.')}
                            </section>

                            {/* INDUSTRIAL PROCUREMENT INTEGRATION */}
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 pt-8 border-t border-white/5">
                                <section className="space-y-4">
                                    <div className="flex items-center justify-between">
                                        <div>
                                            <h2 className="text-lg font-bold text-text-primary flex items-center gap-2">
                                                <ClipboardList className="w-5 h-5 text-blue-400" />
                                                Project BOM Manifest
                                            </h2>
                                        </div>
                                        {(bomResult?.items?.length || 0) > 0 && (
                                            <span className="px-2 py-0.5 bg-blue-500/10 text-[9px] font-bold text-blue-400 rounded uppercase">
                                                {bomResult.items.length} Items
                                            </span>
                                        )}
                                    </div>
                                    
                                    <div className="bg-card shadow-card rounded-xl p-4">
                                        {bomResult?.items && bomResult.items.length > 0 ? (
                                            <div className="space-y-2">
                                                {bomResult.items.map((item: any, i: number) => {
                                                    const isMatched = item.status === 'found' && (item.product_id || item.handle);
                                                    return (
                                                        <div
                                                            key={i}
                                                            onClick={() => {
                                                                if (isMatched) {
                                                                    setSelectedProduct({
                                                                        id: item.product_id,
                                                                        handle: item.handle,
                                                                        title: item.matched_name || item.part_name || item.name,
                                                                        name: item.matched_name || item.part_name || item.name,
                                                                        price: item.price || '₹0',
                                                                        image: item.image || '',
                                                                        inStock: item.in_stock !== false,
                                                                    });
                                                                }
                                                            }}
                                                            className={`flex items-center gap-4 p-3 bg-transparent border-0 rounded-lg group transition-all hover:bg-bg-hover ${isMatched ? 'cursor-pointer' : ''}`}
                                                        >
                                                            <div className="h-10 w-10 rounded-lg bg-white/[0.03] overflow-hidden flex items-center justify-center p-1 shrink-0">
                                                                {item.image ? (
                                                                    <img
                                                                        src={String(item.image).replace(/\\\//g, '/')}
                                                                        className="max-w-full max-h-full object-contain opacity-80 group-hover:opacity-100 transition-opacity"
                                                                        alt=""
                                                                    />
                                                                ) : (
                                                                    <div className={`w-2 h-2 rounded-full ${item.status === 'found' ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                                                                )}
                                                            </div>
                                                            <div className="flex-1 min-w-0">
                                                                <div className="text-[11px] font-bold text-text-primary uppercase truncate">
                                                                    {item.matched_name || item.part_name || item.name}
                                                                </div>
                                                                <div className="flex items-center gap-2 mt-1">
                                                                    {item.price && (
                                                                        <span className="text-[10px] font-bold text-emerald-400">{item.price}</span>
                                                                    )}
                                                                    <span className="text-[8px] text-text-tertiary font-bold uppercase tracking-widest">
                                                                        x{item.qty || 1}
                                                                    </span>
                                                                    <span className={`text-[8px] font-bold uppercase tracking-widest ${item.status === 'found' ? 'text-emerald-400/70' : 'text-amber-400/80'}`}>
                                                                        {item.status === 'found' ? 'Matched' : 'Unlinked'}
                                                                    </span>
                                                                </div>
                                                            </div>
                                                            {item.status === 'found' ? (
                                                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400/60 shrink-0" />
                                                            ) : (
                                                                <AlertCircle className="w-3.5 h-3.5 text-amber-400/60 shrink-0" />
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        ) : bomText ? (
                                            <div className="h-full flex flex-col items-center justify-center gap-3 opacity-30 py-4">
                                                <AlertCircle className="w-8 h-8 text-white" />
                                                <span className="text-[10px] font-bold uppercase tracking-[0.2em]">Discovery Engine Idle</span>
                                            </div>
                                        ) : (
                                            <div className="h-full flex items-center justify-center rounded-xl opacity-20 py-4">
                                                <span className="text-[10px] font-bold uppercase tracking-[0.2em]">No Manifest Detected</span>
                                            </div>
                                        )}
                                    </div>
                                </section>

                                <section className="space-y-4">
                                    <div className="flex items-center justify-between">
                                        <div>
                                            <h2 className="text-lg font-bold text-text-primary flex items-center gap-2">
                                                <ShoppingCart className="w-5 h-5 text-emerald-400" />
                                                Procurement Cart
                                            </h2>
                                        </div>
                                        {cartItems.length > 0 && (
                                            <span className="px-2 py-0.5 bg-emerald-500/10 border border-emerald-500/20 text-[9px] font-bold text-emerald-400 rounded uppercase">
                                                {cartItems.length} Items
                                            </span>
                                        )}
                                    </div>

                                    <div className="bg-card shadow-card rounded-xl p-4">
                                        {cartItems.length > 0 ? (
                                            <div className="space-y-2">
                                                {cartItems.map((item, i) => (
                                                    <div key={i} onClick={() => setSelectedProduct(item.product || item)} className="flex items-center gap-4 p-3 bg-transparent border-0 rounded-lg group transition-all hover:bg-bg-hover cursor-pointer">
                                                        <div className="h-10 w-10 rounded-lg bg-white/[0.03] overflow-hidden flex items-center justify-center p-1">
                                                            <img 
                                                                src={(item.product?.image || item.image || item.image_url || 'https://placehold.co/100x100/110e18/a1a1aa?text=Asset').replace(/\\\//g, '/')} 
                                                                className="max-w-full max-h-full object-contain opacity-60 group-hover:opacity-100 transition-opacity" 
                                                                alt=""
                                                            />
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <div className="text-[11px] font-bold text-text-primary uppercase truncate">{item.product?.title || item.title}</div>
                                                            <div className="flex items-center gap-2 mt-1">
                                                                <span className="text-[10px] font-bold text-emerald-400">{item.product?.price || item.price}</span>
                                                                <span className="text-[8px] text-text-tertiary font-bold uppercase tracking-widest">x{item.qty}</span>
                                                            </div>
                                                        </div>
                                                        <Package className="w-3.5 h-3.5 text-white/10 group-hover:text-emerald-400/40 transition-colors" />
                                                    </div>
                                                ))}
                                            </div>
                                        ) : (
                                            <div className="h-full flex items-center justify-center rounded-xl opacity-20">
                                                <span className="text-[10px] font-bold uppercase tracking-[0.2em]">Queue Empty</span>
                                            </div>
                                        )}
                                    </div>
                                </section>
                            </div>

                            {/* BLOCK DIAGRAM SECTION */}
                            <section className="space-y-6 pt-4 pb-20">
                                <div className="flex items-center justify-between border-b border-white/5 pb-4">
                                    <div>
                                        <h2 className="text-xl font-bold text-text-primary uppercase flex items-center gap-3">
                                            <span className="material-symbols-outlined text-primary text-[28px]">developer_board</span>
                                            Block Diagrams
                                        </h2>
                                    </div>
                                </div>
                                {renderDocGrid(circuitDocs, 'No block diagrams detected.')}
                            </section>

                        </div>
                    </div>
                </div>

                {/* UNIFIED PREVIEW PORTAL */}
                {activeDoc && createPortal(
                    <div 
                        className="fixed inset-0 bg-black/80 z-[9999] flex items-center justify-center p-8"
                        style={{ animation: 'commandModalOverlay 0.4s cubic-bezier(0.16, 1, 0.3, 1) forwards' }}
                    >
                        <style>{`
                            @keyframes commandModalOverlay {
                                from { opacity: 0; backdrop-filter: blur(0px); }
                                to { opacity: 1; backdrop-filter: blur(16px); }
                            }
                            @keyframes commandModalEnter {
                                from { opacity: 0; transform: scale(0.97) translateY(10px); filter: blur(8px); }
                                to { opacity: 1; transform: scale(1) translateY(0); filter: blur(0px); }
                            }
                        `}</style>
                        <div 
                            className="bg-panel border-0 rounded-xl w-full max-w-6xl h-[90vh] flex flex-col shadow-[0_0_120px_rgba(0,0,0,0.8)] overflow-hidden"
                            style={{ animation: 'commandModalEnter 0.5s cubic-bezier(0.16, 1, 0.3, 1) forwards' }}
                        >
                            <div className="flex items-center justify-between px-8 py-5 border-b border-white/5 bg-white/[0.02]">
                                <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                        <span className="material-symbols-outlined text-primary text-[18px]">{activeDoc.icon}</span>
                                        <div className="text-sm font-bold text-text-primary uppercase tracking-tight truncate">{activeDoc.name}</div>
                                    </div>
                                    <div className="text-[10px] text-text-tertiary uppercase tracking-widest opacity-40 font-bold mt-1">{activeDoc.relativePath}</div>
                                </div>
                                <div className="flex items-center gap-4">
                                    {activeDoc.isCircuit && (
                                        <div className="flex items-center gap-2 p-1 bg-black/40 rounded-lg border border-white/5 mr-4">
                                            <button
                                                onClick={() => setIsCircuitEditing(false)}
                                                className={`px-4 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-widest transition-all ${!isCircuitEditing ? 'bg-primary/20 text-primary border border-primary/20' : 'text-text-tertiary hover:text-text-primary'}`}
                                            >
                                                Preview
                                            </button>
                                            <button
                                                onClick={() => setIsCircuitEditing(true)}
                                                className={`px-4 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-widest transition-all ${isCircuitEditing ? 'bg-primary/20 text-primary border border-primary/20' : 'text-text-tertiary hover:text-text-primary'}`}
                                            >
                                                Edit JSON
                                            </button>
                                        </div>
                                    )}
                                    {onOpenFile && (
                                        <button
                                            onClick={() => {
                                                // 1. Close the modal instantly
                                                setActiveDoc(null);
                                                // 2. Defer the file opening logic so the UI thread can paint the unmount first
                                                setTimeout(() => onOpenFile(activeDoc.path, activeDocContent), 50);
                                            }}
                                            className="w-10 h-10 flex items-center justify-center hover:bg-bg-hover rounded-lg text-text-tertiary hover:text-primary transition-all"
                                            data-tooltip="Open in Editor"
                                        >
                                            <span className="material-symbols-outlined text-[20px]">edit_document</span>
                                        </button>
                                    )}
                                    <button onClick={() => setActiveDoc(null)} className="w-10 h-10 flex items-center justify-center hover:bg-bg-hover rounded-lg text-text-tertiary transition-all">
                                        <span className="material-symbols-outlined">close</span>
                                    </button>
                                </div>
                            </div>
                            <div className="flex-1 overflow-hidden relative">
                                {activeDoc.isCircuit && !isCircuitEditing ? (
                                    <React.Suspense fallback={<div className="flex-1 bg-[#12151D]" />}><CircuitWorkspace content={activeDocContent} projectPath={projectPath} /></React.Suspense>
                                ) : activeDoc.isCircuit && isCircuitEditing ? (
                                    <div className="absolute inset-0 p-8 bg-app">
                                        <textarea
                                            className="w-full h-full bg-black/40 border border-white/10 rounded-lg p-8 font-sans text-sm text-text-secondary focus:outline-none focus:border-primary/40 custom-scrollbar resize-none"
                                            value={activeDocContent}
                                            onChange={(e) => {
                                                const newContent = e.target.value;
                                                setActiveDocContent(newContent);
                                                onUpdateFile(activeDoc.path, newContent);
                                            }}
                                        />
                                    </div>
                                ) : (
                                    <div className="absolute inset-0 overflow-y-auto custom-scrollbar px-12 py-10">
                                        <MarkdownPreview content={activeDocContent} className="text-[15px]" />
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>,
                    document.body
                )}
                <AnimatePresence>
                    {selectedProduct && <ProductInspector />}
                </AnimatePresence>
            </div>
        </div>
    );
};

export default CommandCenterView;

