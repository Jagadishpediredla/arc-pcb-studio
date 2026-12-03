export interface ZipEntryRecord {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface KicadParsedMeta {
  validHeader: boolean;
  detectedLayers: number;
  copperLabels: string[];
  detectedThicknessMm: number;
  widthMm?: number;
  heightMm?: number;
  hasOutline: boolean;
  hasMask: boolean;
  hasSilk: boolean;
  hasDrill: boolean;
  componentCount: number;
}

export function baseName(entryPath: string): string {
  const norm = entryPath.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function isIgnoredArchiveEntry(entryPath: string): boolean {
  const norm = entryPath.replace(/\\/g, "/");
  return (
    !norm ||
    norm.endsWith("/") ||
    norm.startsWith("__MACOSX/") ||
    norm.includes("/__MACOSX/") ||
    baseName(norm).startsWith(".")
  );
}

export function parseZipCentralDirectory(bytes: Uint8Array): ZipEntryRecord[] {
  if (bytes.byteLength < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocdOffset = -1;
  const minSearch = Math.max(0, bytes.byteLength - 65557);
  for (let i = bytes.byteLength - 22; i >= minSearch; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return [];
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const entries: ZipEntryRecord[] = [];
  let ptr = cdOffset;
  const limit = Math.min(bytes.byteLength, cdOffset + cdSize);
  while (ptr + 46 <= limit) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const compressionMethod = view.getUint16(ptr + 10, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const uncompressedSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);
    const nameStart = ptr + 46;
    if (nameStart + nameLen <= bytes.byteLength) {
      const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
      if (!isIgnoredArchiveEntry(name)) {
        entries.push({ name, compressionMethod, compressedSize, uncompressedSize, localHeaderOffset });
      }
    }
    ptr = nameStart + nameLen + extraLen + commentLen;
  }
  return entries;
}

export async function readZipEntryText(
  bytes: Uint8Array,
  entry: ZipEntryRecord,
  maxBytes = 2 * 1024 * 1024
): Promise<string | null> {
  if (entry.compressedSize <= 0 || entry.uncompressedSize > maxBytes) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lh = entry.localHeaderOffset;
  if (lh + 30 > bytes.byteLength || view.getUint32(lh, true) !== 0x04034b50) return null;
  const fnameLen = view.getUint16(lh + 26, true);
  const extraLen = view.getUint16(lh + 28, true);
  const dataStart = lh + 30 + fnameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.byteLength) return null;
  const raw = bytes.subarray(dataStart, dataEnd);

  if (entry.compressionMethod === 0) {
    return new TextDecoder("utf-8", { fatal: false }).decode(raw);
  }
  if (entry.compressionMethod === 8 && typeof DecompressionStream !== "undefined") {
    try {
      const ds = new DecompressionStream("deflate-raw");
      const copy = new Uint8Array(raw.byteLength);
      copy.set(raw);
      const stream = new Blob([copy]).stream().pipeThrough(ds);
      const buf = await new Response(stream).arrayBuffer();
      return new TextDecoder("utf-8", { fatal: false }).decode(buf);
    } catch {
      return null;
    }
  }
  return null;
}

export function parseGerberDimensionsMm(gerberText: string): { widthMm: number; heightMm: number } | null {
  if (!gerberText) return null;
  const isInch = /%MOIN\*%/i.test(gerberText);
  const unitMul = isInch ? 25.4 : 1.0;

  let xDec = 6;
  let yDec = 6;
  const fsMatch = gerberText.match(/%FS[LT][AI]X(\d)(\d)Y(\d)(\d)\*%/i);
  if (fsMatch) {
    xDec = parseInt(fsMatch[2], 10) || 6;
    yDec = parseInt(fsMatch[4], 10) || 6;
  }
  const xDiv = Math.pow(10, xDec);
  const yDiv = Math.pow(10, yDec);

  let curX: number | null = null;
  let curY: number | null = null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let points = 0;

  for (const rawCmd of gerberText.split("*")) {
    const cmd = rawCmd.trim();
    if (!cmd || cmd.startsWith("%") || cmd.startsWith("G04")) continue;
    if (!/D0[123]$/.test(cmd)) continue;
    const xm = cmd.match(/X([+-]?\d+)/);
    const ym = cmd.match(/Y([+-]?\d+)/);
    if (xm) curX = (parseInt(xm[1], 10) / xDiv) * unitMul;
    if (ym) curY = (parseInt(ym[1], 10) / yDiv) * unitMul;
    if (curX !== null && curY !== null) {
      if (curX < minX) minX = curX;
      if (curX > maxX) maxX = curX;
      if (curY < minY) minY = curY;
      if (curY > maxY) maxY = curY;
      points++;
    }
  }

  if (points < 2 || !isFinite(minX) || !isFinite(minY)) return null;
  const w = Math.round((maxX - minX) * 10) / 10;
  const h = Math.round((maxY - minY) * 10) / 10;
  if (w >= 5 && w <= 500 && h >= 5 && h <= 500) {
    return { widthMm: w, heightMm: h };
  }
  return null;
}

export function parseKicadPcbMeta(snippet: string): KicadParsedMeta {
  const validHeader = /\(kicad_pcb\b/.test(snippet);
  const innerMatches = new Set(snippet.match(/In\d+\.Cu/g) || []);
  const hasTop = /"F\.Cu"|F\.Cu/.test(snippet);
  const hasBottom = /"B\.Cu"|B\.Cu/.test(snippet);
  const rawCopper = (hasTop ? 1 : 0) + (hasBottom ? 1 : 0) + innerMatches.size;
  let detectedLayers = 2;
  if (rawCopper >= 8) detectedLayers = 8;
  else if (rawCopper >= 6) detectedLayers = 6;
  else if (rawCopper >= 4) detectedLayers = 4;
  else if (rawCopper === 1) detectedLayers = 1;

  const thicknessMatch = snippet.match(/\(thickness\s+([\d.]+)\)/);
  const detectedThicknessMm = thicknessMatch ? parseFloat(thicknessMatch[1]) : 1.6;

  const xs: number[] = [];
  const ys: number[] = [];
  const edgeBlocks = snippet.match(/\(gr_(?:rect|line|arc|poly)\b[\s\S]{0,600}?Edge\.Cuts[\s\S]{0,120}?\)/g) || [];
  for (const blk of edgeBlocks) {
    const coordRe = /\((?:start|end|mid|xy)\s+([-\d.]+)\s+([-\d.]+)\)/g;
    let cm: RegExpExecArray | null;
    while ((cm = coordRe.exec(blk)) !== null) {
      const x = parseFloat(cm[1]);
      const y = parseFloat(cm[2]);
      if (isFinite(x) && isFinite(y)) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  let widthMm: number | undefined;
  let heightMm: number | undefined;
  if (xs.length >= 2 && ys.length >= 2) {
    const w = Math.round((Math.max(...xs) - Math.min(...xs)) * 10) / 10;
    const h = Math.round((Math.max(...ys) - Math.min(...ys)) * 10) / 10;
    if (w >= 5 && w <= 500 && h >= 5 && h <= 500) {
      widthMm = w;
      heightMm = h;
    }
  }

  const copperLabels = [hasTop ? "F.Cu" : "", hasBottom ? "B.Cu" : "", ...Array.from(innerMatches)].filter(Boolean);
  return {
    validHeader,
    detectedLayers,
    copperLabels,
    detectedThicknessMm: isFinite(detectedThicknessMm) ? detectedThicknessMm : 1.6,
    widthMm,
    heightMm,
    hasOutline: edgeBlocks.length > 0 || /Edge\.Cuts/.test(snippet),
    hasMask: /F\.Mask|B\.Mask/.test(snippet),
    hasSilk: /F\.SilkS|F\.Silkscreen|B\.SilkS|B\.Silkscreen/.test(snippet),
    hasDrill: /\(via\b|\(drill\b|\(pad\b/.test(snippet),
    componentCount: (snippet.match(/\((?:footprint|module)\s+/g) || []).length
  };
}
