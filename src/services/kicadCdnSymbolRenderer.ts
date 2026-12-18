import { isTauriRuntime, tauriInvoke } from '@arc-ide/services/ipc/tauriClient';

const KICAD_CDN_SYMBOLS_BASE = 'https://cdn.jsdelivr.net/gh/KiCad/kicad-symbols@master';

export interface ResolvedSymbolImage {
  dataUrl: string;
  source: 'kicad-cdn' | 'schematic-embedded' | 'procedural';
  cdnUrl: string | null;
  libName: string;
  symName: string;
}

type SExpr = string | SExpr[];

const libraryTextCache = new Map<string, Promise<string | null>>();
const symbolImageCache = new Map<string, Promise<ResolvedSymbolImage>>();
const embeddedLibCache = new Map<string, Promise<string | null>>();

function parseSExpr(input: string): SExpr[] {
  const stack: SExpr[][] = [[]];
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    if (ch === '(') {
      const list: SExpr[] = [];
      stack[stack.length - 1].push(list);
      stack.push(list);
      i++;
      continue;
    }
    if (ch === ')') {
      if (stack.length > 1) stack.pop();
      i++;
      continue;
    }
    if (ch === '"') {
      i++;
      let s = '';
      while (i < n && input[i] !== '"') {
        if (input[i] === '\\' && i + 1 < n) {
          i++;
          s += input[i];
        } else {
          s += input[i];
        }
        i++;
      }
      if (i < n && input[i] === '"') i++;
      stack[stack.length - 1].push(s);
      continue;
    }
    let tok = '';
    while (i < n && !' \t\r\n()'.includes(input[i])) {
      tok += input[i++];
    }
    stack[stack.length - 1].push(tok);
  }

  return stack[0];
}

function findChild(node: SExpr[], tag: string): SExpr[] | undefined {
  for (let i = 1; i < node.length; i++) {
    const c = node[i];
    if (Array.isArray(c) && c[0] === tag) return c;
  }
  return undefined;
}

function findChildren(node: SExpr[], tag: string): SExpr[][] {
  const out: SExpr[][] = [];
  for (let i = 1; i < node.length; i++) {
    const c = node[i];
    if (Array.isArray(c) && c[0] === tag) out.push(c);
  }
  return out;
}

function num(v: SExpr | undefined, fallback = 0): number {
  if (typeof v !== 'string') return fallback;
  const parsed = parseFloat(v);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function extractSymbolBlock(libText: string, symbolName: string): string | null {
  const escaped = symbolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\(symbol\\s+"${escaped}"`, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(libText)) !== null) {
    const start = match.index;
    let depth = 0;
    let inStr = false;
    for (let i = start; i < libText.length; i++) {
      const ch = libText[i];
      if (ch === '"' && libText[i - 1] !== '\\') {
        inStr = !inStr;
      } else if (!inStr) {
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0) {
            return libText.slice(start, i + 1);
          }
        }
      }
    }
  }
  return null;
}

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function expandBox(box: BBox, x: number, y: number): void {
  if (x < box.minX) box.minX = x;
  if (x > box.maxX) box.maxX = x;
  if (y < box.minY) box.minY = y;
  if (y > box.maxY) box.maxY = y;
}

function renderSymbolNodeToSvg(symbolNode: SExpr[]): string | null {
  const box: BBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const bodyElems: string[] = [];
  const pinElems: string[] = [];

  const visitGraphicGroup = (group: SExpr[]) => {
    for (const rect of findChildren(group, 'rectangle')) {
      const st = findChild(rect, 'start');
      const en = findChild(rect, 'end');
      if (!st || !en) continue;
      const x1 = num(st[1]);
      const y1 = -num(st[2]);
      const x2 = num(en[1]);
      const y2 = -num(en[2]);
      const rx = Math.min(x1, x2);
      const ry = Math.min(y1, y2);
      const rw = Math.abs(x2 - x1);
      const rh = Math.abs(y2 - y1);
      expandBox(box, x1, y1);
      expandBox(box, x2, y2);
      const fillType = findChild(findChild(rect, 'fill') || [], 'type')?.[1];
      const fill = fillType === 'background' ? 'rgba(56, 189, 248, 0.14)' : fillType === 'outline' ? 'rgba(56, 189, 248, 0.35)' : 'rgba(30, 41, 59, 0.45)';
      bodyElems.push(`<rect x="${rx.toFixed(2)}" y="${ry.toFixed(2)}" width="${rw.toFixed(2)}" height="${rh.toFixed(2)}" rx="0.25" fill="${fill}" stroke="#38BDF8" stroke-width="0.32" />`);
    }

    for (const poly of findChildren(group, 'polyline')) {
      const ptsNode = findChild(poly, 'pts');
      if (!ptsNode) continue;
      const pts: string[] = [];
      for (const xy of findChildren(ptsNode, 'xy')) {
        const x = num(xy[1]);
        const y = -num(xy[2]);
        expandBox(box, x, y);
        pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
      }
      if (pts.length >= 2) {
        const fillType = findChild(findChild(poly, 'fill') || [], 'type')?.[1];
        const fill = fillType === 'background' ? 'rgba(56, 189, 248, 0.14)' : fillType === 'outline' ? 'rgba(56, 189, 248, 0.35)' : 'none';
        bodyElems.push(`<polyline points="${pts.join(' ')}" fill="${fill}" stroke="#38BDF8" stroke-width="0.32" stroke-linecap="round" stroke-linejoin="round" />`);
      }
    }

    for (const circle of findChildren(group, 'circle')) {
      const center = findChild(circle, 'center');
      const radiusNode = findChild(circle, 'radius');
      if (!center || !radiusNode) continue;
      const cx = num(center[1]);
      const cy = -num(center[2]);
      const r = Math.abs(num(radiusNode[1], 0.5));
      expandBox(box, cx - r, cy - r);
      expandBox(box, cx + r, cy + r);
      bodyElems.push(`<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${r.toFixed(2)}" fill="rgba(56, 189, 248, 0.1)" stroke="#38BDF8" stroke-width="0.32" />`);
    }

    for (const arc of findChildren(group, 'arc')) {
      const st = findChild(arc, 'start');
      const mid = findChild(arc, 'mid');
      const en = findChild(arc, 'end');
      if (!st || !mid || !en) continue;
      const x1 = num(st[1]);
      const y1 = -num(st[2]);
      const xm = num(mid[1]);
      const ym = -num(mid[2]);
      const x2 = num(en[1]);
      const y2 = -num(en[2]);
      expandBox(box, x1, y1);
      expandBox(box, xm, ym);
      expandBox(box, x2, y2);
      bodyElems.push(`<path d="M ${x1.toFixed(2)} ${y1.toFixed(2)} Q ${xm.toFixed(2)} ${ym.toFixed(2)} ${x2.toFixed(2)} ${y2.toFixed(2)}" fill="none" stroke="#38BDF8" stroke-width="0.32" stroke-linecap="round" />`);
    }

    for (const pin of findChildren(group, 'pin')) {
      const at = findChild(pin, 'at');
      const lenNode = findChild(pin, 'length');
      if (!at) continue;
      const px = num(at[1]);
      const py = -num(at[2]);
      const deg = num(at[3], 0);
      const len = num(lenNode?.[1], 2.54);
      const rad = (deg * Math.PI) / 180;
      const ex = px + Math.cos(rad) * len;
      const ey = py - Math.sin(rad) * len;
      expandBox(box, px, py);
      expandBox(box, ex, ey);
      pinElems.push(`<line x1="${px.toFixed(2)}" y1="${py.toFixed(2)}" x2="${ex.toFixed(2)}" y2="${ey.toFixed(2)}" stroke="#94A3B8" stroke-width="0.28" stroke-linecap="round" />`);
      pinElems.push(`<circle cx="${px.toFixed(2)}" cy="${py.toFixed(2)}" r="0.34" fill="#F59E0B" />`);
    }
  };

  visitGraphicGroup(symbolNode);
  for (const sub of findChildren(symbolNode, 'symbol')) {
    const subName = typeof sub[1] === 'string' ? sub[1] : '';
    if (/_([2-9]|\d{2,})_\d+$/.test(subName)) continue;
    visitGraphicGroup(sub);
  }

  if (!Number.isFinite(box.minX) || (bodyElems.length === 0 && pinElems.length === 0)) {
    return null;
  }

  const w = Math.max(box.maxX - box.minX, 2);
  const h = Math.max(box.maxY - box.minY, 2);
  const pad = Math.max(w, h) * 0.16 + 0.8;
  const vx = box.minX - pad;
  const vy = box.minY - pad;
  const vw = w + pad * 2;
  const vh = h + pad * 2;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx.toFixed(2)} ${vy.toFixed(2)} ${vw.toFixed(2)} ${vh.toFixed(2)}" width="128" height="96">${bodyElems.join('')}${pinElems.join('')}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function resolveSymbolFromLibText(libText: string, symName: string): string | null {
  const candidates = [symName, symName.split(':').pop() || symName];
  for (const cand of candidates) {
    const block = extractSymbolBlock(libText, cand);
    if (!block) continue;
    const parsed = parseSExpr(block);
    const symNode = parsed[0];
    if (!Array.isArray(symNode)) continue;
    const ext = findChild(symNode, 'extends');
    if (ext && typeof ext[1] === 'string') {
      const parentBlock = extractSymbolBlock(libText, ext[1]);
      if (parentBlock) {
        const parentParsed = parseSExpr(parentBlock);
        if (Array.isArray(parentParsed[0])) {
          const renderedParent = renderSymbolNodeToSvg(parentParsed[0]);
          if (renderedParent) return renderedParent;
        }
      }
    }
    const rendered = renderSymbolNodeToSvg(symNode);
    if (rendered) return rendered;
  }
  return null;
}

async function fetchKicadCdnLibrary(libName: string): Promise<string | null> {
  const key = libName.trim();
  if (!key) return null;
  const cached = libraryTextCache.get(key);
  if (cached) return cached;

  const promise = (async (): Promise<string | null> => {
    const storageKey = `arc-kicad-cdn-sym::${key}`;
    try {
      const fromStorage = sessionStorage.getItem(storageKey);
      if (fromStorage) return fromStorage;
    } catch {
      // Ignore storage quota issues
    }

    const url = `${KICAD_CDN_SYMBOLS_BASE}/${encodeURIComponent(key)}.kicad_sym`;
    try {
      const res = await fetch(url, { mode: 'cors' });
      if (res.ok) {
        const text = await res.text();
        if (text.includes('(kicad_symbol_lib')) {
          try { sessionStorage.setItem(storageKey, text); } catch { /* ignore */ }
          return text;
        }
      }
    } catch {
      // Fall through to Tauri proxy_fetch
    }

    if (isTauriRuntime()) {
      try {
        const resp = await tauriInvoke<{ content?: string }>('proxy_fetch', { url });
        if (resp?.content && resp.content.includes('(kicad_symbol_lib')) {
          try { sessionStorage.setItem(storageKey, resp.content); } catch { /* ignore */ }
          return resp.content;
        }
      } catch {
        // Offline or missing library on CDN
      }
    }
    return null;
  })();

  libraryTextCache.set(key, promise);
  return promise;
}

async function readEmbeddedLibSymbols(schPath?: string | null): Promise<string | null> {
  if (!schPath || !isTauriRuntime()) return null;
  const cached = embeddedLibCache.get(schPath);
  if (cached) return cached;

  const promise = tauriInvoke<string>('read_file', { path: schPath })
    .then((raw) => raw || null)
    .catch(() => null);
  embeddedLibCache.set(schPath, promise);
  return promise;
}

function buildProceduralSymbolSvg(reference: string, libId: string): string {
  const ref = reference.trim().toUpperCase();
  const lid = libId.toLowerCase();
  let glyph = '';

  if (ref.startsWith('R') || lid.includes(':r')) {
    glyph = `<line x1="12" y1="48" x2="34" y2="48" stroke="#94A3B8" stroke-width="3"/><rect x="34" y="34" width="60" height="28" rx="4" fill="rgba(56,189,248,0.14)" stroke="#38BDF8" stroke-width="3"/><line x1="94" y1="48" x2="116" y2="48" stroke="#94A3B8" stroke-width="3"/><circle cx="12" cy="48" r="4" fill="#F59E0B"/><circle cx="116" cy="48" r="4" fill="#F59E0B"/>`;
  } else if (ref.startsWith('C') || lid.includes(':c')) {
    glyph = `<line x1="16" y1="48" x2="54" y2="48" stroke="#94A3B8" stroke-width="3"/><line x1="54" y1="22" x2="54" y2="74" stroke="#38BDF8" stroke-width="4" stroke-linecap="round"/><line x1="74" y1="22" x2="74" y2="74" stroke="#38BDF8" stroke-width="4" stroke-linecap="round"/><line x1="74" y1="48" x2="112" y2="48" stroke="#94A3B8" stroke-width="3"/><circle cx="16" cy="48" r="4" fill="#F59E0B"/><circle cx="112" cy="48" r="4" fill="#F59E0B"/>`;
  } else if (ref.startsWith('D') || lid.includes('led') || lid.includes('diode')) {
    glyph = `<line x1="16" y1="48" x2="44" y2="48" stroke="#94A3B8" stroke-width="3"/><polygon points="44,26 80,48 44,70" fill="rgba(56,189,248,0.18)" stroke="#38BDF8" stroke-width="3"/><line x1="82" y1="26" x2="82" y2="70" stroke="#38BDF8" stroke-width="3.5"/><line x1="82" y1="48" x2="112" y2="48" stroke="#94A3B8" stroke-width="3"/><circle cx="16" cy="48" r="4" fill="#F59E0B"/><circle cx="112" cy="48" r="4" fill="#F59E0B"/>`;
  } else if (ref.startsWith('L') || ref.startsWith('FB') || lid.includes('inductor')) {
    glyph = `<line x1="12" y1="54" x2="28" y2="54" stroke="#94A3B8" stroke-width="3"/><path d="M 28 54 A 12 12 0 0 1 52 54 A 12 12 0 0 1 76 54 A 12 12 0 0 1 100 54" fill="none" stroke="#38BDF8" stroke-width="3.5"/><line x1="100" y1="54" x2="116" y2="54" stroke="#94A3B8" stroke-width="3"/><circle cx="12" cy="54" r="4" fill="#F59E0B"/><circle cx="116" cy="54" r="4" fill="#F59E0B"/>`;
  } else if (ref.startsWith('J') || ref.startsWith('P') || lid.includes('conn')) {
    const pins = [26, 40, 54, 68].map(
      (y) => `<line x1="20" y1="${y}" x2="46" y2="${y}" stroke="#94A3B8" stroke-width="2.5"/><circle cx="20" cy="${y}" r="3.2" fill="#F59E0B"/><circle cx="64" cy="${y}" r="4.5" fill="none" stroke="#38BDF8" stroke-width="2.5"/>`
    ).join('');
    glyph = `<rect x="46" y="16" width="46" height="64" rx="5" fill="rgba(56,189,248,0.12)" stroke="#38BDF8" stroke-width="2.8"/>${pins}`;
  } else {
    const leftPins = [24, 38, 52, 66].map(
      (y) => `<line x1="16" y1="${y}" x2="34" y2="${y}" stroke="#94A3B8" stroke-width="2.5"/><circle cx="16" cy="${y}" r="3" fill="#F59E0B"/>`
    ).join('');
    const rightPins = [24, 38, 52, 66].map(
      (y) => `<line x1="94" y1="${y}" x2="112" y2="${y}" stroke="#94A3B8" stroke-width="2.5"/><circle cx="112" cy="${y}" r="3" fill="#F59E0B"/>`
    ).join('');
    glyph = `<rect x="34" y="14" width="60" height="68" rx="6" fill="rgba(56,189,248,0.14)" stroke="#38BDF8" stroke-width="2.8"/><circle cx="44" cy="24" r="3" fill="#38BDF8"/>${leftPins}${rightPins}`;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 96" width="128" height="96">${glyph}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function resolveKicadCdnSymbolImage(
  libId: string,
  reference: string,
  schPath?: string | null
): Promise<ResolvedSymbolImage> {
  const cleanLibId = (libId || '').trim();
  const cacheKey = `${cleanLibId}::${reference.replace(/\d+$/, '')}::${schPath || ''}`;
  const existing = symbolImageCache.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<ResolvedSymbolImage> => {
    const colonIdx = cleanLibId.indexOf(':');
    const libName = colonIdx > 0 ? cleanLibId.slice(0, colonIdx) : '';
    const symName = colonIdx > 0 ? cleanLibId.slice(colonIdx + 1) : cleanLibId;
    const cdnUrl = libName ? `${KICAD_CDN_SYMBOLS_BASE}/${encodeURIComponent(libName)}.kicad_sym` : null;

    if (libName && symName) {
      const libText = await fetchKicadCdnLibrary(libName);
      if (libText) {
        const dataUrl = resolveSymbolFromLibText(libText, symName);
        if (dataUrl) {
          return { dataUrl, source: 'kicad-cdn', cdnUrl, libName, symName };
        }
      }
    }

    if (cleanLibId && schPath) {
      const schRaw = await readEmbeddedLibSymbols(schPath);
      if (schRaw) {
        const dataUrl = resolveSymbolFromLibText(schRaw, cleanLibId) || (symName ? resolveSymbolFromLibText(schRaw, symName) : null);
        if (dataUrl) {
          return { dataUrl, source: 'schematic-embedded', cdnUrl, libName, symName };
        }
      }
    }

    return {
      dataUrl: buildProceduralSymbolSvg(reference, cleanLibId),
      source: 'procedural',
      cdnUrl,
      libName,
      symName,
    };
  })();

  symbolImageCache.set(cacheKey, task);
  return task;
}
