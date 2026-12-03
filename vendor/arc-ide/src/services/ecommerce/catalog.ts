import { fetchWithTimeout } from '../../utils/fetchWithTimeout';
/**
 * Arc Electronics Quartz Catalog Client
 * Queries Boost Commerce Engine directly (services.mybcapps.com)
 * 100% Platform-agnostic (Web, React Native / Expo, Desktop).
 */

import { calculateMarkup, parsePriceNumber } from "./pricing";
import {
  classifyProductIdentifier,
  fetchShopifyCatalogFallbackGraphql,
  fetchShopifyPredictiveSearchGraphql,
  fetchShopifyProductGraphql,
  fetchShopifyProductsBatchGraphql,
} from "./shopifyStorefrontApi";

const BOOST_SEARCH_URL = "https://services.mybcapps.com/bc-sf-filter/search";
const BOOST_FILTER_URL = "https://services.mybcapps.com/bc-sf-filter/filter";
const BOOST_SUGGEST_URL = "https://services.mybcapps.com/bc-sf-filter/search/suggest";
const SHOP_DOMAIN = "quartz-components.myshopify.com";
// Boost Commerce silently falls back to limit=20 if limit > 70
const BOOST_MAX_LIMIT = 70;
const ARC_MARKUP_FACTOR = 1.05;

export interface CatalogSearchOptions {
  query?: string;
  page?: number;
  limit?: number;
  collectionId?: string | number;
  sort?: string;
  inStockOnly?: boolean;
  /** Optional Arc display price floor in INR (converted to base store INR for server-side pf_p_price[]) */
  priceMin?: number;
  /** Optional Arc display price ceiling in INR (converted to base store INR for server-side pf_p_price[]) */
  priceMax?: number;
}

export interface ShopifySortOption {
  id: string;
  shopifyKey: string;
  label: string;
}

export const SHOPIFY_SORT_OPTIONS: ShopifySortOption[] = [
  { id: "relevance", shopifyKey: "relevance", label: "Relevance / Best Match" },
  { id: "best-selling", shopifyKey: "best-selling", label: "Best Selling" },
  { id: "price-asc", shopifyKey: "price-ascending", label: "Price: Low to High" },
  { id: "price-desc", shopifyKey: "price-descending", label: "Price: High to Low" },
  { id: "title-asc", shopifyKey: "title-ascending", label: "Alphabetical: A - Z" },
  { id: "title-desc", shopifyKey: "title-descending", label: "Alphabetical: Z - A" },
  { id: "created-desc", shopifyKey: "created-descending", label: "Newest Arrivals" },
];

export function mapShopifySortKey(sortId?: string): string {
  switch (sortId) {
    case "price-asc":
    case "price-ascending":
      return "price-ascending";
    case "price-desc":
    case "price-descending":
      return "price-descending";
    case "title-asc":
    case "title-ascending":
      return "title-ascending";
    case "title-desc":
    case "title-descending":
      return "title-descending";
    case "created-desc":
    case "newest":
    case "created-descending":
      return "created-descending";
    case "best-selling":
    case "popular":
      return "best-selling";
    case "relevance":
    default:
      return "relevance";
  }
}

export interface ShopifyCategory {
  id: string;
  name: string;
  query: string;
  description: string;
}

export const SHOPIFY_ELECTRONICS_CATEGORIES: ShopifyCategory[] = [
  { id: "arc_products", name: "Arc Products", query: "esp32 wroom dev module", description: "Official Arc certified microcontrollers & custom hardware" },
  { id: "controllers", name: "Microcontrollers & Dev Boards", query: "esp32 stm32 rp2040 arduino microcontroller dev board", description: "ESP32, STM32, RP2040, Arduino core processors" },
  { id: "sensors", name: "Sensors & Detectors", query: "sensor bme280 mpu6050 ultrasonic temp distance optical", description: "Environmental, IMU, motion, acoustic & gas sensors" },
  { id: "wireless", name: "Wireless & IoT", query: "wifi bluetooth lora esp32 nrf24 gps zigbee rf", description: "Wi-Fi, Bluetooth, LoRa, GPS, NRF24 & communication modules" },
  { id: "displays", name: "Displays & Optoelectronics", query: "oled display lcd tft 7-segment e-paper screen", description: "OLED, TFT LCD, alphanumeric and graphics screens" },
  { id: "motors", name: "Motors & Drivers", query: "stepper motor servo motor driver bldc relay l298n", description: "Stepper, servo, brushless motors and motor drivers" },
  { id: "power", name: "Power & Battery (BMS)", query: "buck boost voltage regulator tp4056 bms 18650 power supply", description: "Voltage regulators, DC-DC buck/boost, battery chargers" },
  { id: "passives", name: "Passives & Discretes", query: "resistor capacitor diode transistor inductor mosfet", description: "Surface mount & through-hole passive components" },
  { id: "connectors", name: "Connectors & Terminals", query: "jst dupont header terminal block usb audio jack", description: "Headers, JST, terminal blocks, wiring harness" },
  { id: "prototyping", name: "Prototyping & PCBs", query: "breadboard perfboard pcb prototype jumper wire copper", description: "Breadboards, perfboards, copper clads & jumper wires" },
  { id: "tools", name: "Soldering & Lab Tools", query: "soldering iron solder wire multimeter tweezers flux cutter", description: "Soldering stations, multimeters, lab bench gear" },
  { id: "robotics", name: "Robotics & Mechanics", query: "chassis wheel caster bracket pulley servo horn gear", description: "Robot chassis, wheels, aluminum brackets & hardware" },
];

export interface NormalizedProduct {
  id: string;
  variantId?: string;
  sku?: string;
  title: string;
  handle: string;
  price: string;
  numericPrice: number;
  basePrice: string;
  baseNumericPrice: number;
  profitNumeric?: number;
  discountPercent?: number;
  compareAtPrice?: string;
  compareAtNumericPrice?: number;
  image: string;
  images: string[];
  inStock: boolean;
  vendor: string;
  productType?: string;
  tags?: string[];
  link: string;
  description?: string;
  body_html?: string;
  raw?: any;
}

export interface CatalogResponse {
  total: number;
  page: number;
  rawCount?: number;
  products: NormalizedProduct[];
}

/**
 * Normalizes Boost Commerce or direct Shopify product JSON into clean Arc product model with 5% markup
 */
export function normalizeBoostProduct(item: any): NormalizedProduct {
  const variant = item.variants?.[0] || {};
  const rawPrice = parsePriceNumber(item.price_min || item.price || variant.price || 0);
  const markup = calculateMarkup(rawPrice);

  const rawCompareAt = parsePriceNumber(
    item.compare_at_price_min || item.compare_at_price || variant.compare_at_price || 0
  );
  let compareAtPrice: string | undefined = undefined;
  let compareAtNumericPrice: number | undefined = undefined;
  let discountPercent: number | undefined = undefined;

  if (rawCompareAt > rawPrice && rawPrice > 0) {
    const compareMarkup = calculateMarkup(rawCompareAt);
    if (compareMarkup.numeric > markup.numeric) {
      compareAtPrice = compareMarkup.formatted;
      compareAtNumericPrice = compareMarkup.numeric;
      discountPercent =
        typeof item.percent_sale_min === 'number' && item.percent_sale_min > 0
          ? Math.round(item.percent_sale_min)
          : Math.round(((compareMarkup.numeric - markup.numeric) / compareMarkup.numeric) * 100);
    }
  }

  const imagesList: string[] = [];
  if (Array.isArray(item.images_info) && item.images_info.length > 0) {
    imagesList.push(...item.images_info.map((img: any) => typeof img === 'string' ? img : (img.src || '')));
  } else if (Array.isArray(item.images) && item.images.length > 0) {
    imagesList.push(...item.images.map((img: any) => typeof img === 'string' ? img : (img.src || '')));
  } else if (item.image) {
    const src = typeof item.image === 'string' ? item.image : (item.image.src || '');
    if (src) imagesList.push(src);
  }

  const cleanImages = imagesList.filter(Boolean);
  const handle = item.handle || "";
  const directLink = `/electronics/p/${handle}`;
  const rawHtml = item.body_html || item.body || item.description || "";

  const tags = Array.isArray(item.tags)
    ? item.tags
    : (typeof item.tags === 'string' ? item.tags.split(',').map((t: string) => t.trim()).filter(Boolean) : []);

  const resolvedSku = String(
    variant.sku ||
    item.sku ||
    (Array.isArray(item.skus) && item.skus.length > 0 ? item.skus[0] : "") ||
    ""
  );

  return {
    id: String(item.id || variant.id || ""),
    variantId: String(variant.id || item.id || ""),
    sku: resolvedSku,
    title: item.title || "Electronic Component",
    handle,
    price: markup.formatted,
    numericPrice: markup.numeric,
    basePrice: markup.baseFormatted,
    baseNumericPrice: markup.baseNumeric,
    profitNumeric: markup.profitNumeric,
    compareAtPrice,
    compareAtNumericPrice,
    discountPercent,
    image: cleanImages[0] || "https://placehold.co/400x400/27272a/a1a1aa?text=Component",
    images: cleanImages.length > 0 ? cleanImages : ["https://placehold.co/400x400/27272a/a1a1aa?text=Component"],
    inStock: (() => {
      if (item.available === false) return false;
      const isVarInStock = (v: any): boolean => {
        if (!v) return true;
        if (v.available === false) return false;
        if (
          v.inventory_management === 'shopify' &&
          v.inventory_policy !== 'continue' &&
          typeof v.inventory_quantity === 'number' &&
          v.inventory_quantity <= 0
        ) {
          return false;
        }
        return true;
      };
      if (Array.isArray(item.variants) && item.variants.length > 0) {
        return item.available === true
          ? item.variants.some(isVarInStock)
          : isVarInStock(variant);
      }
      return isVarInStock(variant);
    })(),
    vendor: item.vendor && !item.vendor.toLowerCase().includes("quartz") ? item.vendor : "Arc Electronics",
    productType: item.product_type || item.productType || "",
    tags,
    link: directLink,
    description: rawHtml,
    body_html: rawHtml,
    raw: {
      ...item,
      body_html: rawHtml,
    },
  };
}

// ── 2-TIER STALE-WHILE-REVALIDATE (SWR) CACHE + IN-FLIGHT DEDUP + RETRY ────────
interface CacheEntry {
  timestamp: number;
  data: CatalogResponse;
}

const CATALOG_CACHE = new Map<string, CacheEntry>();
const INFLIGHT_CATALOG_REQUESTS = new Map<string, Promise<CatalogResponse>>();
const FRESH_TTL_MS = 15 * 1000;       // 15s burst dedup; always revalidate live stock & price beyond 15s
const STALE_TTL_MS = 30 * 60 * 1000;  // 0ms instant stale hit + silent background refresh
const MAX_CACHE_SIZE = 300;
const SESSION_PREFIX = "arc_qc_v3_";

function setSessionQueryCache(key: string, data: CatalogResponse): void {
  if (typeof sessionStorage === "undefined") return;
  const payload = JSON.stringify({ timestamp: Date.now(), data });
  try {
    sessionStorage.setItem(`${SESSION_PREFIX}${key}`, payload);
  } catch {
    // Evict oldest catalog cache entries on quota overflow and retry once
    try {
      const keys: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(SESSION_PREFIX)) keys.push(k);
      }
      keys.slice(0, Math.max(8, Math.ceil(keys.length / 3))).forEach((k) => {
        sessionStorage.removeItem(k);
      });
      sessionStorage.setItem(`${SESSION_PREFIX}${key}`, payload);
    } catch {}
  }
}

function getSessionQueryCache(key: string): CacheEntry | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(`${SESSION_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry;
    if (parsed && typeof parsed.timestamp === "number" && Date.now() - parsed.timestamp < STALE_TTL_MS) {
      return parsed;
    }
    sessionStorage.removeItem(`${SESSION_PREFIX}${key}`);
  } catch {}
  return null;
}

function writeCatalogMemoryCache(key: string, data: CatalogResponse): void {
  if (CATALOG_CACHE.has(key)) {
    CATALOG_CACHE.delete(key); // refresh LRU order
  } else if (CATALOG_CACHE.size >= MAX_CACHE_SIZE) {
    const oldestKey = CATALOG_CACHE.keys().next().value;
    if (oldestKey) CATALOG_CACHE.delete(oldestKey);
  }
  CATALOG_CACHE.set(key, { timestamp: Date.now(), data });
  setSessionQueryCache(key, data);
}

export function clearCatalogCache(): void {
  CATALOG_CACHE.clear();
  INFLIGHT_CATALOG_REQUESTS.clear();
}

/**
 * Resilient JSON fetch with timeout and single automatic retry on transient 5xx/network errors
 */
async function fetchJsonWithRetry(url: string, timeoutMs: number = 10000): Promise<any> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout(url, {
        headers: { Accept: "application/json" },
        timeoutMs,
      });
      if (res.ok) {
        return await res.json();
      }
      if (res.status === 429) {
        const retryAfterSec = parseFloat(res.headers.get("Retry-After") || "");
        const delayMs = Number.isFinite(retryAfterSec)
          ? Math.min(Math.max(retryAfterSec * 1000, 300), 3000)
          : 500;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        throw new Error("HTTP 429");
      }
      if (res.status >= 400 && res.status < 500) {
        throw new Error(`HTTP ${res.status}`);
      }
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
      if (err instanceof Error && err.message.startsWith("HTTP 4")) {
        throw err;
      }
    }
    if (attempt === 0) {
      await new Promise((r) => setTimeout(r, 280));
    }
  }
  throw lastError;
}

/**
 * Preloads an image URL into browser cache in the background
 */
export function preloadImage(src: string): void {
  if (typeof window !== "undefined" && typeof (window as any).Image === "function" && src && !src.startsWith("data:")) {
    const img = new (window as any).Image();
    img.src = src;
  }
}

/**
 * Executes a fast, deduplicated catalog search with server-side stock & price filtering
 * and 2-tier Stale-While-Revalidate caching.
 */
export async function searchQuartzCatalog(
  options: CatalogSearchOptions & { bypassCache?: boolean } = {}
): Promise<CatalogResponse> {
  const {
    query = "",
    page = 1,
    limit = 24,
    collectionId,
    sort = "relevance",
    inStockOnly = false,
    priceMin,
    priceMax,
    bypassCache = false,
  } = options;

  const safeLimit = Math.min(Math.max(1, limit), BOOST_MAX_LIMIT);
  const mappedSort = mapShopifySortKey(sort);
  const cleanQuery = query.trim();
  const minKey = typeof priceMin === "number" ? priceMin : "";
  const maxKey = typeof priceMax === "number" ? priceMax : "";
  const cacheKey = `${cleanQuery.toLowerCase()}:${page}:${safeLimit}:${collectionId || ""}:${mappedSort}:${inStockOnly}:${minKey}:${maxKey}`;

  if (!bypassCache) {
    // Tier 1: In-Memory RAM Cache (0ms)
    const cached = CATALOG_CACHE.get(cacheKey);
    if (cached) {
      const age = Date.now() - cached.timestamp;
      if (age < FRESH_TTL_MS) {
        return cached.data;
      }
      if (age < STALE_TTL_MS) {
        executeBoostCatalogNetwork(cleanQuery, page, safeLimit, collectionId, mappedSort, inStockOnly, priceMin, priceMax, cacheKey).catch(() => {});
        return cached.data;
      }
    }

    // Tier 2: SessionStorage Persistent Cache (0ms across navigations)
    const persisted = getSessionQueryCache(cacheKey);
    if (persisted) {
      CATALOG_CACHE.set(cacheKey, persisted);
      if (Date.now() - persisted.timestamp >= FRESH_TTL_MS) {
        executeBoostCatalogNetwork(cleanQuery, page, safeLimit, collectionId, mappedSort, inStockOnly, priceMin, priceMax, cacheKey).catch(() => {});
      }
      return persisted.data;
    }
  }

  return executeBoostCatalogNetwork(
    cleanQuery,
    page,
    safeLimit,
    collectionId,
    mappedSort,
    inStockOnly,
    priceMin,
    priceMax,
    cacheKey
  );
}

async function executeBoostCatalogNetwork(
  cleanQuery: string,
  page: number,
  safeLimit: number,
  collectionId: string | number | undefined,
  mappedSort: string,
  inStockOnly: boolean,
  priceMin: number | undefined,
  priceMax: number | undefined,
  cacheKey: string
): Promise<CatalogResponse> {
  const inflight = INFLIGHT_CATALOG_REQUESTS.get(cacheKey);
  if (inflight) return inflight;

  const task = (async (): Promise<CatalogResponse> => {
    const params = new URLSearchParams({
      shop: SHOP_DOMAIN,
      page: String(page),
      limit: String(safeLimit),
      sort: mappedSort,
    });

    if (cleanQuery) params.set("q", cleanQuery);
    if (collectionId) params.set("collection_scope", String(collectionId));

    // Native server-side in-stock filtering (returns exact available total & 100% in-stock pages)
    if (inStockOnly) {
      params.set("product_available", "true");
    }

    // Native server-side price range filtering (Boost expects pf_p_price[]=min:max in base store INR)
    if (typeof priceMin === "number" || typeof priceMax === "number") {
      const rawMin = typeof priceMin === "number" ? Math.max(0, Math.floor(priceMin / ARC_MARKUP_FACTOR)) : 0;
      const rawMax = typeof priceMax === "number" ? Math.ceil(priceMax / ARC_MARKUP_FACTOR) : 999999;
      params.append("pf_p_price[]", `${rawMin}:${rawMax}`);
    }

    const url = `${cleanQuery ? BOOST_SEARCH_URL : BOOST_FILTER_URL}?${params.toString()}`;

    try {
      const data = await fetchJsonWithRetry(url, 10000);
      const rawItems = Array.isArray(data?.products) ? data.products : [];
      let products: NormalizedProduct[] = rawItems.map(normalizeBoostProduct);

      if (inStockOnly) {
        products = products.filter((p: NormalizedProduct) => p.inStock);
      }

      const result: CatalogResponse = {
        total: typeof data?.total_product === "number" ? data.total_product : products.length,
        page,
        rawCount: rawItems.length,
        products,
      };

      writeCatalogMemoryCache(cacheKey, result);
      warmProductMemoryCache(products);

      // Warm first 10 product thumbnails in background
      if (typeof window !== "undefined" && products.length > 0) {
        setTimeout(() => {
          products.slice(0, 10).forEach((p) => {
            if (p.image) preloadImage(p.image);
          });
        }, 50);
      }

      return result;
    } catch (error) {
      // Automatic fallback to Official Shopify Storefront GraphQL API if Boost errors/throttles
      try {
        const fallback = await fetchShopifyCatalogFallbackGraphql({
          query: cleanQuery,
          page,
          limit: safeLimit,
          collectionId,
          sort: mappedSort,
          inStockOnly,
          priceMin,
          priceMax,
        });
        if (fallback.products.length > 0) {
          writeCatalogMemoryCache(cacheKey, fallback);
          warmProductMemoryCache(fallback.products);
          return fallback;
        }
      } catch {}
      console.error("[ArcCatalog] Failed to fetch Quartz components:", error);
      return { total: 0, page, rawCount: 0, products: [] };
    } finally {
      INFLIGHT_CATALOG_REQUESTS.delete(cacheKey);
    }
  })();

  INFLIGHT_CATALOG_REQUESTS.set(cacheKey, task);
  return task;
}

// ── MULTI-TIER PRODUCT DETAILS CACHE (TTL + IN-FLIGHT DEDUP) ──────────────
interface ProductCacheEntry {
  timestamp: number;
  product: NormalizedProduct;
}

const PRODUCT_DETAILS_CACHE = new Map<string, ProductCacheEntry>();
const INFLIGHT_PRODUCT_REQUESTS = new Map<string, Promise<NormalizedProduct | null>>();
const PRODUCT_TTL_MS = 30 * 60 * 1000; // Static metadata (specs/images) fallback TTL
const PRODUCT_DYNAMIC_TTL_MS = 10 * 1000; // Live stock & price must revalidate beyond 10s
const PRODUCT_NOT_FOUND_TTL_MS = 5 * 60 * 1000; // Avoid repeated lookups for removed/invalid IDs
const PRODUCT_SESSION_PREFIX = "arc_prod_v3_";
const NOT_FOUND_PRODUCT_CACHE = new Map<string, number>();

// Purge stale v2 product/query caches (.json-only entries lacking live .js availability) on load
if (typeof sessionStorage !== "undefined") {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k && (k.startsWith("arc_prod_v2_") || k.startsWith("arc_qc_v2_") || /^arc_shelf_.*_v[123]$/.test(k))) {
        sessionStorage.removeItem(k);
      }
    }
  } catch {}
}

function cacheProductEntry(key: string, prod: NormalizedProduct): void {
  const normKey = key.trim().toLowerCase();
  if (!normKey) return;
  const entry: ProductCacheEntry = { timestamp: Date.now(), product: prod };
  PRODUCT_DETAILS_CACHE.set(normKey, entry);
  if (typeof sessionStorage !== "undefined") {
    try {
      sessionStorage.setItem(`${PRODUCT_SESSION_PREFIX}${normKey}`, JSON.stringify(entry));
    } catch {}
  }
}

function cacheProductAllKeys(primaryKey: string, prod: NormalizedProduct): void {
  cacheProductEntry(primaryKey, prod);
  if (prod.id) cacheProductEntry(prod.id, prod);
  if (prod.variantId) cacheProductEntry(prod.variantId, prod);
  if (prod.handle) cacheProductEntry(prod.handle, prod);
  if (prod.sku) cacheProductEntry(prod.sku, prod);
}

function warmProductMemoryCache(products: NormalizedProduct[]): void {
  const now = Date.now();
  for (const prod of products) {
    const entry: ProductCacheEntry = { timestamp: now, product: prod };
    if (prod.id) PRODUCT_DETAILS_CACHE.set(prod.id.trim().toLowerCase(), entry);
    if (prod.variantId) PRODUCT_DETAILS_CACHE.set(prod.variantId.trim().toLowerCase(), entry);
    if (prod.handle) PRODUCT_DETAILS_CACHE.set(prod.handle.trim().toLowerCase(), entry);
    if (prod.sku) PRODUCT_DETAILS_CACHE.set(prod.sku.trim().toLowerCase(), entry);
  }
}

function getPersistedProduct(key: string): NormalizedProduct | null {
  if (typeof sessionStorage !== "undefined") {
    try {
      const raw = sessionStorage.getItem(`${PRODUCT_SESSION_PREFIX}${key}`);
      if (raw) {
        const parsed = JSON.parse(raw) as ProductCacheEntry;
        if (parsed?.product && Date.now() - parsed.timestamp < PRODUCT_TTL_MS) {
          return parsed.product;
        }
      }
    } catch {}
  }
  return null;
}

export function getCachedProductDetails(idOrHandle: string): NormalizedProduct | undefined {
  if (!idOrHandle) return undefined;
  const key = idOrHandle.trim().toLowerCase();

  const mem = PRODUCT_DETAILS_CACHE.get(key);
  if (mem && Date.now() - mem.timestamp < PRODUCT_TTL_MS) {
    return mem.product;
  }

  const persisted = getPersistedProduct(key);
  if (persisted) {
    PRODUCT_DETAILS_CACHE.set(key, { timestamp: Date.now(), product: persisted });
    return persisted;
  }

  return undefined;
}

function isArcControllerIdentifier(cleanKey: string): boolean {
  return (
    cleanKey === "arc-controller-esp32" ||
    cleanKey === "arc-controller" ||
    cleanKey === ARC_CONTROLLER_HANDLE.toLowerCase() ||
    cleanKey === ARC_CONTROLLER_SHOPIFY_ID ||
    cleanKey === ARC_CONTROLLER_VARIANT_ID
  );
}

/**
 * Fetches an individual component by its Shopify Product ID, Variant ID, Handle, or SKU.
 * Primary: Official Shopify Tokenless Storefront GraphQL API (HTTP 200, CORS `*`, zero 404/301 errors).
 * Fallback: Boost Commerce search if Storefront GraphQL fails or misses a fuzzy query.
 */
export async function fetchProductByHandle(handle: string): Promise<NormalizedProduct | null> {
  if (!handle) return null;
  const rawInput = handle.trim();
  const cleanHandle = rawInput.toLowerCase();
  const classified = classifyProductIdentifier(rawInput);
  if (classified.kind === "invalid") return null;

  // Static metadata can be cached (30m), but dynamic stock & price must ALWAYS revalidate live (>10s)
  const memFresh = PRODUCT_DETAILS_CACHE.get(cleanHandle);
  if (memFresh && Date.now() - memFresh.timestamp < PRODUCT_DYNAMIC_TTL_MS) {
    return memFresh.product;
  }

  const notFoundAt = NOT_FOUND_PRODUCT_CACHE.get(cleanHandle);
  if (notFoundAt && Date.now() - notFoundAt < PRODUCT_NOT_FOUND_TTL_MS) {
    return null;
  }

  if (isArcControllerIdentifier(cleanHandle)) {
    const arcProd = createArcControllerProduct();
    cacheProductAllKeys(cleanHandle, arcProd);
    cacheProductEntry("arc-controller-esp32", arcProd);
    return arcProd;
  }

  const inflight = INFLIGHT_PRODUCT_REQUESTS.get(cleanHandle);
  if (inflight) return inflight;

  const task = (async (): Promise<NormalizedProduct | null> => {
    try {
      const staleCached = getCachedProductDetails(cleanHandle);

      // 1. Official Shopify Storefront GraphQL API (single HTTP 200 for Product ID, Variant ID, Handle, or SKU)
      try {
        const gqlProd = await fetchShopifyProductGraphql(rawInput);
        if (gqlProd) {
          NOT_FOUND_PRODUCT_CACHE.delete(cleanHandle);
          cacheProductAllKeys(cleanHandle, gqlProd);
          return gqlProd;
        }
      } catch {
        // Fall through to Boost fallback on transient network error
      }

      // 2. Fallback: Boost Commerce search (for fuzzy queries or if Storefront GraphQL was unreachable)
      try {
        const res = await searchQuartzCatalog({ query: rawInput, limit: 5 });
        const targetSlug = classified.kind === "handle" ? classified.value : "";
        const match = res.products.find(
          (p) =>
            p.handle.toLowerCase() === cleanHandle ||
            (targetSlug ? p.handle.toLowerCase() === targetSlug : false) ||
            p.id === rawInput ||
            p.variantId === rawInput ||
            String(p.sku || "").toLowerCase() === cleanHandle ||
            (Array.isArray(p.raw?.variants) &&
              p.raw.variants.some(
                (v: any) => String(v?.id || "") === rawInput || String(v?.sku || "").toLowerCase() === cleanHandle
              ))
        );
        if (match) {
          NOT_FOUND_PRODUCT_CACHE.delete(cleanHandle);
          cacheProductAllKeys(cleanHandle, match);
          return match;
        }
      } catch {}

      if (staleCached) return staleCached;
      NOT_FOUND_PRODUCT_CACHE.set(cleanHandle, Date.now());
      return null;
    } finally {
      INFLIGHT_PRODUCT_REQUESTS.delete(cleanHandle);
    }
  })();

  INFLIGHT_PRODUCT_REQUESTS.set(cleanHandle, task);
  return task;
}

/**
 * Fetches product metadata by ID, variant ID or handle with multi-tier cache
 */
export async function fetchProductDetailsByIdOrHandle(identifier: string): Promise<NormalizedProduct | null> {
  return fetchProductByHandle(identifier);
}

/**
 * Batches multiple Product IDs, Variant IDs, and Handle slugs into ONE Official Shopify
 * Storefront GraphQL HTTP 200 request (eliminates startup request bursts & 404 console spam).
 */
export async function fetchProductsBatch(
  identifiers: string[],
  options: { revalidateDynamic?: boolean } = {}
): Promise<Map<string, NormalizedProduct>> {
  const results = new Map<string, NormalizedProduct>();
  if (!identifiers || identifiers.length === 0) return results;

  const { revalidateDynamic = false } = options;
  const toFetch: string[] = [];
  const seen = new Set<string>();

  for (const raw of identifiers) {
    const trimmed = String(raw || "").trim();
    const key = trimmed.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);

    if (classifyProductIdentifier(trimmed).kind === "invalid") continue;

    if (isArcControllerIdentifier(key)) {
      const arcProd = createArcControllerProduct();
      cacheProductAllKeys(key, arcProd);
      results.set(key, arcProd);
      continue;
    }

    const notFoundAt = NOT_FOUND_PRODUCT_CACHE.get(key);
    if (notFoundAt && Date.now() - notFoundAt < PRODUCT_NOT_FOUND_TTL_MS) {
      continue;
    }

    const mem = PRODUCT_DETAILS_CACHE.get(key);
    if (mem && Date.now() - mem.timestamp < PRODUCT_DYNAMIC_TTL_MS) {
      results.set(key, mem.product);
      continue;
    }

    if (!revalidateDynamic) {
      const cached = getCachedProductDetails(key);
      if (cached) {
        results.set(key, cached);
        continue;
      }
    }

    toFetch.push(trimmed);
  }

  if (toFetch.length === 0) return results;

  try {
    const fetched = await fetchShopifyProductsBatchGraphql(toFetch);
    for (const raw of toFetch) {
      const key = raw.toLowerCase();
      const prod = fetched.get(key);
      if (prod) {
        NOT_FOUND_PRODUCT_CACHE.delete(key);
        cacheProductAllKeys(key, prod);
        results.set(key, prod);
        if (prod.id) results.set(prod.id.toLowerCase(), prod);
        if (prod.variantId) results.set(prod.variantId.toLowerCase(), prod);
        if (prod.handle) results.set(prod.handle.toLowerCase(), prod);
      } else {
        const stale = getCachedProductDetails(key);
        if (stale) {
          results.set(key, stale);
        } else {
          NOT_FOUND_PRODUCT_CACHE.set(key, Date.now());
        }
      }
    }
  } catch {
    // Graceful bounded fallback if Storefront GraphQL batch fails transiently
    for (let i = 0; i < toFetch.length; i += 4) {
      await Promise.allSettled(
        toFetch.slice(i, i + 4).map(async (id) => {
          const prod = await fetchProductByHandle(id);
          if (prod) results.set(id.toLowerCase(), prod);
        })
      );
    }
  }

  return results;
}

export const ARC_CONTROLLER_SHOPIFY_ID = "8535891607786";
export const ARC_CONTROLLER_VARIANT_ID = "45080070455530";
export const ARC_CONTROLLER_SKU = "DVB-QC3168";
export const ARC_CONTROLLER_HANDLE = "esp32-30-pin-development-board-with-wi-fi-and-bluetooth";
export const ARC_CONTROLLER_BASE_RAW_PRICE = 375;
export const ARC_CONTROLLER_MARKUP = calculateMarkup(ARC_CONTROLLER_BASE_RAW_PRICE, 0.05);
export const ARC_CONTROLLER_PRICE = ARC_CONTROLLER_MARKUP.formatted; // ₹394 (5% markup over Quartz's ₹375)
export const ARC_CONTROLLER_NUMERIC_PRICE = ARC_CONTROLLER_MARKUP.numeric;
export const ARC_CONTROLLER_BASE_PRICE = "₹405.00";
export const ARC_CONTROLLER_BASE_NUMERIC_PRICE = 405;
export const ARC_CONTROLLER_IMAGES = [
  "https://cdn.shopify.com/s/files/1/0300/6424/6919/files/ESP3230PinDevelopmentBoardwithWi-FiandBluetooth_3.jpg?v=1749809648",
  "https://cdn.shopify.com/s/files/1/0300/6424/6919/files/ESP3230PinDevelopmentBoardwithWi-FiandBluetooth_2.jpg?v=1749809648",
  "https://cdn.shopify.com/s/files/1/0300/6424/6919/files/ESP3230PinDevelopmentBoardwithWi-FiandBluetooth_4.jpg?v=1749809648",
  "https://cdn.shopify.com/s/files/1/0300/6424/6919/files/ESP3230PinDevelopmentBoardwithWi-FiandBluetooth.jpg?v=1749809648"
];

/**
 * Generates official Arc Controller product mapped to real Quartz Components ESP32 30 Pin CP2102 Board with 5% margin
 */
export function createArcControllerProduct(baseProduct?: NormalizedProduct): NormalizedProduct {
  const rawBase = baseProduct?.baseNumericPrice || ARC_CONTROLLER_BASE_RAW_PRICE;
  const markup = calculateMarkup(rawBase, 0.05);
  const compareNumeric = Math.max(markup.numeric, Math.ceil(385 * 1.05));
  const comparePrice = `₹${compareNumeric.toLocaleString("en-IN")}`;

  return {
    id: ARC_CONTROLLER_SHOPIFY_ID,
    variantId: ARC_CONTROLLER_VARIANT_ID,
    sku: ARC_CONTROLLER_SKU,
    title: "ESP32 30 Pin CP2102 Development Board with Wi-Fi and Bluetooth",
    handle: ARC_CONTROLLER_HANDLE,
    price: markup.formatted,
    numericPrice: markup.numeric,
    basePrice: comparePrice,
    baseNumericPrice: compareNumeric,
    profitNumeric: markup.profitNumeric,
    image: ARC_CONTROLLER_IMAGES[0],
    images: ARC_CONTROLLER_IMAGES,
    inStock: baseProduct ? baseProduct.inStock : true,
    vendor: "Arc Electronics",
    link: "/electronics/p/esp32-30-pin-development-board-with-wi-fi-and-bluetooth",
    description: "The ESP32 Development Board is a powerful, feature-rich microcontroller module with integrated Wi-Fi and Bluetooth capabilities. Based on the ESP-WROOM-32 SoC with CP2102 USB-to-UART, it supports dual-core 32-bit LX6 processing, 520KB SRAM + 4MB Flash memory, 30-pin layout, and breadboard compatibility. Pre-certified for ARC IDE sovereign wireless BLE bridge and high-speed OTA updates.",
    raw: { 
      ...(baseProduct?.raw || {}), 
      isArcCustom: true, 
      shopifyId: ARC_CONTROLLER_SHOPIFY_ID,
      variantId: ARC_CONTROLLER_VARIANT_ID,
      sku: ARC_CONTROLLER_SKU,
      originalHandle: ARC_CONTROLLER_HANDLE 
    }
  };
}

/**
 * Fetches real-time predictive search suggestions via lightweight CORS-enabled Boost Suggest
 * (4x smaller payload than full Boost search) with automatic fallback and SWR caching.
 */
export async function fetchShopifySuggestions(
  query: string,
  limit: number = 6
): Promise<NormalizedProduct[]> {
  const clean = query.trim();
  if (!clean || clean.length < 2) return [];

  const safeLimit = Math.min(Math.max(1, limit), 12);
  const cacheKey = `suggest:${clean.toLowerCase()}:${safeLimit}`;
  const cached = CATALOG_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < FRESH_TTL_MS) {
    return cached.data.products;
  }

  const inflight = INFLIGHT_CATALOG_REQUESTS.get(cacheKey);
  if (inflight) {
    const r = await inflight;
    return r.products;
  }

  const task = (async (): Promise<CatalogResponse> => {
    // 1. Official Shopify Storefront Predictive Search GraphQL (CORS `*`, zero token, ~100ms)
    try {
      const gqlSuggestions = await fetchShopifyPredictiveSearchGraphql(clean, safeLimit);
      if (gqlSuggestions.length > 0) {
        const result: CatalogResponse = {
          total: gqlSuggestions.length,
          page: 1,
          rawCount: gqlSuggestions.length,
          products: gqlSuggestions,
        };
        CATALOG_CACHE.set(cacheKey, { timestamp: Date.now(), data: result });
        warmProductMemoryCache(gqlSuggestions);
        return result;
      }
    } catch {
      // Fall through cleanly to Boost Suggest
    }

    // 2. Fallback: Boost Commerce Suggest
    try {
      const params = new URLSearchParams({
        shop: SHOP_DOMAIN,
        q: clean,
        product_limit: String(safeLimit),
      });
      const data = await fetchJsonWithRetry(`${BOOST_SUGGEST_URL}?${params.toString()}`, 6000);
      const rawProducts = Array.isArray(data?.products) ? data.products : [];
      const normalized = rawProducts.slice(0, safeLimit).map(normalizeBoostProduct);

      if (normalized.length > 0) {
        const result: CatalogResponse = {
          total: typeof data?.total_product === "number" ? data.total_product : normalized.length,
          page: 1,
          rawCount: normalized.length,
          products: normalized,
        };
        CATALOG_CACHE.set(cacheKey, { timestamp: Date.now(), data: result });
        warmProductMemoryCache(normalized);
        return result;
      }
    } catch {
      // Fallback seamlessly to full Boost search
    }

    try {
      const res = await searchQuartzCatalog({
        query: clean,
        page: 1,
        limit: safeLimit,
        inStockOnly: false,
      });
      const normalized = res.products.slice(0, safeLimit);
      const result: CatalogResponse = {
        total: res.total || normalized.length,
        page: 1,
        rawCount: normalized.length,
        products: normalized,
      };
      CATALOG_CACHE.set(cacheKey, { timestamp: Date.now(), data: result });
      return result;
    } catch (err) {
      console.warn("[catalog] fetchShopifySuggestions error:", err);
      return { total: 0, page: 1, rawCount: 0, products: [] };
    } finally {
      INFLIGHT_CATALOG_REQUESTS.delete(cacheKey);
    }
  })();

  INFLIGHT_CATALOG_REQUESTS.set(cacheKey, task);
  const res = await task;
  return res.products;
}
