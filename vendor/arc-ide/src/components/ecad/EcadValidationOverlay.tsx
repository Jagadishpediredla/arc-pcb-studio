import React from "react";
import { useEcadStore } from "../../stores/ecadStore";
import { ValidationReportBody } from "./ValidationReportBody";

export const EcadValidationOverlay: React.FC<{
  validationModal?: "erc" | "drc" | null;
  kind?: "erc" | "drc" | null;
  isValidating?: "erc" | "drc" | null;
  onRerun?: () => void;
  onClose: () => void;
}> = ({ validationModal, kind, isValidating, onRerun, onClose }) => {
  const ercReport = useEcadStore((s) => s.ercReport);
  const drcReport = useEcadStore((s) => s.drcReport);

  const activeKind = validationModal ?? kind ?? null;
  if (!activeKind) return null;
  const report = activeKind === "erc" ? ercReport : drcReport;
  const label = activeKind === "erc" ? "ERC" : "DRC";
  const running = isValidating === activeKind;

  return (
    <div className="absolute top-12 right-3 z-30 w-[380px] rounded-2xl bg-panel shadow-[0_16px_40px_rgba(0,0,0,0.6)] overflow-hidden border-0 flex flex-col select-none">
      {/* Sleek Borderless Header */}
      <div className="flex items-center justify-between px-4 py-3 bg-panel border-0">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-[17px] text-text-primary">
            {activeKind === "erc" ? "fact_check" : "verified"}
          </span>
          <span className="text-[13px] font-semibold text-text-primary tracking-tight">
            {label}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {onRerun && (
            <button
              onClick={onRerun}
              disabled={running}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-elevated transition-colors border-0 cursor-pointer disabled:opacity-35"
              title={`Re-run ${label}`}
            >
              <span className={`material-symbols-outlined text-[15px] ${running ? "animate-spin" : ""}`}>
                refresh
              </span>
            </button>
          )}
          <button
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-elevated transition-colors border-0 cursor-pointer"
            title="Close"
          >
            <span className="material-symbols-outlined text-[16px]">
              close
            </span>
          </button>
        </div>
      </div>

      <div className="h-[1px] bg-white/[0.06] w-full" />

      {/* Validation Body */}
      <ValidationReportBody report={report} kind={label} isRunning={running} />
    </div>
  );
};
