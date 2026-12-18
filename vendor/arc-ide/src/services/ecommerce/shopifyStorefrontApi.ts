/**
 * Official Shopify Tokenless Storefront GraphQL API Client
 * Endpoint: https://quartzcomponents.com/api/2026-10/graphql.json
 *
 * Uses Shopify's standard public Storefront GraphQL API (CORS `*`, zero token required):
 * - Single & batched hydration by Product ID, Variant ID, Handle, or SKU (`nodes` + `product`)
 * - Zero HTTP 404 console errors (missing/deleted items return HTTP 200 `{ data: null }`)
 * - Official `predictiveSearch`, `search`, and `collection` queries with HTTP 429 retry backoff
 */

import { fetchWithTimeout } from "../../utils/fetchWithTimeout";
import { calculateMarkup, parsePriceNumber } from "./pricing";
import type { CatalogResponse, CatalogSearchOptions, NormalizedProduct } from "./catalog";

export const SHOPIFY_STOREFRONT_DOMAIN = "quartzcomponents.com";
export const SHOPIFY_STOREFRONT_GRAPHQL_URL = `https://${SHOPIFY_STOREFRONT_DOMAIN}/api/2026-10/graphql.json`;

const PLACEHOLDER_IMAGE = "https://placehold.co/400x400/27272a/a1a1aa?text=Component";
const ARC_MARKUP_FACTOR = 1.05;
const BATCH_CHUNK_SIZE = 20;

const PRODUCT_FIELDS_FRAGMENT = `fragment ArcProductFields on Product {
  id handle title vendor productType tags availableForSale descriptionHtml
  featuredImage { url }
  images(first: 8) { edges { node { url } } }
  priceRange { minVariantPrice { amount } }
  compareAtPriceRange { minVariantPrice { amount } }
  variants(first: 15) {
    edges { node { id title sku availableForSale price { amount } compareAtPrice { amount } } }
  }
}`;

export type IdentifierKind =
  | { kind: "numeric"; value: string }
  | { kind: "handle"; value: string }
  | { kind: "sku"; value: string }
  | { kind: "search"; value: string }
  | { kind: "invalid"; value: string };

export function classifyProductIdentifier(rawIdentifier: string): IdentifierKind {
  let candidate = String(rawIdentifier || "").trim();
  if (!candidate || candidate.length < 2) return { kind: "invalid", value: "" };

  const gidMatch = candidate.match(/^gid:\/\/shopify\/(?:Product|ProductVariant)\/(\d+)$/i);
  if (gidMatch?.[1]) return { kind: "numeric", value: gidMatch[1] };

  const urlMatch = candidate.match(/\/(?:products|electronics\/p)\/([^/?#]+)/i);
  if (urlMatch?.[1]) {
    try { candidate = decodeURIComponent(urlMatch[1]).trim(); } catch { candidate = urlMatch[1].trim(); }
  }

  const lower = candidate.toLowerCase();
  if (lower === "undefined" || lower === "null" || lower === "nan") return { kind: "invalid", value: "" };
  if (/^\d+$/.test(candidate)) return { kind: "numeric", value: candidate };
  if (/^[A-Z]{2,6}[-_][A-Z0-9]{2,14}$/.test(candidate)) return { kind: "sku", value: candidate };
  if (/^[a-z0-9][a-z0-9-]*$/.test(lower) && /[a-z]/.test(lower)) return { kind: "handle", value: lower };
  return { kind: "search", value: candidate };
}

export function extractNumericShopifyId(gidOrId: string | number | undefined | null): string {
  const s = String(gidOrId || "").trim();
  if (!s) return "";
  const match = s.match(/(\d+)$/);
  return match ? match[1] : s;
}

async function executeStorefrontGraphql<T = any>(
  query: string,
  variables: Record<string, any> = {},
  timeoutMs: number = 9000
): Promise<T | null> {
  const body = JSON.stringify({ query, variables });
  let lastError: unknown;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchWithTimeout(SHOPIFY_STOREFRONT_GRAPHQL_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body,
        timeoutMs,
      });

      if (res.ok) {
        const json = await res.json();
        return json?.data ? (json.data as T) : null;
      }

      if (res.status === 429) {
        const retryAfterSec = parseFloat(res.headers.get("Retry-After") || "");
        const delayMs = Number.isFinite(retryAfterSec)
          ? Math.min(Math.max(retryAfterSec * 1000, 300), 3000)
          : 450 * (attempt + 1);
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
      }

      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        throw new Error(`Shopify Storefront HTTP ${res.status}`);
      }
      lastError = new Error(`Shopify Storefront HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
      if (err instanceof Error && err.message.startsWith("Shopify Storefront HTTP 4")) throw err;
    }

    if (attempt < 2) await new Promise((r) => setTimeout(r, 320 * (attempt + 1)));
  }

  throw lastError || new Error("Shopify Storefront GraphQL request failed");
}

export function normalizeShopifyGraphqlProduct(node: any, preferredVariantId?: string): NormalizedProduct {
  const rawVariantNodes: any[] = Array.isArray(node?.variants?.edges)
    ? node.variants.edges.map((e: any) => e?.node).filter(Boolean)
    : [];

  const normalizedVariants = rawVariantNodes.map((v: any) => {
    const vId = extractNumericShopifyId(v.id);
    const vPrice = parsePriceNumber(v?.price?.amount ?? 0);
    const vCompare = parsePriceNumber(v?.compareAtPrice?.amount ?? 0);
    return {
      id: vId,
      title: v.title || "Default Title",
      sku: v.sku || "",
      price: String(vPrice),
      compare_at_price: vCompare > 0 ? String(vCompare) : null,
      available: typeof v.availableForSale === "boolean" ? v.availableForSale : true,
    };
  });

  const preferredVariant =
    (preferredVariantId ? normalizedVariants.find((v) => v.id === preferredVariantId) : undefined) ||
    normalizedVariants.find((v) => v.available) ||
    normalizedVariants[0] ||
    null;

  const rawPrice = parsePriceNumber(preferredVariant?.price || node?.priceRange?.minVariantPrice?.amount || 0);
  const markup = calculateMarkup(rawPrice);
  const rawCompareAt = parsePriceNumber(
    preferredVariant?.compare_at_price || node?.compareAtPriceRange?.minVariantPrice?.amount || 0
  );

  let compareAtPrice: string | undefined;
  let compareAtNumericPrice: number | undefined;
  let discountPercent: number | undefined;
  if (rawCompareAt > rawPrice && rawPrice > 0) {
    const compareMarkup = calculateMarkup(rawCompareAt);
    if (compareMarkup.numeric > markup.numeric) {
      compareAtPrice = compareMarkup.formatted;
      compareAtNumericPrice = compareMarkup.numeric;
      discountPercent = Math.round(((compareMarkup.numeric - markup.numeric) / compareMarkup.numeric) * 100);
    }
  }

  const imagesList: string[] = [];
  if (Array.isArray(node?.images?.edges)) {
    for (const edge of node.images.edges) {
      const url = edge?.node?.url;
      if (typeof url === "string" && url.trim()) {
        imagesList.push(url.startsWith("//") ? `https:${url}` : url);
      }
    }
  }
  if (imagesList.length === 0 && node?.featuredImage?.url) {
    const u = String(node.featuredImage.url);
    imagesList.push(u.startsWith("//") ? `https:${u}` : u);
  }

  const productId = extractNumericShopifyId(node?.id);
  const variantId = preferredVariant?.id || productId;
  const handle = String(node?.handle || "");
  const rawHtml = String(node?.descriptionHtml || "");
  const inStock =
    typeof node?.availableForSale === "boolean"
      ? node.availableForSale && (normalizedVariants.length === 0 || normalizedVariants.some((v) => v.available))
      : normalizedVariants.length === 0 || normalizedVariants.some((v) => v.available);
  const tags = Array.isArray(node?.tags) ? node.tags.map(String) : [];

  return {
    id: productId,
    variantId,
    sku: String(preferredVariant?.sku || ""),
    title: String(node?.title || "Electronic Component"),
    handle,
    price: markup.formatted,
    numericPrice: markup.numeric,
    basePrice: markup.baseFormatted,
    baseNumericPrice: markup.baseNumeric,
    profitNumeric: markup.profitNumeric,
    compareAtPrice,
    compareAtNumericPrice,
    discountPercent,
    image: imagesList[0] || PLACEHOLDER_IMAGE,
    images: imagesList.length > 0 ? imagesList : [PLACEHOLDER_IMAGE],
    inStock,
    vendor: node?.vendor && !String(node.vendor).toLowerCase().includes("quartz") ? String(node.vendor) : "Arc Electronics",
    productType: String(node?.productType || ""),
    tags,
    link: `/electronics/p/${handle}`,
    description: rawHtml,
    body_html: rawHtml,
    raw: {
      id: productId,
      handle,
      title: node?.title || "",
      body_html: rawHtml,
      vendor: node?.vendor || "",
      product_type: node?.productType || "",
      tags,
      available: inStock,
      variants: normalizedVariants,
    },
  };
}

export async function fetchShopifyProductGraphql(rawIdentifier: string): Promise<NormalizedProduct | null> {
  const classified = classifyProductIdentifier(rawIdentifier);
  if (classified.kind === "invalid") return null;

  if (classified.kind === "numeric") {
    const query = `${PRODUCT_FIELDS_FRAGMENT}
query ArcGetProductByNumericId($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Product { ...ArcProductFields }
    ... on ProductVariant { id product { ...ArcProductFields } }
  }
}`;
    const data = await executeStorefrontGraphql<{ nodes?: any[] }>(query, {
      ids: [`gid://shopify/Product/${classified.value}`, `gid://shopify/ProductVariant/${classified.value}`],
    });
    for (const node of Array.isArray(data?.nodes) ? data.nodes : []) {
      if (!node) continue;
      if (node.product) return normalizeShopifyGraphqlProduct(node.product, extractNumericShopifyId(node.id));
      if (node.handle || node.title) return normalizeShopifyGraphqlProduct(node);
    }
    return null;
  }

  if (classified.kind === "handle") {
    const query = `${PRODUCT_FIELDS_FRAGMENT}
query ArcGetProductByHandle($handle: String!) {
  product(handle: $handle) { ...ArcProductFields }
}`;
    const data = await executeStorefrontGraphql<{ product?: any }>(query, { handle: classified.value });
    return data?.product ? normalizeShopifyGraphqlProduct(data.product) : null;
  }

  const query = `${PRODUCT_FIELDS_FRAGMENT}
query ArcSearchSingleProduct($q: String!) {
  search(query: $q, first: 5, types: [PRODUCT]) {
    edges { node { ... on Product { ...ArcProductFields } } }
  }
}`;
  const data = await executeStorefrontGraphql<{ search?: { edges?: any[] } }>(query, { q: classified.value });
  const lowerTarget = classified.value.toLowerCase();
  const products = (Array.isArray(data?.search?.edges) ? data.search.edges : [])
    .map((e: any) => e?.node)
    .filter((n: any) => n && n.handle)
    .map((n: any) => normalizeShopifyGraphqlProduct(n));

  return (
    products.find(
      (p) =>
        p.handle.toLowerCase() === lowerTarget ||
        p.id === classified.value ||
        p.variantId === classified.value ||
        (p.sku || "").toLowerCase() === lowerTarget ||
        (Array.isArray(p.raw?.variants) &&
          p.raw.variants.some(
            (v: any) => String(v?.id || "") === classified.value || String(v?.sku || "").toLowerCase() === lowerTarget
          ))
    ) || null
  );
}

export async function fetchShopifyProductsBatchGraphql(
  rawIdentifiers: string[]
): Promise<Map<string, NormalizedProduct>> {
  const resultMap = new Map<string, NormalizedProduct>();
  if (!rawIdentifiers || rawIdentifiers.length === 0) return resultMap;

  const numericItems: Array<{ rawKey: string; id: string }> = [];
  const handleItems: Array<{ rawKey: string; handle: string }> = [];
  const otherItems: Array<{ rawKey: string; raw: string }> = [];
  const seenKeys = new Set<string>();

  for (const raw of rawIdentifiers) {
    const trimmed = String(raw || "").trim();
    const rawKey = trimmed.toLowerCase();
    if (!rawKey || seenKeys.has(rawKey)) continue;
    seenKeys.add(rawKey);

    const classified = classifyProductIdentifier(trimmed);
    if (classified.kind === "numeric") numericItems.push({ rawKey, id: classified.value });
    else if (classified.kind === "handle") handleItems.push({ rawKey, handle: classified.value });
    else if (classified.kind === "sku" || classified.kind === "search") otherItems.push({ rawKey, raw: trimmed });
  }

  const indexProduct = (prod: NormalizedProduct, requestedKey?: string) => {
    if (requestedKey) resultMap.set(requestedKey, prod);
    if (prod.id) resultMap.set(prod.id.toLowerCase(), prod);
    if (prod.variantId) resultMap.set(prod.variantId.toLowerCase(), prod);
    if (prod.handle) resultMap.set(prod.handle.toLowerCase(), prod);
    if (prod.sku) resultMap.set(prod.sku.toLowerCase(), prod);
  };

  const totalChunks = Math.max(
    Math.ceil(numericItems.length / BATCH_CHUNK_SIZE),
    Math.ceil(handleItems.length / BATCH_CHUNK_SIZE)
  );

  for (let c = 0; c < totalChunks; c++) {
    const numChunk = numericItems.slice(c * BATCH_CHUNK_SIZE, (c + 1) * BATCH_CHUNK_SIZE);
    const hdlChunk = handleItems.slice(c * BATCH_CHUNK_SIZE, (c + 1) * BATCH_CHUNK_SIZE);
    if (numChunk.length === 0 && hdlChunk.length === 0) continue;

    const varDefs: string[] = [];
    const fields: string[] = [];
    const variables: Record<string, any> = {};

    if (numChunk.length > 0) {
      varDefs.push("$ids: [ID!]!");
      variables.ids = numChunk.flatMap((it) => [
        `gid://shopify/Product/${it.id}`,
        `gid://shopify/ProductVariant/${it.id}`,
      ]);
      fields.push(`nodes(ids: $ids) { ... on Product { ...ArcProductFields } ... on ProductVariant { id product { ...ArcProductFields } } }`);
    }

    hdlChunk.forEach((it, idx) => {
      varDefs.push(`$h${idx}: String!`);
      variables[`h${idx}`] = it.handle;
      fields.push(`h${idx}: product(handle: $h${idx}) { ...ArcProductFields }`);
    });

    const query = `${PRODUCT_FIELDS_FRAGMENT}
query ArcBatchHydrate(${varDefs.join(", ")}) {
  ${fields.join("\n  ")}
}`;

    try {
      const data = await executeStorefrontGraphql<Record<string, any>>(query, variables, 10000);
      if (!data) continue;

      if (Array.isArray(data.nodes)) {
        for (const node of data.nodes) {
          if (!node) continue;
          if (node.product) {
            const vId = extractNumericShopifyId(node.id);
            indexProduct(normalizeShopifyGraphqlProduct(node.product, vId), vId.toLowerCase());
          } else if (node.handle || node.title) {
            indexProduct(normalizeShopifyGraphqlProduct(node));
          }
        }
      }

      hdlChunk.forEach((it, idx) => {
        const node = data[`h${idx}`];
        if (node && (node.handle || node.title)) {
          indexProduct(normalizeShopifyGraphqlProduct(node), it.rawKey);
        }
      });
    } catch {
      // Unresolved keys handled gracefully by caller
    }
  }

  for (let i = 0; i < otherItems.length; i += 4) {
    await Promise.allSettled(
      otherItems.slice(i, i + 4).map(async (it) => {
        const found = await fetchShopifyProductGraphql(it.raw);
        if (found) indexProduct(found, it.rawKey);
      })
    );
  }

  return resultMap;
}

export async function fetchShopifyPredictiveSearchGraphql(
  queryText: string,
  limit: number = 6
): Promise<NormalizedProduct[]> {
  const clean = queryText.trim();
  if (!clean || clean.length < 2) return [];
  const safeLimit = Math.min(Math.max(1, limit), 10);

  const query = `${PRODUCT_FIELDS_FRAGMENT}
query ArcPredictiveSearch($q: String!, $limit: Int!) {
  predictiveSearch(query: $q, limit: $limit, types: [PRODUCT]) {
    products { ...ArcProductFields }
  }
}`;
  const data = await executeStorefrontGraphql<{ predictiveSearch?: { products?: any[] } }>(
    query,
    { q: clean, limit: safeLimit },
    6000
  );
  return (Array.isArray(data?.predictiveSearch?.products) ? data.predictiveSearch.products : [])
    .filter((p: any) => p && p.handle)
    .slice(0, safeLimit)
    .map((p: any) => normalizeShopifyGraphqlProduct(p));
}

export async function fetchShopifyCatalogFallbackGraphql(
  options: CatalogSearchOptions
): Promise<CatalogResponse> {
  const { query = "", page = 1, limit = 24, collectionId, sort = "relevance", inStockOnly = false, priceMin, priceMax } = options;
  const cleanQuery = query.trim();
  const safeLimit = Math.min(Math.max(1, limit), 50);

  const filters: any[] = [];
  if (inStockOnly) filters.push({ available: true });
  if (typeof priceMin === "number" || typeof priceMax === "number") {
    const priceFilter: Record<string, number> = {};
    if (typeof priceMin === "number") priceFilter.min = Math.max(0, Math.floor(priceMin / ARC_MARKUP_FACTOR));
    if (typeof priceMax === "number") priceFilter.max = Math.ceil(priceMax / ARC_MARKUP_FACTOR);
    filters.push({ price: priceFilter });
  }

  if (cleanQuery) {
    const isPriceSort = sort === "price-asc" || sort === "price-ascending" || sort === "price-desc" || sort === "price-descending";
    const sortKey = isPriceSort ? "PRICE" : "RELEVANCE";
    const reverse = sort === "price-desc" || sort === "price-descending";

    const gql = `${PRODUCT_FIELDS_FRAGMENT}
query ArcFallbackSearch($q: String!, $first: Int!, $sortKey: SearchSortKeys!, $reverse: Boolean!, $filters: [ProductFilter!]) {
  search(query: $q, first: $first, types: [PRODUCT], sortKey: $sortKey, reverse: $reverse, productFilters: $filters) {
    totalCount
    edges { node { ... on Product { ...ArcProductFields } } }
  }
}`;
    const data = await executeStorefrontGraphql<{ search?: { totalCount?: number; edges?: any[] } }>(
      gql,
      { q: cleanQuery, first: safeLimit, sortKey, reverse, filters },
      10000
    );
    const products = (Array.isArray(data?.search?.edges) ? data.search.edges : [])
      .map((e: any) => e?.node)
      .filter((n: any) => n && n.handle)
      .map((n: any) => normalizeShopifyGraphqlProduct(n));

    return {
      total: typeof data?.search?.totalCount === "number" ? data.search.totalCount : products.length,
      page,
      rawCount: products.length,
      products,
    };
  }

  const colId = collectionId ? `gid://shopify/Collection/${collectionId}` : "gid://shopify/Collection/167006535815";
  let sortKey = "BEST_SELLING";
  let reverse = false;
  if (sort === "price-asc" || sort === "price-ascending") { sortKey = "PRICE"; reverse = false; }
  else if (sort === "price-desc" || sort === "price-descending") { sortKey = "PRICE"; reverse = true; }
  else if (sort === "title-asc" || sort === "title-ascending") { sortKey = "TITLE"; reverse = false; }
  else if (sort === "title-desc" || sort === "title-descending") { sortKey = "TITLE"; reverse = true; }
  else if (sort === "created-desc" || sort === "created-descending" || sort === "newest") { sortKey = "CREATED"; reverse = true; }

  const gql = `${PRODUCT_FIELDS_FRAGMENT}
query ArcFallbackCollection($id: ID!, $first: Int!, $sortKey: ProductCollectionSortKeys!, $reverse: Boolean!, $filters: [ProductFilter!]) {
  collection(id: $id) {
    products(first: $first, sortKey: $sortKey, reverse: $reverse, filters: $filters) {
      edges { node { ...ArcProductFields } }
    }
  }
}`;
  const data = await executeStorefrontGraphql<{ collection?: { products?: { edges?: any[] } } }>(
    gql,
    { id: colId, first: safeLimit, sortKey, reverse, filters },
    10000
  );
  const products = (Array.isArray(data?.collection?.products?.edges) ? data.collection.products.edges : [])
    .map((e: any) => e?.node)
    .filter((n: any) => n && n.handle)
    .map((n: any) => normalizeShopifyGraphqlProduct(n));

  return { total: products.length, page, rawCount: products.length, products };
}
