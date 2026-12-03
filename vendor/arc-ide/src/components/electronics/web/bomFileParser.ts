import * as XLSX from "xlsx";
import Papa from "papaparse";

export interface ParsedBomRow {
  part_name: string;
  qty: number;
  designator?: string;
  mpn?: string;
  notes?: string;
  raw_row?: Record<string, string>;
}

export interface ParsedBomDocument {
  fileName: string;
  fileType: string;
  detectedColumns: string[];
  items: ParsedBomRow[];
  rawText: string;
}

const NAME_HEADERS = [
  "part_name", "part name", "part", "component", "item", "description", "desc",
  "title", "name", "product", "value", "comment", "device", "libpart", "module"
];
const QTY_HEADERS = ["qty", "quantity", "count", "pcs", "units", "amount", "qnty"];
const DESIGNATOR_HEADERS = ["designator", "designators", "ref", "refs", "reference", "refdes"];
const MPN_HEADERS = ["mpn", "manufacturer part", "part number", "sku", "lcsc", "footprint", "package"];
const NOTE_HEADERS = ["notes", "note", "remarks", "comment", "spec", "specs", "category", "supplier", "vendor"];

function normKey(k: any): string {
  return String(k || "").trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

function findColumn(headers: string[], candidates: string[]): string | null {
  const normPairs = headers.map((h) => ({ raw: h, norm: normKey(h) }));
  for (const cand of candidates) {
    const exact = normPairs.find((p) => p.norm === cand);
    if (exact) return exact.raw;
  }
  for (const cand of candidates) {
    const partial = normPairs.find((p) => p.norm.includes(cand));
    if (partial) return partial.raw;
  }
  return null;
}

function parseQtyValue(val: any): number {
  if (typeof val === "number" && Number.isFinite(val)) return Math.max(1, Math.round(val));
  const m = String(val || "").match(/\d+/);
  return m ? Math.max(1, parseInt(m[0], 10)) : 1;
}

function rowsToParsedItems(rows: Record<string, any>[]): { items: ParsedBomRow[]; columns: string[] } {
  if (!Array.isArray(rows) || rows.length === 0) return { items: [], columns: [] };
  const colSet = new Set<string>();
  rows.forEach((r) => Object.keys(r || {}).forEach((k) => {
    const clean = String(k || "").trim();
    if (clean && !clean.startsWith("__EMPTY")) colSet.add(clean);
  }));
  const columns = Array.from(colSet);
  const nameCol = findColumn(columns, NAME_HEADERS) || columns[0];
  const mpnCol = findColumn(columns, MPN_HEADERS);
  const qtyCol = findColumn(columns, QTY_HEADERS);
  const desCol = findColumn(columns, DESIGNATOR_HEADERS);
  const noteCol = findColumn(columns, NOTE_HEADERS);

  const items: ParsedBomRow[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rawName = String(row[nameCol] ?? "").trim();
    const mpnVal = mpnCol && mpnCol !== nameCol ? String(row[mpnCol] ?? "").trim() : "";
    const partName = rawName || mpnVal;
    if (!partName) continue;
    const lowerName = partName.toLowerCase();
    if (lowerName === "total" || lowerName === "subtotal" || lowerName === "grand total") continue;

    const rawRow: Record<string, string> = {};
    for (const k of Object.keys(row)) {
      const v = String(row[k] ?? "").trim();
      if (v) rawRow[k] = v;
    }

    const qty = qtyCol ? parseQtyValue(row[qtyCol]) : 1;
    const designator = desCol && desCol !== nameCol ? String(row[desCol] ?? "").trim() : undefined;
    const notes = noteCol && noteCol !== nameCol ? String(row[noteCol] ?? "").trim() : undefined;

    items.push({
      part_name: partName,
      qty,
      ...(designator ? { designator } : {}),
      ...(mpnVal ? { mpn: mpnVal } : {}),
      ...(notes ? { notes } : {}),
      raw_row: rawRow,
    });
  }
  return { items, columns };
}

function matrixToObjects(matrix: any[][]): Record<string, any>[] {
  const nonEmpty = matrix.filter((r) => Array.isArray(r) && r.some((c) => String(c ?? "").trim() !== ""));
  if (nonEmpty.length === 0) return [];
  let headerIdx = 0;
  let bestScore = -1;
  const maxScan = Math.min(10, nonEmpty.length);
  for (let i = 0; i < maxScan; i++) {
    const row = nonEmpty[i];
    const cells = row.map((c) => normKey(c)).filter(Boolean);
    let score = cells.length >= 2 ? 1 : 0;
    for (const c of cells) {
      if (NAME_HEADERS.some((h) => c.includes(h))) score += 3;
      if (QTY_HEADERS.some((h) => c.includes(h))) score += 3;
      if (DESIGNATOR_HEADERS.some((h) => c.includes(h)) || MPN_HEADERS.some((h) => c.includes(h))) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      headerIdx = i;
    }
  }
  const headerRow = nonEmpty[headerIdx].map((h, idx) => String(h ?? "").trim() || `Col_${idx + 1}`);
  const dataRows = nonEmpty.slice(headerIdx + 1);
  if (bestScore <= 1 && dataRows.length === 0) {
    return nonEmpty.map((r) => ({ part_name: String(r[0] ?? "").trim(), qty: parseQtyValue(r[1]) }));
  }
  return dataRows.map((r) => {
    const obj: Record<string, any> = {};
    headerRow.forEach((h, idx) => {
      if (r[idx] !== undefined && String(r[idx]).trim() !== "") {
        obj[h] = r[idx];
      }
    });
    return obj;
  });
}

export function parseRawBomText(text: string, fileName = "pasted_bom.txt"): ParsedBomDocument {
  const trimmed = String(text || "").trim();
  if (!trimmed) {
    return { fileName, fileType: "text", detectedColumns: [], items: [], rawText: "" };
  }

  // Try JSON first if starts with [ or {
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const arr = Array.isArray(parsed)
        ? parsed
        : (parsed?.items || parsed?.bom || parsed?.components || parsed?.parts || []);
      if (Array.isArray(arr) && arr.length > 0) {
        const { items, columns } = rowsToParsedItems(arr);
        return { fileName, fileType: "json", detectedColumns: columns, items, rawText: trimmed };
      }
    } catch {}
  }

  // Try CSV / TSV if multi-column delimited
  const firstLine = trimmed.split(/\r?\n/)[0] || "";
  if ((firstLine.includes(",") || firstLine.includes("\t") || firstLine.includes(";")) && trimmed.includes("\n")) {
    const papaRes = Papa.parse<Record<string, any>>(trimmed, {
      header: true,
      skipEmptyLines: true,
      dynamicTyping: true,
    });
    if (papaRes.data && papaRes.data.length > 0 && (papaRes.meta?.fields?.length || 0) >= 2) {
      const { items, columns } = rowsToParsedItems(papaRes.data);
      if (items.length > 0) {
        return { fileName, fileType: "csv", detectedColumns: columns, items, rawText: trimmed };
      }
    }
  }

  // Free-form text / markdown lines / bullets / pipe tables
  const items: ParsedBomRow[] = [];
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (/^\|?[\s:-]+\|/.test(line)) continue;
    const clean = line.replace(/^[-*•]\s+/, "").trim();
    if (!clean) continue;

    if (clean.includes("|")) {
      const cells = clean.split("|").map((c) => c.trim()).filter(Boolean);
      if (cells.length >= 2 && !NAME_HEADERS.includes(normKey(cells[0]))) {
        const qtyCell = cells.find((c) => /^\d+$/.test(c));
        const partCell = cells.find((c) => c !== qtyCell) || cells[0];
        if (partCell) {
          items.push({ part_name: partCell, qty: qtyCell ? parseQtyValue(qtyCell) : 1 });
        }
        continue;
      }
    }

    const prefixMatch = clean.match(/^(\d+)\s*[xX*]\s+(.+)$/);
    if (prefixMatch) {
      items.push({ part_name: prefixMatch[2].trim(), qty: parseQtyValue(prefixMatch[1]) });
      continue;
    }
    const suffixMatch = clean.match(/^(.+?)(?:\s*[xX*]\s*|\s+qty[:\s]+|\s*\(qty[:\s]*)(\d+)\)?$/i);
    if (suffixMatch) {
      items.push({ part_name: suffixMatch[1].trim(), qty: parseQtyValue(suffixMatch[2]) });
      continue;
    }
    items.push({ part_name: clean, qty: 1 });
  }

  return { fileName, fileType: "text", detectedColumns: ["part_name", "qty"], items, rawText: trimmed };
}

export async function parseBomFile(file: File): Promise<ParsedBomDocument> {
  const name = file.name || "bom_upload";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "txt";

  if (ext === "xlsx" || ext === "xls" || ext === "ods") {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: "array" });
    let bestItems: ParsedBomRow[] = [];
    let bestCols: string[] = [];
    const sheetSnapshots: string[] = [];

    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      if (!sheet) continue;
      const matrix = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: "" });
      const objs = matrixToObjects(matrix);
      const { items, columns } = rowsToParsedItems(objs);
      const csvSnap = XLSX.utils.sheet_to_csv(sheet).trim();
      if (csvSnap) sheetSnapshots.push(`# Sheet: ${sheetName}\n${csvSnap}`);
      if (items.length > bestItems.length) {
        bestItems = items;
        bestCols = columns;
      }
    }

    return {
      fileName: name,
      fileType: ext,
      detectedColumns: bestCols,
      items: bestItems,
      rawText: sheetSnapshots.join("\n\n"),
    };
  }

  const text = await file.text();
  if (ext === "csv" || ext === "tsv") {
    const papaRes = Papa.parse<Record<string, any>>(text, {
      header: true,
      skipEmptyLines: true,
      dynamicTyping: true,
    });
    if (papaRes.data && papaRes.data.length > 0) {
      const { items, columns } = rowsToParsedItems(papaRes.data);
      if (items.length > 0) {
        return { fileName: name, fileType: ext, detectedColumns: columns, items, rawText: text };
      }
    }
  }

  const parsed = parseRawBomText(text, name);
  return { ...parsed, fileName: name, fileType: ext || parsed.fileType };
}
