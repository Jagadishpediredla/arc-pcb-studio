import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { toast } from 'sonner';
import { useEcadStore } from '@arc-ide/stores/ecadStore';
import {
  exportActiveViewAsImage,
  exportActiveViewAsPdf,
  exportBomSpreadsheet,
  exportGerberFabPackage,
  exportPcb3dModelFile,
  exportPcbSourceFile,
  exportSchematicHierarchyArchive,
} from '../services/studioEcadExport';

type ExportTaskId = 'image' | 'pdf' | 'sch_hierarchy' | 'pcb' | 'gerber' | 'model_3d' | 'bom';

interface ExportOption {
  id: ExportTaskId;
  label: string;
  badge: string;
  icon: string;
  accent: string;
  disabled: boolean;
}

export const StudioExportMenu: React.FC = React.memo(() => {
  const project = useEcadStore((s) => s.project);
  const activeTab = useEcadStore((s) => s.activeTab);
  const schematicSvgs = useEcadStore((s) => s.schematicSvgs);

  const [open, setOpen] = useState(false);
  const [busyTask, setBusyTask] = useState<ExportTaskId | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const sheetsCount = project?.sheets?.length || (project?.root_sch_path ? 1 : 0);
  const hasSch = Boolean(project?.root_sch_path || sheetsCount > 0);
  const hasPcb = Boolean(project?.pcb_path);

  const options: ExportOption[] = [
    {
      id: 'image',
      label: 'Export Image',
      badge: 'PNG',
      icon: 'image',
      accent: 'text-sky-400',
      disabled: !project,
    },
    {
      id: 'pdf',
      label: 'Export PDF',
      badge: 'PDF',
      icon: 'picture_as_pdf',
      accent: 'text-rose-400',
      disabled: !project,
    },
    {
      id: 'sch_hierarchy',
      label: 'Schematic Hierarchy',
      badge: sheetsCount > 1 ? `${sheetsCount} SCH` : 'ZIP',
      icon: 'account_tree',
      accent: 'text-amber-400',
      disabled: !hasSch,
    },
    {
      id: 'pcb',
      label: 'PCB File',
      badge: 'KICAD_PCB',
      icon: 'layers',
      accent: 'text-emerald-400',
      disabled: !hasPcb,
    },
    {
      id: 'gerber',
      label: 'Gerber Files',
      badge: 'ZIP',
      icon: 'inventory_2',
      accent: 'text-emerald-400',
      disabled: !hasPcb,
    },
    {
      id: 'model_3d',
      label: '3D Model',
      badge: 'GLB',
      icon: 'view_in_ar',
      accent: 'text-blue-400',
      disabled: !hasPcb,
    },
    {
      id: 'bom',
      label: 'Export BOM',
      badge: 'XLSX',
      icon: 'table_view',
      accent: 'text-slate-300',
      disabled: !project,
    },
  ];

  const runExport = async (taskId: ExportTaskId) => {
    if (!project || busyTask) return;
    setOpen(false);
    setBusyTask(taskId);
    try {
      switch (taskId) {
        case 'image': {
          const name = await exportActiveViewAsImage(project, activeTab, schematicSvgs || []);
          toast.success(`Exported ${name}`);
          break;
        }
        case 'pdf': {
          const name = await exportActiveViewAsPdf(project, activeTab, schematicSvgs || []);
          toast.success(`Exported ${name}`);
          break;
        }
        case 'sch_hierarchy': {
          const res = await exportSchematicHierarchyArchive(project);
          toast.success(`Exported ${res.fileName} (${res.sheetCount} sheets)`);
          break;
        }
        case 'pcb': {
          const name = await exportPcbSourceFile(project);
          toast.success(`Exported ${name}`);
          break;
        }
        case 'gerber': {
          const res = await exportGerberFabPackage(project);
          toast.success(`Exported ${res.zip_file_name} (${res.gerber_file_count} Gerber/Drill files)`);
          break;
        }
        case 'model_3d': {
          const name = await exportPcb3dModelFile(project);
          toast.success(`Exported ${name}`);
          break;
        }
        case 'bom': {
          const res = await exportBomSpreadsheet(project);
          toast.success(`Exported ${res.fileName} (${res.rowCount} lines)`);
          break;
        }
      }
    } catch (err: any) {
      toast.error(`Export failed: ${err?.message || String(err)}`);
    } finally {
      setBusyTask(null);
    }
  };

  return (
    <div ref={containerRef} className="relative flex items-center select-none">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={!project}
        title="Export Circuit Files"
        aria-label="Export"
        aria-expanded={open}
        data-studio-export-btn="true"
        className={`h-7 px-2.5 rounded-[8px] flex items-center gap-1.5 text-[11.5px] font-medium cursor-pointer border-0 outline-none transition-colors disabled:opacity-35 ${
          open || busyTask
            ? 'bg-[#222834] text-white'
            : 'bg-[#1D2330] hover:bg-[#252D3D] text-[#E2E8F0] hover:text-white'
        }`}
      >
        <span
          className={`material-symbols-outlined text-[14px] leading-none ${
            busyTask ? 'animate-spin text-emerald-400' : 'text-[#94A3B8]'
          }`}
        >
          {busyTask ? 'progress_activity' : 'download'}
        </span>
        <span>Export</span>
        <span className="material-symbols-outlined text-[13px] leading-none opacity-75">
          expand_more
        </span>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.14, ease: 'easeOut' }}
            data-studio-export-menu="true"
            className="absolute right-0 top-9 z-[100050] w-60 rounded-[12px] bg-[#161B24] p-1.5 flex flex-col gap-0.5 border-0 select-none"
            style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)' }}
          >
            {options.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={item.disabled || Boolean(busyTask)}
                onClick={() => void runExport(item.id)}
                data-export-option={item.id}
                className="h-8 px-2.5 rounded-[8px] text-left text-[12px] text-[#E2E8F0] hover:text-white hover:bg-[#222834] flex items-center justify-between cursor-pointer border-0 bg-transparent disabled:opacity-35 transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`material-symbols-outlined text-[15px] leading-none ${item.accent}`}>
                    {item.icon}
                  </span>
                  <span className="font-medium truncate">{item.label}</span>
                </div>
                <span className="font-mono text-[9.5px] text-[#94A3B8] shrink-0">
                  {item.badge}
                </span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

StudioExportMenu.displayName = 'StudioExportMenu';
