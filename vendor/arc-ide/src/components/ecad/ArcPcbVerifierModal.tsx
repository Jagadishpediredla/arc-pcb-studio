import { readFileBinaryFast } from "../../services/fs/binaryIpc";
import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  ShieldCheck,
  CheckCircle2,
  RefreshCw,
  X,
  Crosshair,
} from "lucide-react";
import { useEcadStore } from "../../stores/ecadStore";
import { parseKiCadPcbSExpr } from "../../services/ecad/pcb/kicadSExprParser";
import { runDeterministicPcbHarness, type HarnessAuditResult } from "../../services/ecad/pcb/pcbHarnessEngine";
import { runKiCadSExprLinter, type SExprLintReport } from "../../services/ecad/pcb/kicadSExprLinter";
import type { KiCadBoardData } from "../../services/ecad/pcb/types";

interface ArcPcbVerifierModalProps {
  open?: boolean;
  isOpen?: boolean;
  onClose: () => void;
  activePcbPath?: string | null;
  projectName?: string;
}

interface UnifiedAuditIssue {
  id: string;
  severity: "error" | "warning";
  code: string;
  message: string;
  location?: string;
  refName?: string;
  x?: number;
  y?: number;
}

export const ArcPcbVerifierModal: React.FC<ArcPcbVerifierModalProps> = ({
  open,
  isOpen,
  onClose,
  activePcbPath: propPcbPath,
  projectName,
}) => {
  const storePcbPath = useEcadStore((s) => s.project?.pcb_path ?? null);
  const drcReport = useEcadStore((s) => s.drcReport);
  const netParityReport = useEcadStore((s) => s.netParityReport);
  const isAuditingPcb = useEcadStore((s) => s.isAuditingPcb);
  const runUnifiedAudit = useEcadStore((s) => s.runUnifiedAudit);
  const setActiveTab = useEcadStore((s) => s.setActiveTab);
  const selectRef = useEcadStore((s) => s.selectRef);
  const updateViewportMeta = useEcadStore((s) => s.updateViewportMeta);

  const resolvedPcbPath = propPcbPath ?? storePcbPath;
  const visible = Boolean(open ?? isOpen);

  const [board, setBoard] = useState<KiCadBoardData | null>(null);
  const [harness, setHarness] = useState<HarnessAuditResult | null>(null);
  const [sexprReport, setSexprReport] = useState<SExprLintReport | null>(null);
  const [localLoading, setLocalLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "error" | "warning">("all");

  const evaluateActiveWorkspacePcb = useCallback(async () => {
    if (!resolvedPcbPath) {
      setBoard(null);
      setHarness(null);
      setSexprReport(null);
      setErrorMsg("No active PCB loaded.");
      return;
    }
    setLocalLoading(true);
    setErrorMsg(null);
    try {
      const bytes = await readFileBinaryFast(resolvedPcbPath);
      const rawContent = new TextDecoder().decode(new Uint8Array(bytes));
      const fileName = resolvedPcbPath.split(/[\\/]/).pop() || "board.kicad_pcb";
      const parsed = parseKiCadPcbSExpr(rawContent, fileName);
      setBoard(parsed);
      setHarness(runDeterministicPcbHarness(parsed));
      setSexprReport(runKiCadSExprLinter(rawContent, fileName));
      void runUnifiedAudit({ silent: true });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLocalLoading(false);
    }
  }, [resolvedPcbPath, runUnifiedAudit]);

  useEffect(() => {
    if (visible) {
      void evaluateActiveWorkspacePcb();
    }
  }, [visible, evaluateActiveWorkspacePcb]);

  const unifiedIssues = useMemo<UnifiedAuditIssue[]>(() => {
    const out: UnifiedAuditIssue[] = [];
    const seen = new Set<string>();
    const pushUnique = (item: UnifiedAuditIssue) => {
      const key = `${item.severity}|${item.code}|${item.message.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(item);
    };

    for (let i = 0; i < (drcReport?.violations?.length ?? 0); i++) {
      const v = drcReport!.violations[i];
      const first = v.items?.[0];
      const refMatch = (first?.description || v.description).match(/\b([A-Z]+\d+)\b/);
      const loc =
        typeof first?.pos_x === "number" && typeof first?.pos_y === "number"
          ? `${first.pos_x.toFixed(1)}, ${first.pos_y.toFixed(1)} mm`
          : undefined;
      pushUnique({
        id: `drc-${i}`,
        severity: v.severity === "error" ? "error" : "warning",
        code: (v.rule_type || "DRC").toUpperCase(),
        message: v.description,
        location: loc,
        refName: refMatch?.[1],
        x: first?.pos_x,
        y: first?.pos_y,
      });
    }

    for (const net of netParityReport?.unrouted_pcb_nets ?? []) {
      pushUnique({
        id: `parity-unr-${net}`,
        severity: "error",
        code: "UNROUTED",
        message: `Unrouted net ${net}`,
      });
    }

    for (const ref of netParityReport?.missing_on_pcb ?? []) {
      pushUnique({
        id: `parity-miss-${ref}`,
        severity: "error",
        code: "MISSING_PART",
        message: `Missing footprint ${ref}`,
        refName: ref,
      });
    }

    for (const m of netParityReport?.pin_mismatches ?? []) {
      pushUnique({
        id: `parity-pin-${m.reference}-${m.pin}`,
        severity: "error",
        code: "NET_MISMATCH",
        message: `${m.reference}.${m.pin}: expected ${m.schematic_net}, got ${m.pcb_net}`,
        refName: m.reference,
      });
    }

    if (!drcReport && harness?.violations) {
      for (const hv of harness.violations) {
        pushUnique({
          id: `h-${hv.id}`,
          severity: hv.severity === "error" ? "error" : "warning",
          code: hv.checkCode,
          message: hv.title,
          location: typeof hv.x === "number" && typeof hv.y === "number" ? `${hv.x.toFixed(1)}, ${hv.y.toFixed(1)} mm` : undefined,
          refName: hv.affectedRefs?.[0],
          x: hv.x,
          y: hv.y,
        });
      }
    }

    if (!drcReport) for (const d of sexprReport?.diagnostics ?? []) {
      if (d.severity === "suggestion") continue;
      pushUnique({
        id: `sexpr-${d.ruleId}-${d.line}`,
        severity: d.severity === "error" ? "error" : "warning",
        code: d.ruleId || "STRUCTURAL",
        message: d.message || d.title,
        location: d.x !== undefined && d.y !== undefined ? `${d.x.toFixed(1)}, ${d.y.toFixed(1)} mm` : undefined,
        x: d.x,
        y: d.y,
      });
    }

    return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1));
  }, [drcReport, netParityReport, harness, sexprReport]);

  const filteredIssues = useMemo(() => {
    if (filter === "all") return unifiedIssues;
    return unifiedIssues.filter((i) => i.severity === filter);
  }, [unifiedIssues, filter]);

  const handleFocus = (issue: UnifiedAuditIssue) => {
    setActiveTab("pcb_2d");
    if (issue.refName) selectRef(issue.refName);
    if (typeof issue.x === "number" && typeof issue.y === "number") {
      updateViewportMeta({ pcb2dCenterX: issue.x, pcb2dCenterY: issue.y });
    }
    onClose();
  };

  if (!visible) return null;

  const loading = localLoading || isAuditingPcb;
  const fileName = resolvedPcbPath?.split(/[\\/]/).pop() || projectName || "board.kicad_pcb";
  const errorCount = unifiedIssues.filter((i) => i.severity === "error").length;
  const warningCount = unifiedIssues.filter((i) => i.severity === "warning").length;
  const isPassed = errorCount === 0;
  const score = Math.max(0, 100 - errorCount * 4 - Math.min(20, Math.floor(warningCount / 5)));

  const matchedPins = netParityReport?.summary?.matched_pins ?? 0;
  const totalPins = netParityReport?.summary?.total_schematic_pins ?? 0;
  const boardW = typeof board?.widthMm === "number" ? board.widthMm.toFixed(0) : "—";
  const boardH = typeof board?.heightMm === "number" ? board.heightMm.toFixed(0) : "—";
  const layerCount = board?.layerCount ?? 2;
  const fpCount = board?.footprints?.length ?? 0;
  const viaCount = board?.vias?.length ?? 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 select-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[82vh] flex flex-col rounded-[14px] bg-[#12151D] text-white shadow-[0_24px_64px_rgba(0,0,0,0.85)] border-0 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 bg-[#161B24] border-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShieldCheck className={`w-4 h-4 shrink-0 ${isPassed ? "text-emerald-400" : "text-red-400"}`} />
            <h2 className="text-sm font-semibold text-white shrink-0">PCB Audit</h2>
            <span className="px-2 py-0.5 rounded-[8px] bg-[#1E2430] text-[11px] font-mono text-slate-300 truncate">
              {fileName}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void evaluateActiveWorkspacePcb()}
              disabled={loading}
              className="h-7 px-3 rounded-[8px] bg-[#222834] hover:bg-[#2B3344] text-xs font-medium text-slate-200 flex items-center gap-1.5 border-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              {loading ? "Checking" : "Re-Verify"}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="w-7 h-7 rounded-[8px] bg-[#222834] hover:bg-[#2B3344] text-slate-400 hover:text-white flex items-center justify-center border-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="px-4 py-3 rounded-[12px] bg-[#181D26] text-xs text-red-400 shadow-[0_6px_18px_rgba(0,0,0,0.4)]">
              {errorMsg}
            </div>
          )}

          {/* Compact 4-Card Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-[12px] bg-[#161B24] shadow-[0_6px_20px_rgba(0,0,0,0.4)]">
              <div className="text-[11px] text-slate-400 font-medium">Score</div>
              <div className={`mt-1 text-xl font-bold tabular-nums ${isPassed ? "text-emerald-400" : "text-red-400"}`}>
                {score}/100
              </div>
            </div>

            <div className="p-3.5 rounded-[12px] bg-[#161B24] shadow-[0_6px_20px_rgba(0,0,0,0.4)]">
              <div className="text-[11px] text-slate-400 font-medium">Issues</div>
              <div className="mt-1 flex items-center gap-2 text-sm font-semibold tabular-nums">
                <span className={errorCount > 0 ? "text-red-400" : "text-emerald-400"}>
                  {errorCount} Errors
                </span>
                <span className="text-slate-600">·</span>
                <span className={warningCount > 0 ? "text-amber-400" : "text-slate-300"}>
                  {warningCount} Warn
                </span>
              </div>
            </div>

            <div className="p-3.5 rounded-[12px] bg-[#161B24] shadow-[0_6px_20px_rgba(0,0,0,0.4)]">
              <div className="text-[11px] text-slate-400 font-medium">Net Parity</div>
              <div className="mt-1 text-sm font-semibold text-white tabular-nums">
                {totalPins > 0 ? `${matchedPins}/${totalPins} Pins` : "Synced"}
              </div>
            </div>

            <div className="p-3.5 rounded-[12px] bg-[#161B24] shadow-[0_6px_20px_rgba(0,0,0,0.4)]">
              <div className="text-[11px] text-slate-400 font-medium">Board</div>
              <div className="mt-1 text-sm font-semibold text-white tabular-nums">
                {boardW}×{boardH}mm · {layerCount}L
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">
                {fpCount} Parts · {viaCount} Vias
              </div>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-300">
              Checks ({unifiedIssues.length})
            </span>
            <div className="flex items-center gap-1.5">
              {(["all", "error", "warning"] as const).map((tab) => {
                const count =
                  tab === "all" ? unifiedIssues.length : tab === "error" ? errorCount : warningCount;
                const active = filter === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setFilter(tab)}
                    className={`h-7 px-2.5 rounded-[8px] text-xs font-medium border-0 cursor-pointer transition-colors ${
                      active
                        ? "bg-[#2563EB] text-white"
                        : "bg-[#161B24] text-slate-400 hover:text-white"
                    }`}
                  >
                    {tab === "all" ? "All" : tab === "error" ? "Errors" : "Warnings"} ({count})
                  </button>
                );
              })}
            </div>
          </div>

          {/* Unified Issue List or Clean Pass Card */}
          {filteredIssues.length === 0 ? (
            <div className="px-4 py-8 rounded-[12px] bg-[#161B24] shadow-[0_6px_20px_rgba(0,0,0,0.4)] flex flex-col items-center justify-center gap-2 text-center">
              <CheckCircle2 className="w-6 h-6 text-emerald-400" />
              <div className="text-sm font-semibold text-white">All Checks Passed</div>
              <div className="text-xs text-slate-400">
                0 errors · 0 warnings · 100% connected
              </div>
            </div>
          ) : (
            <div className="space-y-2 max-h-[38vh] overflow-y-auto pr-1">
              {filteredIssues.map((issue) => (
                <div
                  key={issue.id}
                  className="px-3.5 py-2.5 rounded-[12px] bg-[#161B24] shadow-[0_4px_14px_rgba(0,0,0,0.35)] flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex items-start gap-2.5">
                    <span
                      className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${
                        issue.severity === "error" ? "bg-red-400" : "bg-amber-400"
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-mono font-semibold text-slate-200">
                          {issue.code}
                        </span>
                        {issue.location && (
                          <span className="text-[11px] font-mono text-slate-500">
                            {issue.location}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-300 truncate">{issue.message}</div>
                    </div>
                  </div>
                  {(issue.refName || typeof issue.x === "number") && (
                    <button
                      type="button"
                      onClick={() => handleFocus(issue)}
                      className="h-7 px-2.5 rounded-[8px] bg-[#222834] hover:bg-[#2B3344] text-[11px] font-medium text-slate-200 flex items-center gap-1 shrink-0 border-0 cursor-pointer"
                    >
                      <Crosshair className="w-3 h-3" />
                      Focus
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
