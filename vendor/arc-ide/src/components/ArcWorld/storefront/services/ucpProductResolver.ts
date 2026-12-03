/**
 * ucpProductResolver.ts
 * Single shared, deterministic product resolution and spec extraction module
 * for search_products, get_product_details, compare_products, manage_cart, manage_bom, and show_ui_modal.
 */

import { getComponentIntel } from "./datasheetIntel";
import { normalizeProduct } from "./ucpStorage";

export interface ResolvedCatalogProduct {
  product: any;
  matchedVia: "exact" | "fuzzy";
}

const STOP_WORDS = new Set(["board", "module", "sensor", "with", "for", "and", "the", "pcs", "pack"]);

function tokenize(text: string): string[] {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function scoreMatch(query: string, candidate: any): number {
  const q = query.toLowerCase();
  const title = String(candidate?.name || candidate?.title || "").toLowerCase();
  const handle = String(candidate?.handle || "").toLowerCase();
  if (!title && !handle) return 0;
  if (title === q || handle === q) return 100;
  if (title.includes(q) || handle.includes(q.replace(/\s+/g, "-"))) return 80;
  const qTokens = tokenize(q);
  if (qTokens.length === 0) return 0;
  const targetText = title + " " + handle.replace(/-/g, " ");
  const collapsedTarget = targetText.replace(/\s+/g, "");
  let hits = 0;
  for (const t of qTokens) {
    if (targetText.includes(t) || (t.length >= 5 && collapsedTarget.includes(t))) hits++;
  }
  return Math.round((hits / qTokens.length) * 60);
}

/**
 * Strips noisy HTML and extracts structured technical_specs + features from product prose/HTML
 * so get_product_details and compare_products always expose structured engineering parameters.
 */
export function extractSpecsFromDescription(
  rawDesc: string,
  existingSpecs: Record<string, any> = {},
  existingFeatures: string[] = []
): { cleanDescription: string; technical_specs: Record<string, string>; features: string[] } {
  const specs: Record<string, string> = {};
  if (existingSpecs && typeof existingSpecs === "object") {
    for (const [k, v] of Object.entries(existingSpecs)) {
      if (v !== undefined && v !== null && String(v).trim()) {
        specs[String(k).trim()] = String(v).trim();
      }
    }
  }
  const features = Array.isArray(existingFeatures) ? [...existingFeatures] : [];

  const text = String(rawDesc || "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|li|tr|div|h[1-6])>/gi, "\n")
    .replace(/<t[dh][^>]*>/gi, " | ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&deg;/gi, "°")
    .replace(/&plusmn;/gi, "±")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();

  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const kv = line.match(/^[-•*]?\s*([A-Za-z][A-Za-z0-9 /().-]{2,36}):\s*(.{1,100})$/);
    if (kv) {
      const key = kv[1].trim();
      const val = kv[2].trim();
      if (!/^note|warning|package includes$/i.test(key) && !specs[key]) {
        specs[key] = val;
      }
      continue;
    }
    const pipe = line.match(/^\|\s*([^|]{2,36})\s*\|\s*([^|]{1,100})\s*\|?/);
    if (pipe && !/parameter|specification|feature/i.test(pipe[1])) {
      const key = pipe[1].trim();
      const val = pipe[2].trim();
      if (key && val && !specs[key]) specs[key] = val;
      continue;
    }
    if (features.length < 8 && line.length >= 12 && line.length <= 140 && !line.includes("|")) {
      if (/^(?:[-•*]|\d+[.)])\s*/.test(line) || /voltage|current|interface|gpio|flash|frequency|range|accuracy|pin/i.test(line)) {
        const cleanFeat = line.replace(/^(?:[-•*]|\d+[.)])\s*/, "").trim();
        if (cleanFeat && !features.includes(cleanFeat)) features.push(cleanFeat);
      }
    }
  }

  return {
    cleanDescription: text.slice(0, 1200),
    technical_specs: specs,
    features: features.slice(0, 8),
  };
}

export async function enrichNormalizedProduct(raw: any, cache: Map<string, any>, aliasKey?: string, includeIntel = false): Promise<any> {
  if (!raw) return null;
  let intel: any = null;
  if (includeIntel) {
    try {
      intel = await Promise.race([
        getComponentIntel(raw.name || raw.title || ""),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
      ]);
    } catch {}
  }
  const extracted = extractSpecsFromDescription(
    raw.description || intel?.notes || intel?.description || "",
    raw.technical_specs || intel?.parameters || {},
    raw.features || intel?.features || []
  );
  const norm = normalizeProduct(
    {
      _cachedAt: Date.now(),
      ...raw,
      description: extracted.cleanDescription,
      technical_specs: extracted.technical_specs,
      features: extracted.features,
      datasheet_url: raw.datasheet_url || intel?.datasheets?.[0] || intel?.datasheet?.pdf_link || "",
      pinout_summary: raw.pinout_summary || intel?.pinout_summary || "",
    },
    cache
  );
  if (norm && aliasKey) {
    cache.set(aliasKey.toLowerCase(), norm);
  }
  if (norm?.handle) {
    cache.set(String(norm.handle).toLowerCase(), norm);
  }
  return norm;
}

export async function resolveCatalogProduct(
  rawKeyOrObj: any,
  cache: Map<string, any>,
  options?: { includeIntel?: boolean; hydrateFull?: boolean }
): Promise<ResolvedCatalogProduct | null> {
  const includeIntel = Boolean(options?.includeIntel);
  const hydrateFull = Boolean(options?.hydrateFull);
  const rawKey = typeof rawKeyOrObj === "string"
    ? rawKeyOrObj
    : (rawKeyOrObj?.product_id || rawKeyOrObj?.productId || rawKeyOrObj?.id || rawKeyOrObj?.handle || rawKeyOrObj?.part_name || rawKeyOrObj?.name || rawKeyOrObj?.title || "");
  const cleanRaw = String(rawKey || "").trim();
  if (!cleanRaw) return null;
  const lower = cleanRaw.toLowerCase();

  // Tier 1a: Exact match in cache (id, variant_id, handle, exact title)
  const directHit = cache.get(cleanRaw) || cache.get(lower);
  const allCached = Array.from(cache.values());
  const exactInCache = directHit || allCached.find((p: any) =>
    String(p?.id || "").toLowerCase() === lower ||
    String(p?.variant_id || "").toLowerCase() === lower ||
    String(p?.handle || "").toLowerCase() === lower ||
    String(p?.name || "").toLowerCase() === lower ||
    String(p?.title || "").toLowerCase() === lower
  );
  const isFreshDynamic = (p: any) => typeof p?._cachedAt === 'number' && (Date.now() - p._cachedAt) < 60_000;
  if (exactInCache && isFreshDynamic(exactInCache)) {
    const hasSpecs = exactInCache.technical_specs && Object.keys(exactInCache.technical_specs).length > 0;
    if (!hasSpecs && hydrateFull && exactInCache.handle) {
      // Fall through to Tier 2 full .json fetch to extract structured technical_specs
    } else {
      const norm = hasSpecs ? exactInCache : await enrichNormalizedProduct(exactInCache, cache, lower, includeIntel);
      const isExactIdOrHandle =
        String(norm?.id || "").toLowerCase() === lower ||
        String(norm?.handle || "").toLowerCase() === lower ||
        String(norm?.name || "").toLowerCase() === lower;
      return { product: norm, matchedVia: isExactIdOrHandle ? "exact" : "fuzzy" };
    }
  }

  // Tier 1b: Best-scored fuzzy match in cache
  let bestCached: any = null;
  let bestScore = 0;
  for (const p of allCached) {
    const s = scoreMatch(cleanRaw, p);
    if (s > bestScore) {
      bestScore = s;
      bestCached = p;
    }
  }
  if (bestCached && bestScore >= 60 && isFreshDynamic(bestCached) && (!hydrateFull || (bestCached.technical_specs && Object.keys(bestCached.technical_specs).length > 0))) {
    const hasSpecs = bestCached.technical_specs && Object.keys(bestCached.technical_specs).length > 0;
    const norm = hasSpecs ? bestCached : await enrichNormalizedProduct(bestCached, cache, lower, includeIntel);
    return { product: norm, matchedVia: "fuzzy" };
  }

  // Tier 2: Direct Shopify handle/ID lookup
  try {
    const { fetchProductDetailsByIdOrHandle, searchQuartzCatalog } = await import("../../../../services/ecommerce/catalog");
    const direct = await fetchProductDetailsByIdOrHandle(cleanRaw);
    if (direct) {
      const norm = await enrichNormalizedProduct(
        {
          id: direct.id,
          variant_id: direct.variantId,
          name: direct.title,
          title: direct.title,
          handle: direct.handle,
          price: direct.price,
          numeric_price: direct.numericPrice,
          in_stock: direct.inStock,
          image: direct.image,
          images: direct.images,
          link: direct.link || `/electronics/p/${direct.handle}`,
          description: direct.description || "",
        },
        cache,
        lower,
        includeIntel
      );
      if (norm) {
        const isExact = String(norm.id).toLowerCase() === lower || String(norm.handle || "").toLowerCase() === lower;
        return { product: norm, matchedVia: isExact ? "exact" : "fuzzy" };
      }
    }

    // Tier 3: Live catalog search with stripped-note fallback (e.g. "1N4007 Diode (flyback, axial)" -> "1N4007 Diode")
    const strippedQuery = cleanRaw
      .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
      .replace(/[,;/]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const coreModelQuery = (() => {
      const toks = tokenize(strippedQuery || cleanRaw);
      const models = toks.filter((t) => /\d/.test(t));
      const words = toks.filter((t) => !/\d/.test(t) && t.length >= 3);
      return [...models.slice(0, 2), ...words.slice(0, 2)].join(" ").trim();
    })();
    const searchCandidates = Array.from(
      new Set([cleanRaw, strippedQuery, coreModelQuery].filter((q) => q && q.length >= 2))
    );

    let best: any = null;
    let topScore = -1;
    for (const qTry of searchCandidates) {
      const liveRes = await searchQuartzCatalog({ query: qTry, limit: 8 });
      if (!liveRes || !Array.isArray(liveRes.products) || liveRes.products.length === 0) continue;
      let candBest: any = null;
      let candTop = -1;
      for (const cand of liveRes.products) {
        const score = Math.max(scoreMatch(cleanRaw, cand), scoreMatch(qTry, cand));
        if (score > candTop) {
          candTop = score;
          candBest = cand;
        }
      }
      const qModelTokens = tokenize(strippedQuery || cleanRaw).filter((t) => /\d/.test(t));
      if (candBest && qModelTokens.length > 0) {
        const bestText = (String(candBest.title || "") + " " + String(candBest.handle || "")).toLowerCase();
        if (!qModelTokens.some((t) => bestText.includes(t))) {
          candBest = null;
        }
      }
      if (candBest && candTop >= 40) {
        best = candBest;
        topScore = candTop;
        break;
      }
    }

    if (best && topScore >= 40) {
      let sourceObj = best;
      if ((hydrateFull || includeIntel) && best.handle) {
        try {
          const fullProd = await fetchProductDetailsByIdOrHandle(best.handle);
          if (fullProd) sourceObj = fullProd;
        } catch {}
      }
      const norm = await enrichNormalizedProduct(
        {
          id: String(sourceObj.id || sourceObj.variantId),
          variant_id: String(sourceObj.variantId || sourceObj.id),
          name: sourceObj.title,
          title: sourceObj.title,
          handle: sourceObj.handle,
          price: sourceObj.price,
          numeric_price: sourceObj.numericPrice,
          in_stock: sourceObj.inStock,
          image: sourceObj.image,
          images: sourceObj.images,
          link: sourceObj.link || `/electronics/p/${sourceObj.handle}`,
          description: sourceObj.description || "",
        },
        cache,
        lower,
        includeIntel
      );
      if (norm) return { product: norm, matchedVia: topScore >= 95 ? "exact" : "fuzzy" };
    }
  } catch (e) {
    console.warn("[ucpProductResolver] Live catalog lookup error:", e);
  }
  return null;
}
