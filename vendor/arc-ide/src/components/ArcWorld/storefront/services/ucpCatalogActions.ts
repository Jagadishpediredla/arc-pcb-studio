/**
 * ucpCatalogActions.ts
 * Catalog search (parallelized), deep component specs (with auto-extracted technical_specs & explicit not_found),
 * and spec-rich side-by-side comparison for UCP storefront.
 */

import {
  safeDispatch,
  setStorageItem,
  normalizeProduct,
  extractProductKey,
  extractProductKeyList,
  globalProductMemoryCache,
} from "./ucpStorage";
import { resolveCatalogProduct } from "./ucpProductResolver";

export async function handleCatalogAction(
  action: string,
  input: any,
  cache: Map<string, any> = globalProductMemoryCache
): Promise<any | null> {
  // --- TOOL: SEARCH PRODUCTS (Parallel Multi-Query) ---
  if (action === "shoppee_search_products" || action === "search_products") {
    const { query, queries, limit, in_stock_only, sort, sort_by, page = 1 } = input || {};
    const searchTerms: string[] = Array.isArray(queries) && queries.length > 0
      ? queries.map((q: any) => String(q || "").trim()).filter(Boolean)
      : (query ? [String(query).trim()] : []);

    if (searchTerms.length === 0) {
      return {
        status: "error",
        message: "Provide a non-empty 'query' or 'queries' array to search products.",
      };
    }

    const maxLimit = limit ? Math.min(Number(limit), 25) : 10;
    try {
      const { searchQuartzCatalog } = await import("../../../../services/ecommerce/catalog");
      const allBatchResults: Record<string, any[]> = {};
      const allBatchTotals: Record<string, number> = {};

      await Promise.all(
        searchTerms.map(async (cleanQuery) => {
          const sortKey = sort || sort_by || 'relevance';
          const isPriceSort = sortKey === 'price_asc' || sortKey === 'price-ascending' || sortKey === 'price_desc' || sortKey === 'price-descending';
          const mappedSort = isPriceSort ? 'relevance' : sortKey;
          const fetchLimit = isPriceSort ? Math.max(maxLimit * 3, 24) : Math.max(maxLimit, 4);
          const liveRes = await searchQuartzCatalog({
            query: cleanQuery,
            page,
            limit: fetchLimit,
            inStockOnly: Boolean(in_stock_only),
            sort: mappedSort,
          });
          if (!liveRes || !Array.isArray(liveRes.products)) {
            throw new Error(`Failed to query Arc Electronics live catalog for '${cleanQuery}'.`);
          }
          let candidates = [...liveRes.products];
          // Generalized relevance guard: if query contains specific model tokens (alphanumeric with digits like esp32-s3, bme280, sg90),
          // drop unrelated catalog spillover when genuine matches exist.
          const modelTokens = cleanQuery.toLowerCase().match(/[a-z]+[0-9][a-z0-9-]*/g) || [];
          if (modelTokens.length > 0 && candidates.length > 1) {
            const exactModelHits = candidates.filter((p: any) => {
              const norm = (String(p.title || "") + " " + String(p.handle || "")).toLowerCase();
              const compact = norm.replace(/[^a-z0-9]/g, "");
              return modelTokens.every((mt) => norm.includes(mt) || compact.includes(mt.replace(/[^a-z0-9]/g, "")));
            });
            if (exactModelHits.length > 0) {
              candidates = exactModelHits;
            }
          }
          if (isPriceSort) {
            const qTokens = cleanQuery.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter((t) => t.length >= 2);
            if (qTokens.length > 0) {
              // Generalized relevance guard: prefer items where the query matches the primary subject
              // before " for " / " compatible with " over accessory compatibility tails (e.g. "Horn for Servo Motor")
              const primaryMatches = candidates.filter((p: any) => {
                const titleLower = String(p.title || '').toLowerCase();
                const primarySubject = titleLower.split(/\s+(?:for|compatible\s+with)\s+/)[0] || titleLower;
                return qTokens.every((t) => primarySubject.includes(t));
              });
              if (primaryMatches.length > 0) {
                candidates = primaryMatches;
              } else {
                const strictMatches = candidates.filter((p: any) => {
                  const text = (String(p.title || '') + ' ' + String(p.handle || '')).toLowerCase();
                  return qTokens.every((t) => text.includes(t));
                });
                if (strictMatches.length > 0) {
                  candidates = strictMatches;
                }
              }
            }
            const asc = sortKey === 'price_asc' || sortKey === 'price-ascending';
            candidates.sort((a: any, b: any) => {
              const pa = Number(a.numericPrice ?? String(a.price || '0').replace(/[^0-9.]/g, '')) || 0;
              const pb = Number(b.numericPrice ?? String(b.price || '0').replace(/[^0-9.]/g, '')) || 0;
              return asc ? pa - pb : pb - pa;
            });
          }
          allBatchTotals[cleanQuery] = candidates.length;
          allBatchResults[cleanQuery] = candidates.slice(0, maxLimit).map((p: any) => {
            const full = normalizeProduct(
              {
                id: String(p.id || p.variantId),
                variant_id: String(p.variantId || p.id),
                name: p.title,
                title: p.title,
                handle: p.handle,
                price: p.price,
                numeric_price: p.numericPrice,
                in_stock: p.inStock,
                image: p.image,
                images: p.images,
                link: p.link || `/electronics/p/${p.handle}`,
                description: p.description,
              },
              cache
            )!;
            return {
              id: full.id,
              handle: full.handle || full.id,
              name: full.name,
              price: full.price,
              price_inr: full.price_inr,
              in_stock: full.in_stock,
            };
          });
        })
      );

      setStorageItem("ucp_product_cache", Object.fromEntries(cache));

      if (Array.isArray(queries) && queries.length > 1) {
        return {
          status: "success",
          output: {
            total_queries: searchTerms.length,
            total_found_by_query: allBatchTotals,
            results: allBatchResults,
          },
        };
      }

      const singleList = allBatchResults[searchTerms[0]] || [];
      const realTotal = allBatchTotals[searchTerms[0]] ?? singleList.length;
      return {
        status: "success",
        output: {
          query: searchTerms[0],
          total_found: realTotal,
          returned_count: singleList.length,
          products: singleList,
        },
      };
    } catch (e: any) {
      console.error("Arc Electronics search error:", e);
      return { status: "error", message: `Arc Electronics search failed: ${e?.message || e}` };
    }
  }

  // --- TOOL: GET DETAILS (Structured Specs + Explicit not_found) ---
  if (action === "shoppee_get_product_details" || action === "get_product_details" || action === "shoppee_component_intel") {
    const rawTargets = input?.product_ids || input?.ids || input?.handles || input?.queries;
    const formatDetail = (p: any, matchedVia: string) => {
      const imgs = Array.isArray(p.images) && p.images.length > 0
        ? p.images
        : (Array.isArray(p.gallery) && p.gallery.length > 0 ? p.gallery : (p.image ? [p.image] : []));
      return {
        id: p.id,
        handle: p.handle || p.id,
        name: p.name,
        title: p.title || p.name,
        price: p.price,
        price_inr: p.price_inr,
        price_verified: true,
        in_stock: p.in_stock,
        matched_via: matchedVia,
        image: p.image || imgs[0] || "",
        images: imgs,
        gallery: imgs,
        description: p.description,
        technical_specs: p.technical_specs || {},
        features: p.features || [],
        datasheet_url: p.datasheet_url || "",
        pinout_summary: p.pinout_summary || "",
      };
    };

    if (Array.isArray(rawTargets) && rawTargets.length > 0) {
      const resolved = await Promise.all(
        rawTargets.map(async (t: any) => ({ key: String(t), hit: await resolveCatalogProduct(t, cache, { includeIntel: true }) }))
      );
      setStorageItem("ucp_product_cache", Object.fromEntries(cache));

      const products = resolved.filter((r) => r.hit).map((r) => formatDetail(r.hit!.product, r.hit!.matchedVia));
      const notFound = resolved.filter((r) => !r.hit).map((r) => r.key);

      if (products.length === 0) {
        return {
          status: "error",
          message: `None of the requested components were found in the Arc Electronics catalog: ${JSON.stringify(notFound)}`,
        };
      }
      return {
        status: notFound.length > 0 ? "partial_success" : "success",
        output: {
          total_products: products.length,
          found_count: products.length,
          not_found_count: notFound.length,
          products,
          ...(notFound.length > 0 ? { not_found: notFound } : {}),
        },
      };
    }

    const target = extractProductKey(input);
    if (!target) {
      return { status: "error", message: "Missing required parameter 'id' or 'ids' for get_product_details." };
    }
    const hit = await resolveCatalogProduct(target, cache, { includeIntel: true });
    setStorageItem("ucp_product_cache", Object.fromEntries(cache));
    if (!hit) {
      return { status: "error", message: `Product '${target}' was not found in the live Arc Electronics catalog.` };
    }
    return { status: "success", output: formatDetail(hit.product, hit.matchedVia) };
  }

  // --- TOOL: COMPARE PRODUCTS (Spec-Rich Side-by-Side Comparison Matrix) ---
  if (action === "compare_products") {
    const ids = extractProductKeyList(input);
    if (!Array.isArray(ids) || ids.length < 2) {
      return { status: "error", message: "compare_products requires at least 2 product IDs, handles, or names in 'ids'." };
    }

    const resolved = await Promise.all(
      ids.map(async (k: any) => ({ key: String(k), hit: await resolveCatalogProduct(k, cache, { hydrateFull: true }) }))
    );
    const productsList = resolved.filter((r) => r.hit).map((r) => r.hit!.product);
    const notFound = resolved.filter((r) => !r.hit).map((r) => r.key);

    if (productsList.length < 2) {
      return {
        status: "error",
        message: `Could not resolve at least 2 products for comparison. Resolved ${productsList.length} of ${ids.length}.${notFound.length ? " Not found: " + notFound.join(", ") : ""}`,
      };
    }
    setStorageItem("ucp_product_cache", Object.fromEntries(cache));

    // Note: Do not auto-shift UI on compare_products; only show_ui_modal shifts UI when requested by user.

    const summarizeSpecs = (p: any) => {
      const entries = Object.entries(p.technical_specs || {}).slice(0, 4).map(([k, v]) => `${k}: ${v}`);
      if (entries.length > 0) return entries.join("; ");
      if (Array.isArray(p.features) && p.features.length > 0) return p.features.slice(0, 2).join("; ");
      return String(p.description || "").slice(0, 100);
    };

    // Build unified synonym-aware, gap-flagged spec matrix so catalog-present specs align across products
    const canonicalizeSpecKey = (rawKey: string): string => {
      const k = rawKey.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
      if (/^(chipset|mcu|microcontroller|processor|controller|soc|ic)$/.test(k)) return "Microcontroller";
      if (/^(operating voltage|supply voltage|working voltage|logic voltage|voltage)$/.test(k)) return "Operating Voltage";
      if (/^(input voltage|input voltage recommended|recommended input voltage|power supply|vin)$/.test(k)) return "Input Voltage";
      if (/^(wifi|wi fi|wi fi protocol|wireless|wireless protocol|connectivity)$/.test(k)) return "Wireless / Connectivity";
      if (/^(clock speed|cpu frequency|frequency|clock frequency)$/.test(k)) return "Clock Speed";
      if (/^(flash|flash memory|program memory)$/.test(k)) return "Flash Memory";
      if (/^(dimensions|size|board dimensions|pcb size)$/.test(k)) return "Dimensions";
      if (/^(digital i o|digital pins|gpio|gpio pins)$/.test(k)) return "GPIO / Digital Pins";
      return rawKey.trim();
    };
    const normalizedSpecsByProd = productsList.map((p: any) => {
      const mapped: Record<string, string> = {};
      for (const [rawK, rawV] of Object.entries(p.technical_specs || {})) {
        const valStr = rawV !== undefined && rawV !== null ? String(rawV).trim() : "";
        if (!valStr) continue;
        const canon = canonicalizeSpecKey(rawK);
        if (!mapped[canon]) mapped[canon] = valStr;
      }
      return mapped;
    });
    const allSpecKeys = Array.from(new Set(normalizedSpecsByProd.flatMap((m) => Object.keys(m)))).slice(0, 14);
    const specMatrix: Record<string, Record<string, string>> = {};
    for (const key of allSpecKeys) {
      specMatrix[key] = {};
      productsList.forEach((p: any, idx: number) => {
        const val = normalizedSpecsByProd[idx]?.[key];
        specMatrix[key][p.handle || p.id] = val ? val : "— (not published)";
      });
    }
    const header = "HANDLE | NAME | PRICE_INR | IN_STOCK | KEY_SPECS\n";
    const rows = productsList
      .map((p: any) => `${p.handle || p.id} | ${(p.name || p.title).slice(0, 60)} | ${p.price_inr ?? p.price} | ${p.in_stock ? "In Stock" : "Out of Stock"} | ${summarizeSpecs(p)}`)
      .join("\n");

    return {
      status: notFound.length > 0 ? "partial_success" : "success",
      output: {
        total_items: productsList.length,
        found_count: productsList.length,
        not_found_count: notFound.length,
        live_verified_at: new Date().toISOString(),
        comparison_table: header + rows,
        spec_matrix: specMatrix,
        ...(notFound.length > 0 ? { not_found: notFound } : {}),
        products: productsList.map((p) => ({
          id: p.id,
          handle: p.handle || p.id,
          name: p.name,
          price: p.price,
          price_inr: p.price_inr,
          in_stock: p.in_stock,
          technical_specs: p.technical_specs || {},
          features: p.features || [],
        })),
      },
    };
  }

  return null;
}
