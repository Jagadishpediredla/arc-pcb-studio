import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, LazyMotion, domAnimation, m } from 'framer-motion';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { ReactiveDotDropzone } from '../ui/ReactiveDotDropzone';
import { useEcadStore } from '../../stores/ecadStore';
import { getDefaultCircuitProjectsRoot, inferPreferredTabForPath } from '../../services/ecad/ecadProjectManager';
import { writeFileBinaryFast } from '../../services/fs/binaryIpc';
import { arcToast } from '../../utils/toast';
import { SOTA_BACKDROP_TRANSITION, SOTA_EXIT_FAST, SOTA_SPRING_MODAL, useNativeOverlaySync } from '../Common/SotaMotion';

interface LoadKicadProjectModalProps {
    isOpen: boolean;
    onClose: () => void;
    onLoadSample: () => Promise<void> | void;
}

const VALID_EXT_RE = /\.(kicad_pro|kicad_sch|kicad_pcb|glb|gltf)$/i;

export const LoadKicadProjectModal: React.FC<LoadKicadProjectModalProps> = ({
    isOpen,
    onClose,
    onLoadSample,
}) => {
    const openProject = useEcadStore((s) => s.openProject);
    const [selectedPath, setSelectedPath] = useState<string | null>(null);
    const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
    const [droppedFile, setDroppedFile] = useState<File | null>(null);
    const [isOpening, setIsOpening] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!isOpen) {
            setSelectedPath(null);
            setSelectedLabel(null);
            setDroppedFile(null);
            setIsOpening(false);
            setError(null);
        }
    }, [isOpen]);

    useEffect(() => {
        if (!isOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !isOpening) onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen, isOpening, onClose]);

    useNativeOverlaySync(isOpen);

    const openResolvedPath = async (rawPath: string) => {
        const clean = rawPath.trim();
        if (!clean) return;
        setIsOpening(true);
        setError(null);
        try {
            const preferredTab = inferPreferredTabForPath(clean);
            const info = await openProject(clean, { preferredTab });
            if (!info) {
                setError(useEcadStore.getState().lastError || 'Could not load selected KiCad project');
                setIsOpening(false);
                return;
            }
            onClose();
        } catch (err: any) {
            setError(err?.message || String(err));
            setIsOpening(false);
        }
    };

    const handleBrowseFile = async () => {
        try {
            const selected = await openDialog({
                title: 'Select KiCad Project or Schematic',
                multiple: false,
                filters: [
                    {
                        name: 'KiCad & 3D Circuit Files',
                        extensions: ['kicad_pro', 'kicad_sch', 'kicad_pcb', 'glb', 'gltf'],
                    },
                ],
            });
            if (typeof selected === 'string' && selected.trim()) {
                const clean = selected.trim();
                setDroppedFile(null);
                setSelectedPath(clean);
                setSelectedLabel(clean.replace(/\\/g, '/').split('/').pop() || clean);
                setError(null);
            }
        } catch (err: any) {
            setError(err?.message || 'Failed to browse file');
        }
    };

    const handleBrowseFolder = async () => {
        try {
            const selected = await openDialog({
                title: 'Select KiCad Project Folder',
                directory: true,
                multiple: false,
            });
            if (typeof selected === 'string' && selected.trim()) {
                const clean = selected.trim();
                setDroppedFile(null);
                setSelectedPath(clean);
                setSelectedLabel(clean.replace(/\\/g, '/').split('/').pop() || clean);
                setError(null);
            }
        } catch (err: any) {
            setError(err?.message || 'Failed to browse folder');
        }
    };

    const handleDropFiles = (files: FileList) => {
        if (!files || files.length === 0) return;
        const file = files[0];
        const diskPath = (file as any)?.path;
        if (typeof diskPath === 'string' && diskPath.trim()) {
            setDroppedFile(null);
            setSelectedPath(diskPath.trim());
            setSelectedLabel(file.name || diskPath.replace(/\\/g, '/').split('/').pop() || diskPath);
            setError(null);
            return;
        }
        if (file.name && VALID_EXT_RE.test(file.name)) {
            setDroppedFile(file);
            setSelectedPath(null);
            setSelectedLabel(file.name);
            setError(null);
            return;
        }
        setError('Drop a .kicad_pro, .kicad_sch, .kicad_pcb, .glb file or use Browse Folder.');
    };

    const handleConfirmLoad = async () => {
        if (selectedPath) {
            await openResolvedPath(selectedPath);
            return;
        }
        if (droppedFile) {
            setIsOpening(true);
            setError(null);
            try {
                const safeStem = droppedFile.name
                    .replace(/\.(kicad_pro|kicad_sch|kicad_pcb|glb|gltf)$/i, '')
                    .replace(/[^a-zA-Z0-9_-]+/g, '_') || 'imported_circuit';
                const baseRoot = `${await getDefaultCircuitProjectsRoot()}/imports/${safeStem}`;
                const destPath = `${baseRoot}/${droppedFile.name}`;
                const buf = new Uint8Array(await droppedFile.arrayBuffer());
                if (/\.(glb|gltf)$/i.test(droppedFile.name)) {
                    await writeFileBinaryFast(destPath, buf);
                } else {
                    const text = new TextDecoder('utf-8').decode(buf);
                    await invoke('write_file', { path: destPath, content: text });
                }
                await openResolvedPath(destPath);
            } catch (err: any) {
                setError(err?.message || 'Failed to stage dropped file');
                setIsOpening(false);
            }
        }
    };

    const handleExampleClick = async () => {
        setIsOpening(true);
        setError(null);
        try {
            await onLoadSample();
            onClose();
        } catch (err: any) {
            arcToast.error(err?.message || 'Failed to load example project');
            setIsOpening(false);
        }
    };

    if (typeof document === 'undefined') return null;

    const hasSelection = Boolean(selectedPath || droppedFile);

    return createPortal(
        <LazyMotion features={domAnimation}>
            <AnimatePresence>
                {isOpen && (
                    <m.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1, transition: SOTA_BACKDROP_TRANSITION }}
                        exit={{ opacity: 0, transition: SOTA_EXIT_FAST }}
                        className="fixed inset-0 z-[100080] flex items-center justify-center bg-[var(--bg-scrim)] p-4"
                        onClick={() => !isOpening && onClose()}
                    >
                        <m.div
                            initial={{ opacity: 0, scale: 0.96, y: 8 }}
                            animate={{ opacity: 1, scale: 1, y: 0, transition: SOTA_SPRING_MODAL }}
                            exit={{ opacity: 0, scale: 0.97, y: 4, transition: SOTA_EXIT_FAST }}
                            className="relative w-full max-w-lg bg-panel rounded-2xl shadow-popup border-0 overflow-hidden flex flex-col font-sans select-none"
                            onClick={(e) => e.stopPropagation()}
                        >
                            {/* Header */}
                            <div className="flex items-center justify-between px-6 py-4 bg-card border-0 shadow-sm">
                                <div className="flex items-center gap-2.5">
                                    <span className="material-symbols-outlined text-[20px] text-primary">
                                        folder_open
                                    </span>
                                    <h2 className="text-sm font-semibold text-text-primary tracking-tight">
                                        Load KiCad Project
                                    </h2>
                                </div>
                                <button
                                    type="button"
                                    onClick={onClose}
                                    disabled={isOpening}
                                    className="w-7 h-7 rounded-md flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
                                >
                                    <span className="material-symbols-outlined text-[18px]">close</span>
                                </button>
                            </div>

                            {/* Body */}
                            <div className="p-6 space-y-4">
                                {!hasSelection ? (
                                    <ReactiveDotDropzone
                                        hasSelection={false}
                                        accent="blue"
                                        onClick={() => void handleBrowseFile()}
                                        onDropFiles={handleDropFiles}
                                        className="p-8 flex flex-col items-center justify-center gap-3 text-center"
                                    >
                                        <div className="w-12 h-12 rounded-xl bg-elevated flex items-center justify-center text-primary">
                                            <span className="material-symbols-outlined text-2xl">upload_file</span>
                                        </div>
                                        <div className="text-xs font-semibold text-text-primary">
                                            Select or drop a KiCad project file
                                        </div>
                                        <div className="flex items-center gap-2 pt-0.5">
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    void handleBrowseFile();
                                                }}
                                                className="px-4 py-1.5 rounded-lg text-xs font-semibold text-on-primary bg-primary hover:bg-primary-hover transition-colors border-0 cursor-pointer shadow-card"
                                            >
                                                Browse File
                                            </button>
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    void handleBrowseFolder();
                                                }}
                                                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-text-primary bg-elevated hover:bg-elevated-hover transition-colors border-0 cursor-pointer"
                                            >
                                                Select Folder
                                            </button>
                                        </div>
                                    </ReactiveDotDropzone>
                                ) : (
                                    <div className="flex items-center justify-between px-4 py-3.5 rounded-xl bg-card border-0 text-xs shadow-sm gap-3">
                                        <div className="flex items-center gap-2.5 min-w-0">
                                            <span className="material-symbols-outlined text-[18px] text-primary shrink-0">
                                                check_circle
                                            </span>
                                            <div className="min-w-0">
                                                <div className="font-semibold text-text-primary truncate">
                                                    {selectedLabel}
                                                </div>
                                                {selectedPath && (
                                                    <div className="text-[11px] font-mono text-text-tertiary truncate">
                                                        {selectedPath}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            disabled={isOpening}
                                            onClick={() => {
                                                setSelectedPath(null);
                                                setSelectedLabel(null);
                                                setDroppedFile(null);
                                                setError(null);
                                            }}
                                            className="text-[11px] text-text-tertiary hover:text-text-primary transition-colors shrink-0 border-0 bg-transparent cursor-pointer"
                                        >
                                            Change
                                        </button>
                                    </div>
                                )}

                                {error && (
                                    <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-rose-500/10 text-xs text-rose-400">
                                        <span className="material-symbols-outlined text-[15px] shrink-0">error</span>
                                        <span className="truncate">{error}</span>
                                    </div>
                                )}

                                {/* Load Example */}
                                <button
                                    type="button"
                                    disabled={isOpening}
                                    onClick={() => void handleExampleClick()}
                                    className="w-full py-2.5 px-3.5 rounded-xl bg-card hover:bg-card-hover transition-colors border-0 flex items-center justify-between cursor-pointer disabled:opacity-50"
                                >
                                    <div className="flex items-center gap-2.5">
                                        <span className="material-symbols-outlined text-[17px] text-accent-indigo">
                                            developer_board
                                        </span>
                                        <span className="text-xs text-text-primary font-medium">
                                            Built-in hardware example
                                        </span>
                                    </div>
                                    <span className="text-[11px] text-primary-bright font-semibold flex items-center gap-0.5">
                                        Load Example →
                                    </span>
                                </button>
                            </div>

                            {/* Footer */}
                            <div className="flex items-center justify-between px-6 py-3.5 bg-card shadow-card">
                                <button
                                    type="button"
                                    onClick={onClose}
                                    disabled={isOpening}
                                    className="text-xs text-text-tertiary hover:text-text-primary transition-colors border-0 bg-transparent cursor-pointer disabled:opacity-50"
                                >
                                    Cancel
                                </button>

                                <button
                                    type="button"
                                    onClick={() => void handleConfirmLoad()}
                                    disabled={!hasSelection || isOpening}
                                    className="flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold bg-primary hover:bg-primary-hover active:bg-primary-active text-on-primary disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer border-0 shadow-none"
                                >
                                    {isOpening ? (
                                        <>
                                            <span className="material-symbols-outlined text-[15px] animate-spin">
                                                progress_activity
                                            </span>
                                            <span>Loading...</span>
                                        </>
                                    ) : (
                                        <>
                                            <span>Open Project</span>
                                            <span className="material-symbols-outlined text-[15px]">
                                                arrow_forward
                                            </span>
                                        </>
                                    )}
                                </button>
                            </div>
                        </m.div>
                    </m.div>
                )}
            </AnimatePresence>
        </LazyMotion>,
        document.body
    );
};
