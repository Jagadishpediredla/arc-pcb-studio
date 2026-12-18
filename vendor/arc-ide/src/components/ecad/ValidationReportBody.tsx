import React, { useState } from "react";
import type { EcadValidationReport, EcadViolation } from "../../stores/ecad/ecadTypes";
import { useEcadStore } from "../../stores/ecadStore";
import { autoRepairSchematicSExpr } from "../../services/agents/specialists/pico/schematic/harness/autoRepairAndRsi";
import { invoke } from "@tauri-apps/api/core";

export const ValidationReportBody: React.FC<{
  report: EcadValidationReport | null;
  kind: string;
  isRunning?: boolean;
}> = ({ report, kind, isRunning }) => {
  const [filter, setFilter] = useState<"all" | "error" | "warning">("all");
  const [repairing, setRepairing] = useState(false);
  const [repairMessage, setRepairMessage] = useState<string | null>(null);

  const selectRef = useEcadStore((s) => s.selectRef);
  const setActiveTab = useEcadStore((s) => s.setActiveTab);
  const updateViewportMeta = useEcadStore((s) => s.updateViewportMeta);
  const project = useEcadStore((s) => s.project);
  const activeSheetIndex = useEcadStore((s) => s.activeSheetIndex);
  const runErc = useEcadStore((s) => s.runErc);
  const renderSchematic = useEcadStore((s) => s.renderSchematic);

  const normalizedKind = kind.toUpperCase();
  const activeSchPath = project?.sheets?.[activeSheetIndex] || project?.root_sch_path || null;

  if (isRunning && !report) {
    return (
      <div className="p-6 flex flex-col items-center justify-center gap-2 text-center bg-panel">
        <span className="material-symbols-outlined text-[22px] text-primary animate-spin">
          progress_activity
        </span>
        <span className="text-[12px] text-text-secondary">Running {normalizedKind}...</span>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="p-6 text-center text-[12px] text-text-tertiary bg-panel">
        No {normalizedKind} report
      </div>
    );
  }

  const activeViolations = report.violations.filter((v) => !v.excluded);
  const filteredViolations = activeViolations.filter((v) => {
    if (filter === "error") return v.severity === "error";
    if (filter === "warning") return v.severity !== "error";
    return true;
  });

  const handleFocusViolation = (v: EcadViolation) => {
    const firstItem = v.items[0];
    const refMatch = (firstItem?.description || v.description).match(/\b([A-Z]+\d+)\b/);
    if (normalizedKind === "ERC") {
      setActiveTab("schematic");
      if (refMatch?.[1]) {
        selectRef(refMatch[1]);
      }
      if (typeof firstItem?.pos_x === "number" && typeof firstItem?.pos_y === "number") {
        updateViewportMeta({
          schematicCenterX: firstItem.pos_x,
          schematicCenterY: firstItem.pos_y,
        });
      }
    } else {
      setActiveTab("pcb_2d");
      if (refMatch?.[1]) {
        selectRef(refMatch[1]);
      }
      if (typeof firstItem?.pos_x === "number" && typeof firstItem?.pos_y === "number") {
        updateViewportMeta({
          pcb2dCenterX: firstItem.pos_x,
          pcb2dCenterY: firstItem.pos_y,
        });
      }
    }
  };

  const handleAutoRepair = async () => {
    if (normalizedKind !== "ERC" || !activeSchPath) return;
    setRepairing(true);
    setRepairMessage(null);
    try {
      const raw = await invoke<string>("read_file_text", { path: activeSchPath });
      const res = autoRepairSchematicSExpr(raw);
      if (res.appliedFixes.length > 0 && res.accepted) {
        await invoke("write_file_text", { path: activeSchPath, content: res.repairedSexpText });
        await renderSchematic(true);
        await runErc();
        setRepairMessage(`Repaired ${res.appliedFixes.length} issue(s)`);
      } else {
        setRepairMessage("No auto-repairs required");
      }
    } catch (err) {
      setRepairMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setRepairing(false);
    }
  };

  return (
    <div className="flex flex-col bg-panel">
      {/* Status Bar & Filter Chips */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-panel border-0">
        <div className="flex items-center gap-2">
          <span
            className={`material-symbols-outlined text-[16px] ${
              report.passed ? "text-accent-emerald" : "text-accent-rose"
            }`}
          >
            {report.passed ? "check_circle" : "error"}
          </span>
          <span className="text-[12px] font-semibold text-text-primary">
            {report.passed ? "Passed" : `${activeViolations.length} Issues`}
          </span>
        </div>

        {/* Borderless Filter Chips */}
        <div className="flex items-center gap-0.5 bg-elevated p-0.5 rounded-lg border-0">
          <button
            type="button"
            onClick={() => setFilter("all")}
            className={`h-6 px-2.5 rounded-md text-[11px] font-medium transition-colors border-0 cursor-pointer ${
              filter === "all"
                ? "bg-panel text-text-primary shadow-sm"
                : "text-text-tertiary hover:text-text-secondary"
            }`}
          >
            All
          </button>
          <button
            type="button"
            onClick={() => setFilter("error")}
            className={`h-6 px-2.5 rounded-md text-[11px] font-medium transition-colors border-0 cursor-pointer flex items-center gap-1 ${
              filter === "error"
                ? "bg-panel text-accent-rose shadow-sm"
                : "text-text-tertiary hover:text-accent-rose"
            }`}
          >
            <span className="font-semibold">{report.error_count}</span>
          </button>
          <button
            type="button"
            onClick={() => setFilter("warning")}
            className={`h-6 px-2.5 rounded-md text-[11px] font-medium transition-colors border-0 cursor-pointer flex items-center gap-1 ${
              filter === "warning"
                ? "bg-panel text-accent-amber shadow-sm"
                : "text-text-tertiary hover:text-accent-amber"
            }`}
          >
            <span className="font-semibold">{report.warning_count}</span>
          </button>
        </div>
      </div>

      {/* Auto Repair Option */}
      {normalizedKind === "ERC" && report.error_count > 0 && (
        <div className="flex items-center justify-between px-4 py-2 bg-elevated/40 border-0">
          <span className="text-[11px] text-text-secondary truncate">
            {repairMessage ?? "Auto-repair"}
          </span>
          <button
            type="button"
            onClick={() => void handleAutoRepair()}
            disabled={repairing}
            className="flex items-center gap-1.5 h-6 px-2.5 rounded-md bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-medium border-0 transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[13px]">
              build
            </span>
            <span>{repairing ? "Repairing..." : "Repair"}</span>
          </button>
        </div>
      )}

      {/* Violations List */}
      <div className="overflow-y-auto p-3 space-y-2 max-h-[340px]">
        {filteredViolations.length === 0 ? (
          <div className="p-4 text-center text-[12px] text-text-tertiary">
            No issues found
          </div>
        ) : (
          filteredViolations.slice(0, 120).map((v, idx) => (
            <div
              key={idx}
              onClick={() => handleFocusViolation(v)}
              className="p-3 rounded-xl bg-elevated hover:bg-elevated-hover cursor-pointer text-[11px] space-y-1.5 transition-colors border-0 group shadow-sm"
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`font-semibold uppercase tracking-wider text-[10px] ${
                    v.severity === "error" ? "text-accent-rose" : "text-accent-amber"
                  }`}
                >
                  {v.rule_type}
                </span>
                <span className="flex items-center gap-1 text-[10px] text-text-tertiary group-hover:text-text-primary transition-colors">
                  <span className="material-symbols-outlined text-[13px]">
                    my_location
                  </span>
                  Focus
                </span>
              </div>
              <div className="text-text-primary text-[12px] font-medium leading-snug">
                {v.description}
              </div>
              {v.items.length > 0 && (
                <div className="text-[11px] text-text-secondary pl-2 border-l border-white/[0.08] space-y-0.5">
                  {v.items.slice(0, 4).map((it, i) => (
                    <div key={i} className="truncate">
                      {it.description}
                      {typeof it.pos_x === "number" && typeof it.pos_y === "number"
                        ? ` (${it.pos_x.toFixed(2)}, ${it.pos_y.toFixed(2)} mm)`
                        : ""}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
