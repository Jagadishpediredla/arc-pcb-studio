/**
 * Real ARC Electronics live catalog matcher and duplicate-aware local cart sync.
 * Queries the live Boost Commerce Quartz catalog (zero mocks) and syncs directly
 * with `arc_web_cart` / UCP storefront storage so already-carted items are never duplicated.
 */
import { searchQuartzCatalog, type NormalizedProduct } from '../../services/ecommerce/catalog';
import type { BomRow } from './bomDataModel';

export type ArcMatchStatus =
    | 'idle'
    | 'checking'
    | 'available'
    | 'out_of_stock'
    | 'not_found'
    | 'error';

export interface ArcBomMatch {
    status: ArcMatchStatus;
    product?: NormalizedProduct;
    confidence: number;
    matchedQuery?: string;
    reason?: string;
}

const matchCache = new Map<string, ArcBomMatch>();

function normalizeTitle(t: unknown): string {
    return String(t || '').replace(/[\[\]]/g, '').trim().toLowerCase();
}

function normalizeResistanceOhms(raw: string): number | null {
    const clean = raw
        .trim()
        .toLowerCase()
        .replace(/ohms?|ω|Ω/g, '')
        .replace(/\s+/g, '');
    // European R/K/M shorthand: 4k7, 10r, 2m2, 0r
    const euro = clean.match(/^(\d+)([rkm])(\d+)$/);
    if (euro) {
        const base = Number(`${euro[1]}.${euro[3]}`);
        const mult = euro[2] === 'm' ? 1e6 : euro[2] === 'k' ? 1e3 : 1;
        return Number.isFinite(base) ? base * mult : null;
    }
    const std = clean.match(/^(\d+(?:\.\d+)?)(m|k|r)?$/);
    if (std) {
        const base = Number(std[1]);
        const mult = std[2] === 'm' ? 1e6 : std[2] === 'k' ? 1e3 : 1;
        return Number.isFinite(base) ? base * mult : null;
    }
    return null;
}

function normalizeCapacitancePf(raw: string): number | null {
    const clean = raw.trim().toLowerCase().replace(/\s+/g, '');
    const m = clean.match(/^(\d+(?:\.\d+)?)(pf|nf|uf|µf|μf|mf|f)$/);
    if (!m) return null;
    const base = Number(m[1]);
    if (!Number.isFinite(base)) return null;
    switch (m[2]) {
        case 'pf': return base;
        case 'nf': return base * 1e3;
        case 'uf':
        case 'µf':
        case 'μf': return base * 1e6;
        case 'mf': return base * 1e9;
        case 'f': return base * 1e12;
        default: return null;
    }
}

function extractPassiveNumbersInTitle(title: string, category: string): number[] {
    const out: number[] = [];
    if (category === 'Resistor') {
        const rx = /(\d+(?:\.\d+)?\s*(?:m|k)?\s*(?:ohm|ohms|ω|Ω)|\b\d+(?:\.\d+)?[kKmMrR]\b|\b\d+[kKmMrR]\d+\b)/gi;
        for (const m of title.matchAll(rx)) {
            const val = normalizeResistanceOhms(m[0]);
            if (val !== null) out.push(val);
        }
    } else if (category === 'Capacitor') {
        const rx = /(\d+(?:\.\d+)?\s*(?:pf|nf|uf|µf|μf|mf))/gi;
        for (const m of title.matchAll(rx)) {
            const val = normalizeCapacitancePf(m[0]);
            if (val !== null) out.push(val);
        }
    }
    return out;
}

function approxEqual(a: number, b: number): boolean {
    if (a === 0 && b === 0) return true;
    const max = Math.max(Math.abs(a), Math.abs(b));
    return max > 0 && Math.abs(a - b) / max < 0.02;
}

export function buildArcSearchQueries(row: BomRow): string[] {
    const queries: string[] = [];
    const pushUnique = (q: string) => {
        const clean = q.replace(/\s+/g, ' ').trim();
        if (clean.length >= 2 && !queries.includes(clean)) queries.push(clean);
    };

    const val = row.value.replace(/_/g, ' ').trim();
    const shortLib = row.shortLibId !== '—' ? row.shortLibId.replace(/_/g, ' ').trim() : '';
    const pkg = row.packageCode;

    if (row.category === 'Resistor') {
        if (pkg && /^\d{4}$/.test(pkg)) pushUnique(`${val} ${pkg} smd resistor`);
        pushUnique(`${val} resistor`);
        return queries;
    }
    if (row.category === 'Capacitor') {
        if (pkg && /^\d{4}$/.test(pkg)) pushUnique(`${val} ${pkg} smd capacitor`);
        pushUnique(`${val} capacitor`);
        return queries;
    }
    if (row.category === 'Inductor') {
        pushUnique(`${val} inductor`);
        return queries;
    }
    if (row.category === 'LED') {
        if (pkg && /^\d{4}$/.test(pkg)) pushUnique(`${val} ${pkg} smd led`);
        pushUnique(`${val} led`);
        return queries;
    }
    if (row.category === 'Crystal') {
        pushUnique(`${val} crystal oscillator`);
        pushUnique(`${val} crystal`);
        return queries;
    }
    if (row.category === 'Switch') {
        pushUnique(val && !/^sw/i.test(val) ? `${val} switch` : 'tactile push button switch');
        return queries;
    }
    if (row.category === 'Connector') {
        const normConn = val.replace(/receptacle|plug/gi, '').trim();
        if (/usb.*c/i.test(val) || /usb.*c/i.test(shortLib)) {
            pushUnique('USB Type C connector');
        } else if (/jst/i.test(val) || /jst/i.test(row.footprint)) {
            pushUnique(`${normConn || shortLib} JST connector`);
        } else if (/pin.?header|conn_01x/i.test(val) || /pin.?header/i.test(row.footprint)) {
            pushUnique('2.54mm pin header connector');
        } else {
            pushUnique(`${normConn || shortLib} connector`);
        }
        return queries;
    }

    // ICs, Modules, Diodes, Transistors, Relays, Fuses: prioritize exact KiCad part number
    const cleanModel = val.replace(/-(TR|T&R|ND|CT|DKR|REEL)$/i, '').trim();
    if (cleanModel && cleanModel !== '—') {
        pushUnique(cleanModel);
        if (pkg && cleanModel.length <= 16) pushUnique(`${cleanModel} ${pkg}`);
    }
    if (shortLib && shortLib.toLowerCase() !== cleanModel.toLowerCase() && shortLib.length >= 3) {
        pushUnique(shortLib);
    }
    return queries;
}

const CATEGORY_KEYWORDS: Record<string, string[]> = {
    Resistor: ['resistor', 'ohm', 'ω', 'potentiometer'],
    Capacitor: ['capacitor', 'ceramic', 'electrolytic', 'tantalum', 'mlcc'],
    Inductor: ['inductor', 'choke', 'ferrite', 'coil'],
    LED: ['led', 'light emitting'],
    Diode: ['diode', 'rectifier', 'schottky', 'zener', 'tvs'],
    Transistor: ['transistor', 'mosfet', 'bjt', 'npn', 'pnp', 'fet', 'igbt'],
    Crystal: ['crystal', 'oscillator', 'resonator', 'mhz', 'khz'],
    Switch: ['switch', 'button', 'tactile', 'dip'],
    Connector: ['connector', 'header', 'usb', 'jst', 'terminal', 'socket', 'jack', 'plug', 'barrel'],
    Relay: ['relay'],
    Fuse: ['fuse', 'ptc', 'polyfuse'],
};

const NEGATIVE_ACCESSORY_RX = /\b(kit|assortment|pack of 1000|storage box|organizer|holder only|case only|enclosure only|breadboard wire)\b/i;

/**
 * Strictly scores a live ARC Electronics catalog candidate against a KiCad BOM row.
 * Returns 0..100; threshold >= 55 required to accept so unrelated items are never matched.
 */
export function scoreArcCatalogCandidate(row: BomRow, candidate: NormalizedProduct): number {
    const title = String(candidate.title || '');
    const titleLower = title.toLowerCase();
    const primarySubject = titleLower.split(/\s+(?:for|compatible\s+with)\s+/)[0] || titleLower;
    const hay = `${titleLower} ${String(candidate.handle || '').toLowerCase()} ${String(candidate.sku || '').toLowerCase()}`;

    let score = 0;

    // 1. Strict passive value + type enforcement
    if (row.category === 'Resistor') {
        if (!CATEGORY_KEYWORDS.Resistor.some((kw) => primarySubject.includes(kw))) return 0;
        const targetOhms = normalizeResistanceOhms(row.value);
        if (targetOhms === null) return 0;
        const foundOhms = extractPassiveNumbersInTitle(primarySubject, 'Resistor');
        if (!foundOhms.some((v) => approxEqual(v, targetOhms))) return 0;
        score += 72;
        if (row.packageCode && hay.includes(row.packageCode.toLowerCase())) score += 18;
        else if (/\bsmd\b/i.test(primarySubject) && /^\d{4}$/.test(row.packageCode)) score += 8;
        if (NEGATIVE_ACCESSORY_RX.test(primarySubject)) score -= 25;
        return Math.max(0, Math.min(100, score));
    }

    if (row.category === 'Capacitor') {
        if (!CATEGORY_KEYWORDS.Capacitor.some((kw) => primarySubject.includes(kw))) return 0;
        const targetPf = normalizeCapacitancePf(row.value);
        if (targetPf === null) return 0;
        const foundPf = extractPassiveNumbersInTitle(primarySubject, 'Capacitor');
        if (!foundPf.some((v) => approxEqual(v, targetPf))) return 0;
        score += 72;
        if (row.packageCode && hay.includes(row.packageCode.toLowerCase())) score += 18;
        else if (/\bsmd\b/i.test(primarySubject) && /^\d{4}$/.test(row.packageCode)) score += 8;
        if (NEGATIVE_ACCESSORY_RX.test(primarySubject)) score -= 25;
        return Math.max(0, Math.min(100, score));
    }

    // 2. Category check for typed discretes/electromechanical parts
    const catWords = CATEGORY_KEYWORDS[row.category];
    if (catWords && catWords.length > 0) {
        if (catWords.some((kw) => primarySubject.includes(kw))) {
            score += 30;
        } else if (row.category !== 'Diode' && row.category !== 'Transistor') {
            return 0;
        }
    }

    // 3. Exact alphanumeric model/part token match (e.g. ESP32-S3, AMS1117, 1N4148, CH340C, 16MHz)
    const sourceText = `${row.value} ${row.shortLibId !== '—' ? row.shortLibId : ''}`.toLowerCase();
    const compactHay = hay.replace(/[^a-z0-9]/g, '');
    const modelTokens = Array.from(
        new Set(
            (sourceText.match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) || []).filter(
                (t) => t.length >= 3 && (/[0-9]/.test(t) || t.length >= 4) && !['device', 'generic', 'module', 'smd', 'tht', 'conn'].includes(t)
            )
        )
    );

    if (modelTokens.length > 0) {
        let matchedModels = 0;
        for (const tok of modelTokens) {
            const compactTok = tok.replace(/[^a-z0-9]/g, '');
            if (primarySubject.includes(tok) || (compactTok.length >= 4 && compactHay.includes(compactTok))) {
                matchedModels += 1;
            }
        }
        const ratio = matchedModels / modelTokens.length;
        if (matchedModels === 0) return 0;
        score += Math.round(ratio * 65);
        // Strong boost for exact full part number hit
        const cleanValCompact = row.value.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (cleanValCompact.length >= 4 && compactHay.includes(cleanValCompact)) {
            score += 20;
        }
    }

    if (row.packageCode && hay.includes(row.packageCode.toLowerCase())) score += 10;
    if (candidate.inStock) score += 5;
    if (NEGATIVE_ACCESSORY_RX.test(primarySubject)) score -= 25;

    return Math.max(0, Math.min(100, score));
}

export async function matchBomRowToArcCatalog(
    row: BomRow,
    projectKey = ''
): Promise<ArcBomMatch> {
    const cacheKey = `${projectKey}::${row.key}`;
    const cached = matchCache.get(cacheKey);
    if (cached && cached.status !== 'error') {
        return cached;
    }

    const queries = buildArcSearchQueries(row);
    if (queries.length === 0) {
        return { status: 'not_found', confidence: 0, reason: 'No searchable part tokens' };
    }

    let bestProduct: NormalizedProduct | undefined;
    let bestScore = 0;
    let bestQuery = queries[0];

    try {
        for (const query of queries) {
            const res = await searchQuartzCatalog({
                query,
                page: 1,
                limit: 10,
                sort: 'relevance',
            });
            for (const prod of res.products || []) {
                const s = scoreArcCatalogCandidate(row, prod);
                if (s > bestScore || (s === bestScore && prod.inStock && !bestProduct?.inStock)) {
                    bestScore = s;
                    bestProduct = prod;
                    bestQuery = query;
                }
            }
            if (bestScore >= 85 && bestProduct?.inStock) break;
        }

        if (bestProduct && bestScore >= 55) {
            const match: ArcBomMatch = {
                status: bestProduct.inStock ? 'available' : 'out_of_stock',
                product: bestProduct,
                confidence: bestScore,
                matchedQuery: bestQuery,
            };
            matchCache.set(cacheKey, match);
            return match;
        }

        const miss: ArcBomMatch = {
            status: 'not_found',
            confidence: bestScore,
            matchedQuery: bestQuery,
            reason: 'No exact match in ARC Electronics catalog',
        };
        matchCache.set(cacheKey, miss);
        return miss;
    } catch (err: any) {
        return {
            status: 'error',
            confidence: 0,
            reason: err?.message || 'Catalog lookup failed',
        };
    }
}

export async function matchAllBomRowsInArcCatalog(
    rows: BomRow[],
    projectKey: string,
    onRowResolved: (rowKey: string, match: ArcBomMatch, completed: number, total: number) => void,
    concurrency = 4
): Promise<Record<string, ArcBomMatch>> {
    const results: Record<string, ArcBomMatch> = {};
    let nextIdx = 0;
    let completed = 0;

    const worker = async () => {
        while (nextIdx < rows.length) {
            const idx = nextIdx++;
            const row = rows[idx];
            const match = await matchBomRowToArcCatalog(row, projectKey);
            results[row.key] = match;
            completed += 1;
            onRowResolved(row.key, match, completed, rows.length);
        }
    };

    const workers = Array.from({ length: Math.min(concurrency, rows.length) }, () => worker());
    await Promise.all(workers);
    return results;
}

export {
    readLocalArcCart,
    getCartQtyForProduct,
    planDuplicateSafeCartAdds,
    addMatchedItemsToArcCart,
    sendBomToArcBomManager,
    type DuplicateSafeCartPlanItem,
    type CartSyncOutcome,
} from './bomArcCartSync';
