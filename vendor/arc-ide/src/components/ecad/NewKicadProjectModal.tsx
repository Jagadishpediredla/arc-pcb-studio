import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, LazyMotion, domAnimation, m } from 'framer-motion';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
    getDefaultCircuitProjectsRoot,
    sanitizeKicadProjectName,
    setDefaultCircuitProjectsRoot,
} from '../../services/ecad/ecadProjectManager';
import { useEcadStore } from '../../stores/ecadStore';
import { arcToast } from '../../utils/toast';
import { SOTA_BACKDROP_TRANSITION, SOTA_EXIT_FAST, SOTA_SPRING_MODAL, useNativeOverlaySync } from '../Common/SotaMotion';

interface NewKicadProjectModalProps {
    isOpen: boolean;
    onClose: () => void;
    onSwitchToLoad?: () => void;
}

export const NewKicadProjectModal: React.FC<NewKicadProjectModalProps> = ({
    isOpen,
    onClose,
    onSwitchToLoad,
}) => {
    const createProject = useEcadStore((s) => s.createProject);
    const [projectName, setProjectName] = useState('');
    const [directory, setDirectory] = useState('');
    const [paper, setPaper] = useState<'A3' | 'A4'>('A3');
    const [includePcb, setIncludePcb] = useState(true);
    const [isCreating, setIsCreating] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!isOpen) return;
        const now = new Date();
        const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
        const stamp = `${months[now.getMonth()]}_${String(now.getDate()).padStart(2, '0')}_circuit`;
        const activeArcPath =
            (typeof window !== 'undefined' && (window as any).__arcActiveProjectPath__) ||
            (typeof localStorage !== 'undefined' ? localStorage.getItem('projectPath') : '') ||
            '';
        const arcName = sanitizeKicadProjectName(String(activeArcPath).trim().replace(/\\/g, '/').split('/').filter(Boolean).pop() || '');
        setProjectName(arcName || stamp);
        setError(null);
        setIsCreating(false);
        void getDefaultCircuitProjectsRoot().then((dir) => {
            if (dir) setDirectory(dir);
        });
        const timer = setTimeout(() => {
            inputRef.current?.focus();
            inputRef.current?.select();
        }, 50);
        return () => clearTimeout(timer);
    }, [isOpen]);

    useEffect(() => {
        if (!isOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !isCreating) onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen, isCreating, onClose]);

    useNativeOverlaySync(isOpen);

    const sanitized = sanitizeKicadProjectName(projectName);

    const handlePickFolder = async () => {
        try {
            const selected = await openDialog({
                directory: true,
                multiple: false,
                defaultPath: directory || undefined,
            });
            if (typeof selected === 'string' && selected.trim()) {
                const norm = selected.trim().replace(/\\/g, '/').replace(/\/+$/, '');
                setDirectory(norm);
                setDefaultCircuitProjectsRoot(norm);
                setError(null);
            }
        } catch (err: any) {
            setError(err?.message || 'Could not open folder picker');
        }
    };

    const handleSubmit = async (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        if (!sanitized) {
            setError('Enter a valid project name');
            return;
        }
        setIsCreating(true);
        setError(null);
        try {
            if (directory.trim()) {
                setDefaultCircuitProjectsRoot(directory.trim());
            }
            const opened = await createProject({
                name: sanitized,
                directory: directory.trim() || undefined,
                paper,
                createPcb: includePcb,
                openInEditor: true,
                preferredTab: 'schematic',
            });
            if (!opened) {
                setError(useEcadStore.getState().lastError || 'Failed to create KiCad project');
                setIsCreating(false);
                return;
            }
            arcToast.success(`Created ${opened.name}`);
            onClose();
        } catch (err: any) {
            setError(err?.message || String(err));
            setIsCreating(false);
        }
    };

    if (typeof document === 'undefined') return null;

    return createPortal(
        <LazyMotion features={domAnimation}>
            <AnimatePresence>
                {isOpen && (
                    <m.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1, transition: SOTA_BACKDROP_TRANSITION }}
                        exit={{ opacity: 0, transition: SOTA_EXIT_FAST }}
                        className="fixed inset-0 z-[100080] flex items-center justify-center bg-[var(--bg-scrim)]"
                        onClick={() => !isCreating && onClose()}
                    >
                        <m.div
                            initial={{ opacity: 0, scale: 0.96, y: 8 }}
                            animate={{ opacity: 1, scale: 1, y: 0, transition: SOTA_SPRING_MODAL }}
                            exit={{ opacity: 0, scale: 0.97, y: 4, transition: SOTA_EXIT_FAST }}
                            className="w-[480px] max-w-[92vw] bg-panel bg-[image:var(--gradient-panel)] border-0 rounded-2xl shadow-popup overflow-hidden text-left font-sans select-none"
                            onClick={(e) => e.stopPropagation()}
                        >
                            {/* Header */}
                            <div className="flex items-center justify-between px-5 py-3.5 bg-card border-0 shadow-sm">
                                <div className="flex items-center gap-2.5">
                                    <span className="material-symbols-outlined text-[20px] text-primary">
                                        create_new_folder
                                    </span>
                                    <h2 className="text-sm font-semibold text-text-primary tracking-tight">
                                        New KiCad Project
                                    </h2>
                                </div>
                                <button
                                    type="button"
                                    disabled={isCreating}
                                    onClick={onClose}
                                    data-tooltip="Close (Esc)"
                                    className="w-7 h-7 flex items-center justify-center rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors border-0 cursor-pointer"
                                >
                                    <span className="material-symbols-outlined text-[18px]">close</span>
                                </button>
                            </div>

                            {/* Body */}
                            <div className="p-5 space-y-4">
                                <form onSubmit={handleSubmit} className="space-y-4">
                                    {/* Project Name */}
                                    <div className="space-y-1.5">
                                        <label className="text-[11px] font-medium text-text-secondary">
                                            Project Name
                                        </label>
                                        <div className="relative">
                                            <input
                                                ref={inputRef}
                                                type="text"
                                                value={projectName}
                                                onChange={(e) => {
                                                    const val = e.target.value.replace(/\s+/g, '_');
                                                    setProjectName(val);
                                                    if (error) setError(null);
                                                }}
                                                placeholder="my_circuit"
                                                disabled={isCreating}
                                                className={`w-full bg-input border ${
                                                    error
                                                        ? 'border-rose-500/70 focus:border-rose-500'
                                                        : 'border-border-dim focus:border-primary/60'
                                                } rounded-lg px-3.5 py-2 pr-24 text-text-primary placeholder:text-text-secondary outline-none transition-all text-sm font-sans`}
                                            />
                                            {sanitized && (
                                                <div className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-primary/80 font-sans font-medium pointer-events-none select-none bg-primary/10 px-1.5 py-0.5 rounded">
                                                    .kicad_pro
                                                </div>
                                            )}
                                        </div>
                                        {error && (
                                            <div className="flex items-center gap-1.5 text-xs text-accent-rose mt-1">
                                                <span className="material-symbols-outlined text-[14px]">error</span>
                                                <span>{error}</span>
                                            </div>
                                        )}
                                    </div>

                                    {/* Storage Folder */}
                                    <div className="space-y-1.5">
                                        <label className="text-[11px] font-medium text-text-secondary">
                                            Location
                                        </label>
                                        <div className="flex items-center justify-between p-2.5 bg-card border-0 rounded-xl shadow-sm gap-2">
                                            <div className="flex items-center gap-2.5 min-w-0">
                                                <span className="material-symbols-outlined text-[20px] text-primary shrink-0">
                                                    folder
                                                </span>
                                                <p
                                                    className="text-xs font-medium text-text-primary truncate font-mono"
                                                    title={directory || 'Default circuits folder'}
                                                >
                                                    {directory || '~/.arc/circuits'}
                                                </p>
                                            </div>
                                            <button
                                                type="button"
                                                disabled={isCreating}
                                                onClick={() => void handlePickFolder()}
                                                className="px-2.5 py-1 text-[11px] font-medium text-text-secondary hover:text-text-primary bg-bg-hover hover:bg-bg-active rounded-md transition-colors border-0 cursor-pointer shrink-0"
                                            >
                                                Change
                                            </button>
                                        </div>
                                    </div>

                                    {/* Compact Options */}
                                    <div className="flex items-center justify-between px-3 py-2 bg-card border-0 rounded-xl shadow-sm">
                                        <div className="flex items-center gap-1.5">
                                            <span className="text-[11px] font-medium text-text-secondary mr-1">
                                                Sheet
                                            </span>
                                            {(['A3', 'A4'] as const).map((sz) => (
                                                <button
                                                    key={sz}
                                                    type="button"
                                                    disabled={isCreating}
                                                    onClick={() => setPaper(sz)}
                                                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors border-0 ${
                                                        paper === sz
                                                            ? 'bg-primary text-on-primary'
                                                            : 'bg-bg-hover text-text-secondary hover:text-text-primary'
                                                    }`}
                                                >
                                                    {sz}
                                                </button>
                                            ))}
                                        </div>

                                        <label className="flex items-center gap-2 cursor-pointer select-none text-xs font-medium text-text-secondary hover:text-text-primary transition-colors">
                                            <input
                                                type="checkbox"
                                                checked={includePcb}
                                                onChange={(e) => setIncludePcb(e.target.checked)}
                                                disabled={isCreating}
                                                className="accent-primary w-3.5 h-3.5 rounded cursor-pointer"
                                            />
                                            <span>Include Blank PCB</span>
                                        </label>
                                    </div>
                                </form>
                            </div>

                            {/* Footer Actions */}
                            <div className="flex items-center justify-between px-6 py-4 bg-card shadow-card gap-3">
                                <button
                                    type="button"
                                    disabled={isCreating}
                                    onClick={onClose}
                                    className="px-3.5 py-2 rounded-md text-xs font-medium text-text-secondary hover:text-text-primary bg-transparent hover:bg-bg-hover transition-all cursor-pointer border-0"
                                >
                                    Cancel
                                </button>

                                <button
                                    type="button"
                                    onClick={() => void handleSubmit()}
                                    disabled={isCreating || !sanitized}
                                    className="flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold bg-primary hover:bg-primary-hover active:bg-primary-active text-on-primary disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer border-0 shadow-none"
                                >
                                    {isCreating ? (
                                        <>
                                            <span className="material-symbols-outlined text-[16px] animate-spin">
                                                progress_activity
                                            </span>
                                            <span>Creating...</span>
                                        </>
                                    ) : (
                                        <>
                                            <span>Create Project</span>
                                            <span className="material-symbols-outlined text-[16px]">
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
