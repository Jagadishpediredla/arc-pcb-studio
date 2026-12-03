import React, { useEffect, useState } from 'react';
import { useMcadStore } from '../../stores/mcadStore';
import type { ActiveEcadPcbSummary } from './mcadEcadBridge';

const STAGE_LABELS: Record<string, { step: number; label: string }> = {
  stage_1_requirements_pcb: { step: 1, label: 'Spec & PCB' },
  stage_2_modular_architecture: { step: 2, label: 'Architecture' },
  stage_3_incremental_build_drc: { step: 3, label: 'Build & DRC' },
  stage_4_visual_verification: { step: 4, label: 'Visual QA' },
  stage_5_verified_export: { step: 5, label: 'Export' },
};

export interface McadProjectTabPanelProps {
  ecadSummary?: ActiveEcadPcbSummary | null;
  onDesignEnclosure?: () => void;
}

export const McadProjectTabPanel: React.FC<McadProjectTabPanelProps> = ({
  ecadSummary,
  onDesignEnclosure,
}) => {
  const activeProject = useMcadStore((s) => s.activeProject);
  const projects = useMcadStore((s) => s.projects);
  const loading = useMcadStore((s) => s.loading);
  const building = useMcadStore((s) => s.building);
  const lastError = useMcadStore((s) => s.lastError);
  const refreshProjects = useMcadStore((s) => s.refreshProjects);
  const createProject = useMcadStore((s) => s.createProject);
  const openProject = useMcadStore((s) => s.openProject);
  const linkActivePcb = useMcadStore((s) => s.linkActivePcb);
  const createCheckpoint = useMcadStore((s) => s.createCheckpoint);
  const restoreCheckpoint = useMcadStore((s) => s.restoreCheckpoint);
  const approveCurrentStage = useMcadStore((s) => s.approveCurrentStage);
  const rebuildActiveProject = useMcadStore((s) => s.rebuildActiveProject);

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newProcess, setNewProcess] = useState<'fdm_3d_print' | 'sla_resin' | 'cnc_aluminum' | 'injection_mold'>('fdm_3d_print');
  const [showList, setShowList] = useState(false);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const created = await createProject({
      name: trimmed,
      process: newProcess,
      pcb_path: ecadSummary?.hasPcb ? ecadSummary.pcbPath : null,
    });
    if (created) {
      setNewName('');
      setCreating(false);
      setShowList(false);
    }
  };

  const stageInfo = STAGE_LABELS[activeProject?.stage_state?.current_stage || 'stage_1_requirements_pcb'] || {
    step: 1,
    label: 'Spec & PCB',
  };

  return (
    <div className="flex-1 overflow-y-auto px-2.5 py-2.5 flex flex-col gap-2.5 select-none">
      {/* Top Action Row: New / Switch Project */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            setCreating((v) => !v);
            setShowList(false);
          }}
          className="flex-1 h-7 px-2.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer border-0 transition-colors"
        >
          <span className="material-symbols-outlined text-[14px]">add</span>
          <span>New Project</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setShowList((v) => !v);
            setCreating(false);
            void refreshProjects();
          }}
          className="flex-1 h-7 px-2.5 rounded-lg bg-elevated hover:bg-[#262E3D] text-[#E2E8F0] text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer border-0 transition-colors"
        >
          <span className="material-symbols-outlined text-[14px]">folder_open</span>
          <span>Load ({projects.length})</span>
        </button>
      </div>

      {/* Inline Create Project Form */}
      {creating && (
        <div
          className="rounded-xl bg-panel p-2.5 flex flex-col gap-2"
          style={{ boxShadow: '0 6px 18px rgba(0,0,0,0.35)' }}
        >
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void handleCreate()}
            placeholder="Project name..."
            autoFocus
            className="w-full h-7 px-2.5 rounded-lg bg-card text-[11px] text-white placeholder-[#64748B] focus:outline-none border-0"
          />
          <div className="grid grid-cols-2 gap-1">
            {(
              [
                ['fdm_3d_print', 'FDM Print'],
                ['sla_resin', 'SLA Resin'],
                ['cnc_aluminum', 'CNC Metal'],
                ['injection_mold', 'Mold'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setNewProcess(id)}
                className={`h-6 rounded-md text-[10px] font-medium cursor-pointer border-0 ${
                  newProcess === id ? 'bg-[#2563EB] text-white' : 'bg-card text-text-secondary hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={loading || !newName.trim()}
            onClick={() => void handleCreate()}
            className="h-7 rounded-lg bg-[#2563EB] disabled:opacity-40 text-white text-[11px] font-semibold cursor-pointer border-0"
          >
            {loading ? 'Creating...' : 'Create Project'}
          </button>
        </div>
      )}

      {/* Load Existing Projects List */}
      {showList && (
        <div
          className="rounded-xl bg-panel p-2 flex flex-col gap-1"
          style={{ boxShadow: '0 6px 18px rgba(0,0,0,0.35)' }}
        >
          {projects.length === 0 ? (
            <div className="py-4 text-center text-[11px] text-text-secondary">No saved projects</div>
          ) : (
            projects.map((p) => (
              <button
                key={p.project_dir}
                type="button"
                onClick={() => {
                  setShowList(false);
                  void openProject(p.project_dir);
                }}
                className={`w-full px-2.5 py-2 rounded-lg text-left flex items-center justify-between gap-2 cursor-pointer border-0 transition-colors ${
                  activeProject?.project_dir === p.project_dir
                    ? 'bg-elevated text-white'
                    : 'bg-card text-[#CBD5E1] hover:bg-elevated'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold truncate">{p.name}</div>
                  <div className="text-[9px] text-text-secondary font-mono">
                    {p.component_count} parts · {p.material || 'PLA'}
                  </div>
                </div>
                {p.has_pcb && (
                  <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 shrink-0">
                    PCB
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      )}

      {lastError && (
        <div className="rounded-xl bg-rose-950/80 px-2.5 py-2 text-[10px] text-rose-200">
          {lastError}
        </div>
      )}

      {/* Active Project Workspace Card */}
      {activeProject ? (
        <>
          {/* Header & Stage Progress */}
          <div className="rounded-xl bg-panel p-2.5 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-white truncate">{activeProject.name}</span>
              <span className="text-[10px] font-mono text-sky-400 shrink-0">
                Stage {stageInfo.step}/5
              </span>
            </div>
            <div className="flex items-center gap-1">
              {[1, 2, 3, 4, 5].map((n) => (
                <div
                  key={n}
                  className={`h-1 flex-1 rounded-full ${
                    n <= stageInfo.step ? 'bg-[#2563EB]' : 'bg-[#262E3D]'
                  }`}
                />
              ))}
            </div>
            <div className="flex items-center justify-between gap-2 text-[10px] text-text-secondary">
              <span>{stageInfo.label}</span>
              <span className="font-mono">{activeProject.material}</span>
            </div>
            {activeProject.stage_state?.awaiting_user_approval && (
              <button
                type="button"
                onClick={() => void approveCurrentStage()}
                className="h-7 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer border-0"
              >
                <span className="material-symbols-outlined text-[14px]">check_circle</span>
                <span>Approve Stage</span>
              </button>
            )}
          </div>

          {/* Linked PCB Summary */}
          <div className="rounded-xl bg-panel p-2.5 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-text-secondary">
                PCB Link
              </span>
              {ecadSummary?.hasPcb && ecadSummary.pcbPath && (
                <button
                  type="button"
                  onClick={() => void linkActivePcb(ecadSummary.pcbPath!)}
                  className="h-5 px-2 rounded bg-elevated hover:bg-[#262E3D] text-[10px] text-sky-300 cursor-pointer border-0"
                >
                  Sync PCB
                </button>
              )}
            </div>
            {activeProject.pcb_summary?.board_mm ? (
              <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                <div className="bg-card rounded-lg px-2 py-1.5">
                  <div className="text-[9px] text-text-secondary">Board</div>
                  <div className="text-white font-mono">
                    {activeProject.pcb_summary.board_mm[0]}×{activeProject.pcb_summary.board_mm[1]}
                  </div>
                </div>
                <div className="bg-card rounded-lg px-2 py-1.5">
                  <div className="text-[9px] text-text-secondary">Holes</div>
                  <div className="text-white font-mono">{activeProject.pcb_summary.mounting_hole_count}</div>
                </div>
                <div className="bg-card rounded-lg px-2 py-1.5">
                  <div className="text-[9px] text-text-secondary">Ports</div>
                  <div className="text-white font-mono">{activeProject.pcb_summary.port_count}</div>
                </div>
              </div>
            ) : (
              <div className="text-[10px] text-text-secondary">No PCB linked</div>
            )}
          </div>

          {/* Modular Components List */}
          <div className="rounded-xl bg-panel p-2.5 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-text-secondary">
                Components ({activeProject.components.length})
              </span>
              <button
                type="button"
                disabled={building || activeProject.components.length === 0}
                onClick={() => void rebuildActiveProject()}
                className="h-5 px-2 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-[10px] text-white font-medium cursor-pointer border-0 flex items-center gap-1"
              >
                <span className={`material-symbols-outlined text-[12px] ${building ? 'animate-spin' : ''}`}>
                  {building ? 'progress_activity' : 'play_arrow'}
                </span>
                <span>{building ? 'Building' : 'Build'}</span>
              </button>
            </div>
            {activeProject.components.length === 0 ? (
              <div className="text-[10px] text-text-secondary py-1">No components yet</div>
            ) : (
              <div className="flex flex-col gap-1">
                {activeProject.components.map((c) => (
                  <div
                    key={c.id}
                    className="h-7 px-2 rounded-lg bg-card flex items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          c.dirty ? 'bg-amber-400' : c.valid === false ? 'bg-rose-400' : 'bg-emerald-400'
                        }`}
                      />
                      <span className="text-[#E2E8F0] truncate">{c.name}</span>
                    </div>
                    <span className="text-[9px] font-mono text-text-secondary shrink-0">{c.operation}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Checkpoints */}
          <div className="rounded-xl bg-panel p-2.5 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-text-secondary">
                Checkpoints ({activeProject.checkpoints.length})
              </span>
              <button
                type="button"
                onClick={() => void createCheckpoint('manual')}
                className="h-5 px-2 rounded bg-elevated hover:bg-[#262E3D] text-[10px] text-[#CBD5E1] cursor-pointer border-0"
              >
                Save
              </button>
            </div>
            {activeProject.checkpoints.length === 0 ? (
              <div className="text-[10px] text-text-secondary">No checkpoints yet</div>
            ) : (
              <div className="flex flex-col gap-1 max-h-32 overflow-y-auto">
                {[...activeProject.checkpoints].reverse().slice(0, 6).map((cp) => (
                  <div
                    key={cp.id}
                    className="h-7 px-2 rounded-lg bg-card flex items-center justify-between gap-2 text-[10px]"
                  >
                    <span className="text-[#CBD5E1] truncate font-mono">{cp.label}</span>
                    <button
                      type="button"
                      onClick={() => void restoreCheckpoint(cp.id)}
                      className="text-[9px] text-sky-400 hover:text-white cursor-pointer border-0 bg-transparent shrink-0"
                    >
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="rounded-xl bg-panel p-3 flex flex-col gap-2 items-center text-center">
          <span className="material-symbols-outlined text-[24px] text-text-secondary">inventory_2</span>
          <span className="text-[11px] font-medium text-[#CBD5E1]">No Active Project</span>
          {onDesignEnclosure && ecadSummary?.hasPcb && (
            <button
              type="button"
              onClick={onDesignEnclosure}
              className="h-7 px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-semibold cursor-pointer border-0"
            >
              Design PCB Enclosure
            </button>
          )}
        </div>
      )}
    </div>
  );
};
