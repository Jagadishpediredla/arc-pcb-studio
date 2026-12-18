import { getStoredAuthToken } from "./rtdbCommon";
import {
  baseName,
  isIgnoredArchiveEntry,
  parseGerberDimensionsMm,
  parseKicadPcbMeta,
  parseZipCentralDirectory,
  readZipEntryText
} from "./pcbArchiveParser";

export const MAX_PCB_UPLOAD_BYTES = 30 * 1024 * 1024;
export const MAX_PCB_PROXY_UPLOAD_BYTES = MAX_PCB_UPLOAD_BYTES;
export const MAX_PCB_DIRECT_UPLOAD_BYTES = MAX_PCB_UPLOAD_BYTES;

export interface PcbProductionCheckItem {
  key: "copper" | "outline" | "soldermask" | "drill" | "silkscreen" | "assembly";
  label: string;
  required: boolean;
  present: boolean;
  detail: string;
  matchedFiles: string[];
}

export interface PcbInspectionResult {
  fileName: string;
  sizeBytes: number;
  includedFiles: string[];
  gerberCount: number;
  detectedLayers: number;
  widthMm?: number;
  heightMm?: number;
  detectedThicknessMm?: number;
  componentCount?: number;
  format: "gerber_zip" | "kicad_pcb" | "single_file" | "unknown";
  checks: PcbProductionCheckItem[];
  productionReady: boolean;
  missingRequired: string[];
  isValid: boolean;
  warning?: string;
}

export interface PendingArcPcbHandoff {
  boardName: string;
  fileName: string;
  bytes: Uint8Array;
  fileSizeBytes: number;
  layers: number;
  widthMm: number;
  heightMm: number;
  componentCount: number;
  includedFiles: string[];
  createdAt: number;
}

const HANDOFF_SESSION_KEY = "arc_pending_pcb_service_meta_v1";

export function setPendingArcPcbHandoff(payload: PendingArcPcbHandoff): void {
  if (typeof window !== "undefined") {
    (window as any).__arcPendingPcbServiceOrder__ = payload;
  }
  try {
    sessionStorage.setItem(
      HANDOFF_SESSION_KEY,
      JSON.stringify({
        boardName: payload.boardName,
        fileName: payload.fileName,
        fileSizeBytes: payload.fileSizeBytes,
        layers: payload.layers,
        widthMm: payload.widthMm,
        heightMm: payload.heightMm,
        componentCount: payload.componentCount,
        includedFiles: payload.includedFiles.slice(0, 32),
        createdAt: payload.createdAt
      })
    );
  } catch {}
}

export function consumePendingArcPcbHandoff(): PendingArcPcbHandoff | null {
  if (typeof window === "undefined") return null;
  const mem = (window as any).__arcPendingPcbServiceOrder__ as PendingArcPcbHandoff | undefined;
  if (mem && mem.bytes && mem.bytes.byteLength > 0) {
    delete (window as any).__arcPendingPcbServiceOrder__;
    try {
      sessionStorage.removeItem(HANDOFF_SESSION_KEY);
    } catch {}
    return mem;
  }
  return null;
}

export function ensureRazorpaySdkLoaded(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") return resolve(false);
    if (typeof (window as any).Razorpay !== "undefined") return resolve(true);
    const existing = document.querySelector('script[src*="checkout.razorpay.com"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(true), { once: true });
      existing.addEventListener("error", () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

export function buildPcbAuthHeaders(uid?: string, token?: string, email?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const tok = token || getStoredAuthToken();
  if (tok) headers["Authorization"] = `Bearer ${tok}`;
  if (uid) {
    headers["X-Tenant-UserId"] = uid;
    headers["X-User-ID"] = uid;
  }
  if (email) headers["X-User-Email"] = email;
  return headers;
}

function classifyGerberFiles(files: string[]) {
  const candidates = files.filter(
    (f) => !/\.(zip|pdf|svg|png|jpg|jpeg|md|step|stp|wrl|glb|xlsx)$/i.test(f)
  );
  const gerberExt = /\.(gbr|ger|gtl|gbl|gts|gbs|gto|gbo|gm1|gm2|gko|gml|gtp|gbp|g2l|g3l|g4l|g1|g2|g3|g4|drl|xln|exc)$/i;
  const gerberCount = candidates.filter((f) => gerberExt.test(f)).length;

  const copperFiles = candidates.filter((f) => {
    const b = baseName(f);
    return (
      /(^|[-_.\s])(f_cu|b_cu|f\.cu|b\.cu|in\d+[_.]cu|top_?copper|bottom_?copper|copper_?top|copper_?bottom|toplayer|bottomlayer)([-_.\s]|$)/i.test(b) ||
      /\.(gtl|gbl|g[1-8]l|gl[1-8]|g[1-6]|cmp|sol)$/i.test(b)
    );
  });
  const outlineFiles = candidates.filter((f) => {
    const b = baseName(f);
    return /(edge[_.\s-]?cuts|board[_.\s-]?outline|outline|profile|mechanical|mill)/i.test(b) || /\.(gm1|gko|gml|bor)$/i.test(b);
  });
  const maskFiles = candidates.filter((f) => {
    const b = baseName(f);
    return /(f_mask|b_mask|f\.mask|b\.mask|solder[_.\s-]?mask|topmask|bottommask|mask_top|mask_bottom)/i.test(b) || /\.(gts|gbs|stc|sts)$/i.test(b);
  });
  const drillFiles = candidates.filter((f) => {
    const b = baseName(f);
    return /\.(drl|xln|exc|drd)$/i.test(b) || (/(pth|npth|drill|excellon)/i.test(b) && /\.(txt|gbr|drl|xln)$/i.test(b));
  });
  const silkFiles = candidates.filter((f) => {
    const b = baseName(f);
    return /(f_silk|b_silk|f\.silk|b\.silk|silkscreen|legend|topsilk|bottomsilk)/i.test(b) || /\.(gto|gbo|plc|pls)$/i.test(b);
  });
  const assemblyFiles = files.filter((f) => {
    const b = baseName(f);
    return /(bom|cpl|pos|pick[_-]?and[_-]?place|pnp|centroid|f_paste|b_paste)/i.test(b) || /\.(gtp|gbp)$/i.test(b);
  });

  const innerSet = new Set<string>();
  let hasTop = false;
  let hasBottom = false;
  for (const cf of copperFiles) {
    const b = baseName(cf).toLowerCase();
    if (/(f_cu|f\.cu|\.gtl$|top_?copper|copper_?top|toplayer|\.cmp$)/.test(b)) hasTop = true;
    else if (/(b_cu|b\.cu|\.gbl$|bottom_?copper|copper_?bottom|bottomlayer|\.sol$)/.test(b)) hasBottom = true;
    else {
      const m = b.match(/(in\d+|g\d+l|gl\d+|g\d+)/);
      innerSet.add(m ? m[1] : b);
    }
  }
  const rawCopperCount = (hasTop ? 1 : 0) + (hasBottom ? 1 : 0) + innerSet.size;
  const detectedLayers =
    rawCopperCount >= 8 ? 8 : rawCopperCount >= 6 ? 6 : rawCopperCount >= 4 ? 4 : rawCopperCount === 1 ? 1 : 2;
  const fmtNames = (arr: string[]) => arr.slice(0, 3).map(baseName).join(", ");

  const checks: PcbProductionCheckItem[] = [
    { key: "copper", label: "Copper Layers", required: true, present: copperFiles.length > 0, detail: copperFiles.length > 0 ? `${detectedLayers}L (${fmtNames(copperFiles)})` : "Missing F_Cu / B_Cu Gerbers", matchedFiles: copperFiles.map(baseName) },
    { key: "outline", label: "Board Outline", required: true, present: outlineFiles.length > 0, detail: outlineFiles.length > 0 ? fmtNames(outlineFiles) : "Missing Edge_Cuts / .gm1", matchedFiles: outlineFiles.map(baseName) },
    { key: "soldermask", label: "Solder Mask", required: true, present: maskFiles.length > 0, detail: maskFiles.length > 0 ? fmtNames(maskFiles) : "Missing F_Mask / B_Mask", matchedFiles: maskFiles.map(baseName) },
    { key: "drill", label: "Drill Data", required: true, present: drillFiles.length > 0, detail: drillFiles.length > 0 ? fmtNames(drillFiles) : "Missing Excellon .drl", matchedFiles: drillFiles.map(baseName) },
    { key: "silkscreen", label: "Silkscreen", required: false, present: silkFiles.length > 0, detail: silkFiles.length > 0 ? fmtNames(silkFiles) : "Optional", matchedFiles: silkFiles.map(baseName) }
  ];
  if (assemblyFiles.length > 0) {
    checks.push({ key: "assembly", label: "BOM / Placement", required: false, present: true, detail: fmtNames(assemblyFiles), matchedFiles: assemblyFiles.map(baseName) });
  }
  const missingRequired = checks.filter((c) => c.required && !c.present).map((c) => c.label);
  return { detectedLayers, gerberCount, checks, productionReady: missingRequired.length === 0, missingRequired };
}

function buildKicadInspection(fileName: string, sizeBytes: number, snippet: string): PcbInspectionResult {
  const m = parseKicadPcbMeta(snippet);
  const checks: PcbProductionCheckItem[] = [
    { key: "copper", label: "Copper Layers", required: true, present: m.validHeader && m.copperLabels.length > 0, detail: m.copperLabels.length > 0 ? `${m.detectedLayers}L (${m.copperLabels.join(", ")})` : "No copper layers found", matchedFiles: [fileName] },
    { key: "outline", label: "Board Outline", required: true, present: m.validHeader && m.hasOutline, detail: m.widthMm && m.heightMm ? `Edge.Cuts (${m.widthMm} × ${m.heightMm} mm)` : m.hasOutline ? "Edge.Cuts detected" : "Missing Edge.Cuts outline", matchedFiles: m.hasOutline ? [fileName] : [] },
    { key: "soldermask", label: "Solder Mask", required: true, present: m.validHeader && (m.hasMask || m.copperLabels.length > 0), detail: m.hasMask ? "F.Mask, B.Mask defined" : "Standard mask layers", matchedFiles: [fileName] },
    { key: "drill", label: "Drill & Via Data", required: true, present: m.validHeader && m.hasDrill, detail: m.hasDrill ? "Vias & drills embedded" : "No drill or pad definitions found", matchedFiles: m.hasDrill ? [fileName] : [] },
    { key: "silkscreen", label: "Silkscreen", required: false, present: m.validHeader && m.hasSilk, detail: m.hasSilk ? "F.Silkscreen / B.Silkscreen" : "Optional", matchedFiles: m.hasSilk ? [fileName] : [] }
  ];
  const missingRequired = checks.filter((c) => c.required && !c.present).map((c) => c.label);
  return {
    fileName, sizeBytes, includedFiles: [fileName], gerberCount: 1,
    detectedLayers: m.detectedLayers, widthMm: m.widthMm, heightMm: m.heightMm,
    detectedThicknessMm: m.detectedThicknessMm, componentCount: m.componentCount,
    format: "kicad_pcb", checks,
    productionReady: m.validHeader && missingRequired.length === 0,
    missingRequired: m.validHeader ? missingRequired : ["Valid .kicad_pcb file"],
    isValid: m.validHeader,
    warning: m.validHeader ? undefined : "File is not a valid KiCad PCB (.kicad_pcb)"
  };
}

export function inspectPcbBytes(fileName: string, bytes: Uint8Array): PcbInspectionResult {
  const lower = fileName.toLowerCase();
  if (bytes.byteLength === 0) {
    return { fileName, sizeBytes: 0, includedFiles: [], gerberCount: 0, detectedLayers: 2, format: "unknown", checks: [], productionReady: false, missingRequired: ["Valid PCB file"], isValid: false, warning: "Uploaded file is empty" };
  }
  if (lower.endsWith(".zip")) {
    if (bytes.byteLength < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
      return { fileName, sizeBytes: bytes.byteLength, includedFiles: [], gerberCount: 0, detectedLayers: 2, format: "gerber_zip", checks: [], productionReady: false, missingRequired: ["Valid ZIP archive"], isValid: false, warning: "Invalid ZIP header" };
    }
    const entries = parseZipCentralDirectory(bytes);
    const includedFiles = entries.map((e) => e.name);
    const c = classifyGerberFiles(includedFiles);
    return {
      fileName, sizeBytes: bytes.byteLength, includedFiles,
      gerberCount: c.gerberCount, detectedLayers: c.detectedLayers,
      format: "gerber_zip", checks: c.checks, productionReady: c.productionReady,
      missingRequired: c.missingRequired, isValid: true,
      warning: c.productionReady ? undefined : `Missing required files: ${c.missingRequired.join(", ")}`
    };
  }
  if (lower.endsWith(".kicad_pcb")) {
    const snippet = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.byteLength, 2 * 1024 * 1024)));
    return buildKicadInspection(fileName, bytes.byteLength, snippet);
  }
  const c = classifyGerberFiles([fileName]);
  return {
    fileName, sizeBytes: bytes.byteLength, includedFiles: [fileName],
    gerberCount: c.gerberCount, detectedLayers: c.detectedLayers,
    format: "single_file", checks: c.checks, productionReady: false,
    missingRequired: c.missingRequired, isValid: bytes.byteLength > 0,
    warning: "Upload a complete Gerber .zip archive or .kicad_pcb file."
  };
}

export async function inspectPcbBytesAsync(fileName: string, bytes: Uint8Array): Promise<PcbInspectionResult> {
  const base = inspectPcbBytes(fileName, bytes);
  if (!base.isValid || base.format !== "gerber_zip") return base;
  const entries = parseZipCentralDirectory(bytes);

  const kicadEntry = entries.find((e) => e.name.toLowerCase().endsWith(".kicad_pcb"));
  if (!base.productionReady && kicadEntry) {
    const kicadText = await readZipEntryText(bytes, kicadEntry, 4 * 1024 * 1024);
    if (kicadText) {
      const kRes = buildKicadInspection(baseName(kicadEntry.name), bytes.byteLength, kicadText);
      kRes.fileName = fileName;
      kRes.includedFiles = entries.map((e) => e.name);
      return kRes;
    }
  }

  const outlineEntry = entries.find((e) => {
    const b = baseName(e.name);
    return !/\.(zip|pdf|svg|png)$/i.test(b) && (/(edge[_.\s-]?cuts|board[_.\s-]?outline|outline|profile)/i.test(b) || /\.(gm1|gko|gml)$/i.test(b));
  });
  if (outlineEntry) {
    const gbrText = await readZipEntryText(bytes, outlineEntry);
    const dims = gbrText ? parseGerberDimensionsMm(gbrText) : null;
    if (dims) {
      base.widthMm = dims.widthMm;
      base.heightMm = dims.heightMm;
      const outlineCheck = base.checks.find((c) => c.key === "outline");
      if (outlineCheck) outlineCheck.detail = `${baseName(outlineEntry.name)} (${dims.widthMm} × ${dims.heightMm} mm)`;
    }
  }
  return base;
}

export async function inspectPcbFile(file: File): Promise<PcbInspectionResult> {
  if (file.size <= MAX_PCB_UPLOAD_BYTES) {
    const buf = await file.arrayBuffer();
    return inspectPcbBytesAsync(file.name, new Uint8Array(buf));
  }
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".zip") && (head.length < 2 || head[0] !== 0x50 || head[1] !== 0x4b)) {
    return { fileName: file.name, sizeBytes: file.size, includedFiles: [], gerberCount: 0, detectedLayers: 2, format: "gerber_zip", checks: [], productionReady: false, missingRequired: ["Valid ZIP archive"], isValid: false, warning: "Invalid ZIP header" };
  }
  if (lower.endsWith(".kicad_pcb")) {
    const snippetBuf = await file.slice(0, 2 * 1024 * 1024).arrayBuffer();
    const text = new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(snippetBuf));
    return buildKicadInspection(file.name, file.size, text);
  }
  return {
    fileName: file.name, sizeBytes: file.size, includedFiles: [file.name], gerberCount: 0, detectedLayers: 2,
    format: "unknown", checks: [], productionReady: false, missingRequired: ["File under 30 MB"], isValid: false,
    warning: "PCB package exceeds 30 MB Arc Cloud upload limit."
  };
}
