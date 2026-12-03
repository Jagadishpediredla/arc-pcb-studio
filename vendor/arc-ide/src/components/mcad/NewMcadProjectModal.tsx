import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, LazyMotion, domAnimation, m } from 'framer-motion';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  getActiveArcProjectNameSuggestion,
  getDefaultMcadProjectsRoot,
  isTauriRuntime,
  sanitizeMcadProjectName,
  setDefaultMcadProjectsRoot,
} from '../../services/mcad/mcadProjectPaths';
import { getActiveEcadPcbSummary } from './mcadEcadBridge';
import { useMcadStore } from '../../stores/mcadStore';
import { SOTA_BACKDROP_TRANSITION, SOTA_EXIT_FAST, SOTA_SPRING_MODAL, useNativeOverlaySync } from '../Common/SotaMotion';

interface NewMcadProjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSwitchToLoad?: () => void;
  onCreated?: (projectDir: string) => void;
}

const PROJECT_TYPES: Array<{ id: 'enclosure' | 'mechanical' | 'assembly'; label: string }> = [
  { id: 'enclosure', label: 'Enclosure' },
  { id: 'mechanical', label: 'Mechanical' },
  { id: 'assembly', label: 'Assembly' },
];

const PROCESSES: Array<{ id: string; label: string }> = [
  { id: 'fdm_3d_print', label: 'FDM' },
  { id: 'sla_resin', label: 'SLA' },
  { id: 'cnc_aluminum', label: 'CNC' },
  { id: 'injection_mold', label: 'Mold' },
];

export const NewMcadProjectModal: React.FC<NewMcadProjectModalProps> = ({
  isOpen,
  onClose,
  onSwitchToLoad,
  onCreated,
}) => {
  const createProject = useMcadStore((s) => s.createProject);
  const [projectName, setProjectName] = useState('');
  const [directory, setDirectory] = useState('');
  const [projectType, setProjectType] = useState<'enclosure' | 'mechanical' | 'assembly'>('enclosure');
  const [process, setProcess] = useState('fdm_3d_print');
  const [linkActivePcb, setLinkActivePcb] = useState(true);
  const [activePcbPath, setActivePcbPath] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useNativeOverlaySync(isOpen);

  useEffect(() => {
    if (!isOpen) return;
    const now = new Date();
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const stamp = `${months[now.getMonth()]}_${String(now.getDate()).padStart(2, '0')}_product`;
    const suggested = getActiveArcProjectNameSuggestion();
    setProjectName(suggested || stamp);
    setError(null);
    setIsCreating(false);

    const ecad = getActiveEcadPcbSummary();
    setActivePcbPath(ecad?.pcbPath || null);
    setLinkActivePcb(Boolean(ecad?.pcbPath));
    setProjectType(ecad?.pcbPath ? 'enclosure' : 'mechanical');

    void getDefaultMcadProjectsRoot().then((dir) => {
      if (dir) setDirectory(dir);
    });
    const timer = setTimeout(() => inputRef.current?.select(), 60);
    return () => clearTimeout(timer);
  }, [isOpen]);

  const sanitized = sanitizeMcadProjectName(projectName);

  const handlePickFolder = async () => {
    if (!isTauriRuntime()) return;
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        defaultPath: directory && !directory.startsWith('~') ? directory : undefined,
        title: 'Choose 3D Products Folder',
      });
      if (typeof picked === 'string' && picked.trim()) {
        setDirectory(picked);
        setDefaultMcadProjectsRoot(picked);
      }
    } catch {}
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!sanitized) {
      setError('Enter a valid project name.');
      return;
    }
    setIsCreating(true);
    setError(null);
    try {
      const created = await createProject({
        name: projectName.trim() || sanitized,
        directory: directory || undefined,
        projectType,
        process,
        material: process === 'cnc_aluminum' ? '6061-T6 Aluminum' : process === 'sla_resin' ? 'Tough Resin' : 'PETG',
        pcbPath: linkActivePcb && activePcbPath ? activePcbPath : undefined,
      });
      if (!created) {
        setError('Could not create 3D product project.');
        return;
      }
      onCreated?.(created.project_dir);
      onClose();
    } catch (err: any) {
      setError(err?.message || String(err));
    } finally {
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
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: SOTA_EXIT_FAST }}
            transition={SOTA_BACKDROP_TRANSITION}
            onClick={() => !isCreating && onClose()}
            className="fixed inset-0 z-[100040] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
          >
            <m.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 6, transition: SOTA_EXIT_FAST }}
              transition={SOTA_SPRING_MODAL}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[460px] rounded-2xl bg-panel overflow-hidden border-0 flex flex-col"
              style={{ boxShadow: '0 24px 64px rgba(0, 0, 0, 0.7)' }}
            >
              {/* Header */}
              <div className="flex items-center justify-between px-6 py-4 bg-card">
                <div className="flex items-center gap-2.5">
                  <span className="material-symbols-outlined text-[20px] text-primary">
                    deployed_code
                  </span>
                  <h2 className="text-sm font-semibold text-text-primary">New 3D Product</h2>
                </div>
                <button
                  type="button"
                  disabled={isCreating}
                  onClick={onClose}
                  className="p-1 rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-hover border-0 cursor-pointer transition-colors"
                >
                  <span className="material-symbols-outlined text-[18px]">close</span>
                </button>
              </div>

              {/* Body */}
              <div className="px-6 py-5">
                <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
                  {/* Project Name */}
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-medium text-text-secondary">
                      Project Name
                    </label>
                    <input
                      ref={inputRef}
                      type="text"
                      value={projectName}
                      disabled={isCreating}
                      onChange={(e) => {
                        setProjectName(e.target.value);
                        setError(null);
                      }}
                      placeholder="sensor_housing"
                      className="w-full h-10 px-3.5 rounded-xl bg-card text-xs font-medium text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-primary border-0"
                    />
                    {error && (
                      <div className="flex items-center gap-1.5 text-[11px] text-rose-400 pt-0.5">
                        <span className="material-symbols-outlined text-[14px]">error</span>
                        <span>{error}</span>
                      </div>
                    )}
                  </div>

                  {/* Storage Location */}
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
                          title={directory || '~/.arc/products'}
                        >
                          {directory || '~/.arc/products'}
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

                  {/* Product Type */}
                  <div className="flex items-center justify-between px-3 py-2 bg-card border-0 rounded-xl shadow-sm">
                    <span className="text-[11px] font-medium text-text-secondary">Type</span>
                    <div className="flex items-center gap-1">
                      {PROJECT_TYPES.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          disabled={isCreating}
                          onClick={() => setProjectType(t.id)}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors border-0 ${
                            projectType === t.id
                              ? 'bg-primary text-on-primary'
                              : 'bg-bg-hover text-text-secondary hover:text-text-primary'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Process & PCB Link */}
                  <div className="flex items-center justify-between px-3 py-2 bg-card border-0 rounded-xl shadow-sm gap-2">
                    <div className="flex items-center gap-1">
                      {PROCESSES.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          disabled={isCreating}
                          onClick={() => setProcess(p.id)}
                          className={`px-2 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors border-0 ${
                            process === p.id
                              ? 'bg-primary text-on-primary'
                              : 'bg-bg-hover text-text-secondary hover:text-text-primary'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    {activePcbPath && (
                      <label className="flex items-center gap-1.5 cursor-pointer select-none text-[11px] font-medium text-text-secondary hover:text-text-primary shrink-0">
                        <input
                          type="checkbox"
                          checked={linkActivePcb}
                          onChange={(e) => setLinkActivePcb(e.target.checked)}
                          disabled={isCreating}
                          className="accent-primary w-3.5 h-3.5 rounded cursor-pointer"
                        />
                        <span>Link PCB</span>
                      </label>
                    )}
                  </div>
                </form>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between px-6 py-4 bg-card shadow-card gap-3">
                {onSwitchToLoad ? (
                  <button
                    type="button"
                    disabled={isCreating}
                    onClick={() => {
                      onClose();
                      onSwitchToLoad();
                    }}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-semibold text-primary-bright bg-input hover:bg-bg-hover active:bg-bg-active transition-all cursor-pointer border-0"
                  >
                    <span className="material-symbols-outlined text-[15px]">folder_open</span>
                    <span>Load Existing</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isCreating}
                    onClick={onClose}
                    className="px-3.5 py-2 rounded-md text-xs font-medium text-text-secondary hover:text-text-primary bg-transparent hover:bg-bg-hover transition-all cursor-pointer border-0"
                  >
                    Cancel
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleSubmit()}
                  disabled={isCreating || !sanitized}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold bg-primary hover:bg-primary-hover active:bg-primary-active text-on-primary disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer border-0"
                >
                  {isCreating ? (
                    <>
                      <span className="material-symbols-outlined text-[16px] animate-spin">progress_activity</span>
                      <span>Creating...</span>
                    </>
                  ) : (
                    <>
                      <span>Create Project</span>
                      <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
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
