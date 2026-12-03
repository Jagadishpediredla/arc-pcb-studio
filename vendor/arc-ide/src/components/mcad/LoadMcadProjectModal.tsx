import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, LazyMotion, domAnimation, m } from 'framer-motion';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { ReactiveDotDropzone } from '../ui/ReactiveDotDropzone';
import { useMcadStore } from '../../stores/mcadStore';
import { getDefaultMcadProjectsRoot, isTauriRuntime, normSlash } from '../../services/mcad/mcadProjectPaths';
import { SOTA_BACKDROP_TRANSITION, SOTA_EXIT_FAST, SOTA_SPRING_MODAL, useNativeOverlaySync } from '../Common/SotaMotion';

interface LoadMcadProjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenProjectDir: (projectDir: string) => Promise<void> | void;
  onOpenModelFile: (filePath: string) => Promise<void> | void;
  onLoadExample: () => void;
}

const VALID_MODEL_EXT_RE = /\.(step|stp|stl|glb|gltf|obj|3mf)$/i;

export const LoadMcadProjectModal: React.FC<LoadMcadProjectModalProps> = ({
  isOpen,
  onClose,
  onOpenProjectDir,
  onOpenModelFile,
  onLoadExample,
}) => {
  const projects = useMcadStore((s) => s.projects);
  const refreshProjects = useMcadStore((s) => s.refreshProjects);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [selectedKind, setSelectedKind] = useState<'project' | 'model'>('project');
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
  const [isOpening, setIsOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useNativeOverlaySync(isOpen);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedPath(null);
    setSelectedLabel(null);
    setError(null);
    setIsOpening(false);
    void refreshProjects();
  }, [isOpen, refreshProjects]);

  const handleBrowseFile = async () => {
    if (!isTauriRuntime()) return;
    try {
      const defRoot = await getDefaultMcadProjectsRoot();
      const picked = await openDialog({
        multiple: false,
        defaultPath: defRoot && !defRoot.startsWith('~') ? defRoot : undefined,
        filters: [
          { name: '3D Product / CAD Files', extensions: ['json', 'step', 'stp', 'stl', 'glb', 'gltf', 'obj', '3mf'] },
        ],
      });
      if (typeof picked === 'string' && picked.trim()) {
        const norm = normSlash(picked);
        const isProj = norm.toLowerCase().endsWith('mcad_project.json');
        setSelectedPath(isProj ? norm.slice(0, -'/mcad_project.json'.length) : norm);
        setSelectedKind(isProj ? 'project' : 'model');
        setSelectedLabel(norm.split('/').pop() || norm);
        setError(null);
      }
    } catch (err: any) {
      setError(err?.message || String(err));
    }
  };

  const handleBrowseFolder = async () => {
    if (!isTauriRuntime()) return;
    try {
      const defRoot = await getDefaultMcadProjectsRoot();
      const picked = await openDialog({
        directory: true,
        multiple: false,
        defaultPath: defRoot && !defRoot.startsWith('~') ? defRoot : undefined,
        title: 'Select 3D Product Project Folder',
      });
      if (typeof picked === 'string' && picked.trim()) {
        const norm = normSlash(picked);
        setSelectedPath(norm);
        setSelectedKind('project');
        setSelectedLabel(norm.split('/').pop() || norm);
        setError(null);
      }
    } catch (err: any) {
      setError(err?.message || String(err));
    }
  };

  const handleConfirmLoad = async () => {
    if (!selectedPath) return;
    setIsOpening(true);
    setError(null);
    try {
      if (selectedKind === 'project' && !VALID_MODEL_EXT_RE.test(selectedPath)) {
        await onOpenProjectDir(selectedPath);
      } else {
        await onOpenModelFile(selectedPath);
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || String(err));
    } finally {
      setIsOpening(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <LazyMotion features={domAnimation}>
      <AnimatePresence>
        {isOpen && (
          <m.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: SOTA_EXIT_FAST }}
            transition={SOTA_BACKDROP_TRANSITION}
            onClick={() => !isOpening && onClose()}
            className="fixed inset-0 z-[100040] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
          >
            <m.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 6, transition: SOTA_EXIT_FAST }}
              transition={SOTA_SPRING_MODAL}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[480px] rounded-2xl bg-panel overflow-hidden border-0 flex flex-col"
              style={{ boxShadow: '0 24px 64px rgba(0, 0, 0, 0.7)' }}
            >
              {/* Header */}
              <div className="flex items-center justify-between px-6 py-4 bg-card">
                <div className="flex items-center gap-2.5">
                  <span className="material-symbols-outlined text-[20px] text-primary">folder_open</span>
                  <h2 className="text-sm font-semibold text-text-primary">Load 3D Product</h2>
                </div>
                <button
                  type="button"
                  disabled={isOpening}
                  onClick={onClose}
                  className="p-1 rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-hover border-0 cursor-pointer transition-colors"
                >
                  <span className="material-symbols-outlined text-[18px]">close</span>
                </button>
              </div>

              {/* Body */}
              <div className="px-6 py-5 space-y-4">
                {projects.length > 0 && !selectedPath && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider px-0.5">
                      Saved Projects (~/.arc/products)
                    </div>
                    <div className="max-h-36 overflow-y-auto space-y-1 pr-0.5">
                      {projects.map((p) => (
                        <button
                          key={p.project_dir}
                          type="button"
                          disabled={isOpening}
                          onClick={async () => {
                            setIsOpening(true);
                            try {
                              await onOpenProjectDir(p.project_dir);
                              onClose();
                            } finally {
                              setIsOpening(false);
                            }
                          }}
                          className="w-full px-3 py-2 rounded-xl bg-card hover:bg-elevated flex items-center justify-between gap-2 text-left border-0 cursor-pointer transition-colors"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="material-symbols-outlined text-[16px] text-primary shrink-0">
                              deployed_code
                            </span>
                            <span className="text-xs font-medium text-text-primary truncate">{p.name}</span>
                          </div>
                          <span className="text-[10px] text-text-secondary shrink-0">
                            {p.component_count} parts
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {!selectedPath ? (
                  <ReactiveDotDropzone
                    onClick={() => void handleBrowseFolder()}
                    className="w-full rounded-2xl bg-card py-7 px-5 flex flex-col items-center justify-center gap-3 cursor-pointer text-center"
                  >
                    <span className="material-symbols-outlined text-[28px] text-primary">view_in_ar</span>
                    <div className="text-xs font-semibold text-text-primary">
                      Select a 3D project folder or CAD file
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
                        <div className="font-semibold text-text-primary truncate">{selectedLabel}</div>
                        <div className="text-[11px] font-mono text-text-tertiary truncate">{selectedPath}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isOpening}
                      onClick={() => {
                        setSelectedPath(null);
                        setSelectedLabel(null);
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

                <button
                  type="button"
                  disabled={isOpening}
                  onClick={() => {
                    onLoadExample();
                    onClose();
                  }}
                  className="w-full py-2.5 px-3.5 rounded-xl bg-card hover:bg-card-hover transition-colors border-0 flex items-center justify-between cursor-pointer disabled:opacity-50"
                >
                  <div className="flex items-center gap-2.5">
                    <span className="material-symbols-outlined text-[17px] text-accent-indigo">
                      developer_board
                    </span>
                    <span className="text-xs text-text-primary font-medium">Built-in 3D example</span>
                  </div>
                  <span className="text-[11px] text-primary-bright font-semibold">Load Example →</span>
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
                  disabled={!selectedPath || isOpening}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold bg-primary hover:bg-primary-hover active:bg-primary-active text-on-primary disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer border-0"
                >
                  {isOpening ? (
                    <>
                      <span className="material-symbols-outlined text-[15px] animate-spin">progress_activity</span>
                      <span>Loading...</span>
                    </>
                  ) : (
                    <>
                      <span>Open Project</span>
                      <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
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
