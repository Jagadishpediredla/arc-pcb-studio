/**
 * api.ts
 * Universal Commerce Protocol (UCP) execute router and storefront service adapter.
 * 100% Real Live Quartz Components Shopify Integration (Zero Fake / Mock / Fallback Catalogs).
 *
 * Modularized into:
 *  - ucpStorage.ts: LocalStorage/Memory sync, project .arc storage, product normalization
 *  - ucpCatalogActions.ts: Catalog search, deep component specs, side-by-side comparison
 *  - ucpBomActions.ts: BOM manifest processing, parts quotes, inventory tracking & delta
 *  - ucpCartOrderActions.ts: Cart CRUD, checkout URLs, live tracking & order history
 */

import {
  getBaseUrl,
  isProductInCart,
  getStorageItem,
  setStorageItem,
  getProjectStorage,
  safeDispatch,
  extractProductKeyList,
  globalProductMemoryCache,
} from './ucpStorage';
import { handleCatalogAction } from './ucpCatalogActions';
import { resolveCatalogProduct } from './ucpProductResolver';
import { handleBomAction } from './ucpBomActions';
import { handleCartOrderAction } from './ucpCartOrderActions';

// Re-export common utilities for backward compatibility
export { getBaseUrl, isProductInCart };

export const safeFetch = async (url: string, options: RequestInit) => {
  if (url === '/ucp/execute' || url.endsWith('/ucp/execute')) {
    try {
      const { action, input } = JSON.parse(options.body as string);
      const stored = getStorageItem('ucp_product_cache', {});
      for (const [k, v] of Object.entries(stored)) {
        globalProductMemoryCache.set(k, v);
      }
      const cache = globalProductMemoryCache;

      // 1. Try Catalog & Discovery Actions
      const catalogRes = await handleCatalogAction(action, input, cache);
      if (catalogRes !== null) return catalogRes;

      // 2. Try BOM & Inventory Actions
      const bomRes = await handleBomAction(action, input, cache);
      if (bomRes !== null) return bomRes;

      // 3. Try Cart, Checkout & Order Tracking Actions
      const cartRes = await handleCartOrderAction(action, input, cache);
      if (cartRes !== null) return cartRes;

      // 4. Try UI Modal Actions
      if (action === 'show_ui_modal' || action === 'shoppee_show_modal') {
    const modalType = String(input?.type || input?.modalType || 'product').toLowerCase();
    const rawIdList: string[] = extractProductKeyList(input);

    const resolvedProducts = (
      await Promise.all(rawIdList.map(async (k: string) => (await resolveCatalogProduct(k, cache))?.product || null))
    ).filter(Boolean);
    setStorageItem('ucp_product_cache', Object.fromEntries(cache));

    const firstProd: any = resolvedProducts[0] || null;
    if (typeof window !== 'undefined') {
      if (modalType === 'basket' || modalType === 'cart') {
        safeDispatch('open-basket-inspect', { title: input.title || 'Arc Electronics Basket', products: resolvedProducts });
      } else if (modalType === 'compare' || modalType === 'comparison') {
        safeDispatch('open-comparison-inspect', { title: input.title || 'Component Comparison', products: resolvedProducts });
      } else if (modalType === 'bom') {
        safeDispatch('arc-open-bom', {});
      } else if (modalType === 'favorites' || modalType === 'wishlist') {
        safeDispatch('arc-open-favorites', {});
      } else if (modalType === 'inventory') {
        const inv = (await getProjectStorage('ucp_baskets', {}))?.Inventory || { items: [] };
        safeDispatch('open-inventory-inspect', inv);
      } else {
        if (!firstProd && rawIdList.length > 0) {
          return { status: "error", message: `Product '${rawIdList[0]}' not found to display in modal.` };
        }
        safeDispatch('open-product-inspect', firstProd || input);
      }
    }

    const ssotBaskets = (modalType === 'basket' || modalType === 'cart' || modalType === 'inventory')
      ? await getProjectStorage('ucp_baskets', {})
      : null;
    const basketSnapshot = modalType === 'basket' || modalType === 'cart'
      ? (ssotBaskets?.Main?.items || [])
      : (modalType === 'inventory' ? (ssotBaskets?.Inventory?.items || []) : null);

    return {
      status: "success",
      displayed: true,
      modalType,
      productId: firstProd?.handle || firstProd?.id || (input.id ?? null),
      product_name: firstProd?.name || null,
      resolved_count: basketSnapshot !== null ? basketSnapshot.length : resolvedProducts.length,
      ...(basketSnapshot !== null ? {
        basket_items: basketSnapshot.map((it: any) => ({
          handle: it.product?.handle || it.product_id,
          name: it.product?.name || it.product?.title,
          qty: it.qty,
          price: it.product?.price
        }))
      } : {}),
      ...(resolvedProducts.length > 0 ? {
        items: resolvedProducts.map((p: any) => ({ handle: p.handle || p.id, name: p.name, price: p.price }))
      } : {})
    };
  }

    throw new Error(`UCP action not implemented: ${action}`);
    } catch (e: any) {
      return { status: "error", message: e.message };
    }
  }

  const res = await fetch(url.startsWith('http') ? url : `${getBaseUrl()}${url}`, options);
  return res.json();
};

export const executeUcpAction = async (action: string, input: any) => {
  return safeFetch('/ucp/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, input }),
  });
};
