import { readFileBinaryFast } from "../fs/binaryIpc";
/**
 * unifiedValidation.ts — Unified Schematic (ERC) & PCB (DRC) Validation Pipeline
 *
 * Merges official KiCad CLI reports with deterministic S-Expr AST/SAT linters,
 * subcircuit functional vector checks, electrical safety audits, supporting
 * passive research, and 7-stage PCB connectivity/clearance/DFM checks.
 * Strictly <= 500 lines. Zero mocks.
 */
import type { EcadValidationReport, EcadViolation } from '../../stores/ecadStore';
import { extractSchematicGeometryAndNets } from '../agents/specialists/pico/schematic/harness/sexpEngine';
import { lintKicadSchematicSExpr } from '../agents/specialists/pico/schematic/harness/kicadSchSExprLinter';
import { verifySubcircuitVectors } from '../agents/specialists/pico/schematic/harness/subcircuitVectorValidator';
import { runElectricalSafetyAudit } from '../agents/specialists/pico/schematic/harness/electricalSafetyAudit';
import { researchSupportingComponents } from '../agents/specialists/pico/schematic/harness/companionResearchEngine';
import { parseKiCadPcbSExpr } from './pcb/kicadSExprParser';
import { runKiCadSExprLinter } from './pcb/kicadSExprLinter';
import { runDeterministicPcbHarness } from './pcb/pcbHarnessEngine';
import { resolveDfmProfile } from './ecadDfmProfiles';

export interface UnifiedResearchGap {
  severity: string;
  category: string;
  reason: string;
}

export interface UnifiedValidationResult {
  report: EcadValidationReport;
  sourceSummary: {
    kicadCliCount: number;
    customCount: number;
    researchGapCount: number;
  };
  canAutoRepair: boolean;
  researchGaps: UnifiedResearchGap[];
}

function dedupeKey(v: EcadViolation): string {
  const it = v.items[0];
  const px = it?.pos_x !== null && it?.pos_x !== undefined ? Number(it.pos_x).toFixed(1) : '-';
  const py = it?.pos_y !== null && it?.pos_y !== undefined ? Number(it.pos_y).toFixed(1) : '-';
  const desc = v.description.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 48);
  return `${v.severity}:${v.rule_type}:${px}:${py}:${desc}`;
}

function normalizeEquivalentRule(rule: string): string {
  if (rule === 'LINT_012_COURTYARD_OBB_SAT' || rule === 'CHK_03_COURTYARD_OVERLAP') return 'COURTYARD';
  if (rule === 'LINT_015_UNROUTED_NETS' || rule === 'CHK_05_UNROUTED_NETS' || rule === 'unconnected_items') return 'UNROUTED';
  if (rule === 'LINT_011_SILK_OVER_PAD' || rule === 'CHK_06_SILK_OVER_PAD') return 'SILK_PAD';
  return rule;
}

function addUniqueViolation(
  out: EcadViolation[],
  seenKeys: Set<string>,
  seenGeo: Set<string>,
  v: EcadViolation
): boolean {
  const k = dedupeKey(v);
  if (seenKeys.has(k)) return false;
  const it = v.items[0];
  const eqRule = normalizeEquivalentRule(v.rule_type);
  const geoKey = it?.pos_x != null && it?.pos_y != null
    ? `${v.severity}:${eqRule}:${Number(it.pos_x).toFixed(1)}:${Number(it.pos_y).toFixed(1)}`
    : k;
  if (seenGeo.has(geoKey)) return false;
  seenKeys.add(k);
  seenGeo.add(geoKey);
  out.push(v);
  return true;
}

export function finalizeValidationReport(
  kind: 'erc' | 'drc',
  targetPath: string,
  violations: EcadViolation[],
  rawReportPath = ''
): EcadValidationReport {
  const rank = (s: string) => (s === 'error' ? 0 : s === 'warning' ? 1 : 2);
  const sorted = [...violations].sort((a, b) => rank(a.severity) - rank(b.severity));
  const exclusion_count = sorted.filter((v) => v.excluded).length;
  const error_count = sorted.filter((v) => !v.excluded && v.severity === 'error').length;
  const warning_count = sorted.filter((v) => !v.excluded && v.severity === 'warning').length;
  return {
    kind,
    target_path: targetPath,
    passed: error_count === 0,
    error_count,
    warning_count,
    exclusion_count,
    violations: sorted,
    raw_report_path: rawReportPath,
  };
}

export function runUnifiedSchematicValidation(
  rawSchText: string,
  schPath: string,
  baseCliReport?: EcadValidationReport | null
): UnifiedValidationResult {
  const violations: EcadViolation[] = [];
  const seenKeys = new Set<string>();
  const seenGeo = new Set<string>();
  let kicadCliCount = 0;

  for (const v of baseCliReport?.violations || []) {
    if (addUniqueViolation(violations, seenKeys, seenGeo, v)) kicadCliCount++;
  }

  const ast = extractSchematicGeometryAndNets(rawSchText);
  const lint = lintKicadSchematicSExpr(rawSchText);
  const vectors = verifySubcircuitVectors(ast);
  const safety = runElectricalSafetyAudit(ast);
  const research = researchSupportingComponents({}, ast);

  let customCount = 0;
  const pushSchVio = (rule_type: string, severity: 'error' | 'warning', message: string, ref?: string, x?: number, y?: number) => {
    const added = addUniqueViolation(violations, seenKeys, seenGeo, {
      severity,
      rule_type,
      description: message,
      excluded: false,
      items: [{ description: ref ? `${ref}: ${message}` : message, pos_x: x ?? null, pos_y: y ?? null, uuid: null }],
    });
    if (added) customCount++;
  };

  for (const d of lint.violations) pushSchVio(d.ruleId, d.severity === 'ERROR' ? 'error' : 'warning', d.message, d.ref, d.x, d.y);
  for (const d of vectors.violations) pushSchVio(d.ruleId, d.severity === 'ERROR' ? 'error' : 'warning', d.message, d.ref, d.x, d.y);
  for (const d of safety) pushSchVio(d.ruleId, d.severity === 'ERROR' ? 'error' : 'warning', d.message, d.ref, d.x, d.y);

  const researchGaps: UnifiedResearchGap[] = [];
  for (const gap of research.missingFromSchematic || []) {
    researchGaps.push({ severity: gap.severity, category: gap.category, reason: gap.reason });
    pushSchVio(`SCH_RESEARCH_${gap.category.toUpperCase()}`, 'warning', `${gap.reason} (Suggested: ${gap.recommendedPart.value})`);
  }

  const canAutoRepair = lint.violations.some((v) =>
    v.ruleId === 'SCH_LINT_001' || v.ruleId === 'SCH_LINT_006' || v.ruleId === 'SCH_LINT_007'
  );

  return {
    report: finalizeValidationReport('erc', schPath, violations, baseCliReport?.raw_report_path || ''),
    sourceSummary: { kicadCliCount, customCount, researchGapCount: researchGaps.length },
    canAutoRepair,
    researchGaps,
  };
}

export function runUnifiedPcbValidation(
  rawPcbText: string,
  pcbPath: string,
  baseCliReport?: EcadValidationReport | null,
  dfmProfileId?: string
): UnifiedValidationResult {
  const violations: EcadViolation[] = [];
  const seenKeys = new Set<string>();
  const seenGeo = new Set<string>();
  let kicadCliCount = 0;

  for (const v of baseCliReport?.violations || []) {
    if (addUniqueViolation(violations, seenKeys, seenGeo, v)) kicadCliCount++;
  }

  const fileName = pcbPath.split(/[\\/]/).pop() || 'board.kicad_pcb';
  const dfm = dfmProfileId ? resolveDfmProfile(dfmProfileId) : null;
  const board = parseKiCadPcbSExpr(rawPcbText, fileName);
  const lint = runKiCadSExprLinter(rawPcbText, fileName);
  const harness = runDeterministicPcbHarness(board, dfm?.minClearanceMm);

  let customCount = 0;
  const pushPcbVio = (rule_type: string, severity: 'error' | 'warning', description: string, detail: string, x?: number, y?: number) => {
    const added = addUniqueViolation(violations, seenKeys, seenGeo, {
      severity,
      rule_type,
      description,
      excluded: false,
      items: [{ description: detail, pos_x: x ?? null, pos_y: y ?? null, uuid: null }],
    });
    if (added) customCount++;
  };

  for (const v of harness.violations) {
    pushPcbVio(v.checkCode, v.severity, `${v.title} — ${v.description}`, `${v.affectedRefs.join(', ')}: ${v.remediation}`, v.x, v.y);
  }
  for (const d of lint.diagnostics) {
    if (d.severity === 'suggestion') continue;
    pushPcbVio(d.ruleId, d.severity, `${d.title} — ${d.message}`, d.astPath, d.x, d.y);
  }

  if (dfm) {
    for (const trk of board.tracks) {
      if (trk.width + 1e-4 < dfm.minTrackMm) {
        pushPcbVio('DFM_MIN_TRACK', 'error', `Track [${trk.netName}] width ${trk.width.toFixed(3)}mm < ${dfm.name} min ${dfm.minTrackMm}mm`, trk.netName, trk.points[0]?.x, trk.points[0]?.y);
      }
    }
    for (const via of board.vias) {
      const annular = (via.size - via.drill) / 2;
      if (via.drill + 1e-4 < dfm.minViaDrillMm || annular + 1e-4 < dfm.minAnnularRingMm) {
        pushPcbVio('DFM_VIA_LIMIT', 'error', `Via [${via.netName}] drill=${via.drill}mm annular=${annular.toFixed(3)}mm violates ${dfm.name}`, via.netName, via.x, via.y);
      }
    }
  }

  return {
    report: finalizeValidationReport('drc', pcbPath, violations, baseCliReport?.raw_report_path || ''),
    sourceSummary: { kicadCliCount, customCount, researchGapCount: 0 },
    canAutoRepair: false,
    researchGaps: [],
  };
}

export async function tryReadLocalEcadText(filePath?: string | null): Promise<string | null> {
  if (!filePath || typeof filePath !== 'string' || !filePath.trim()) return null;
  try {
    const isTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
    if (isTauri) {
      const { invoke } = await import('@tauri-apps/api/core');
      const bytes = await readFileBinaryFast(filePath);
      if (Array.isArray(bytes) && bytes.length > 0) {
        return new TextDecoder().decode(new Uint8Array(bytes));
      }
    }
  } catch {}
  return null;
}

export async function mergeUnifiedSchematicWithPath(
  schPath?: string | null,
  baseCliReport?: EcadValidationReport | null
): Promise<UnifiedValidationResult | null> {
  const raw = await tryReadLocalEcadText(schPath);
  if (!raw || !schPath) return null;
  return runUnifiedSchematicValidation(raw, schPath, baseCliReport);
}

export async function mergeUnifiedPcbWithPath(
  pcbPath?: string | null,
  baseCliReport?: EcadValidationReport | null,
  dfmProfileId?: string
): Promise<UnifiedValidationResult | null> {
  const raw = await tryReadLocalEcadText(pcbPath);
  if (!raw || !pcbPath) return null;
  return runUnifiedPcbValidation(raw, pcbPath, baseCliReport, dfmProfileId);
}
