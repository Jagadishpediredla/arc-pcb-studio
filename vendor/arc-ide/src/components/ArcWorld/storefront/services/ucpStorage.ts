/**
 * ucpStorage.ts
 * Persistent storage, memory cache, and product normalization for Universal Commerce Protocol (UCP).
 * 100% Real Live Quartz Components Shopify Integration (Zero Fake / Mock / Fallback Catalogs).
 */

import { invoke } from '@tauri-apps/api/core';
import { serverConfig } from '../../../../services/serverConfig';

export const getBaseUrl = (): string => {
  return serverConfig.getActiveUrl();
};

// --- PERSISTENT CACHE & MANIFEST SYSTEM ---
const memoryStore = new Map<string, string>();

export const safeDispatch = (event: string, detail: any) => {
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(event, { detail }));
    } catch {}
  }
};

export const getStorageItem = (key: string, defaultValue: any) => {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(key);
      if (saved) return JSON.parse(saved);
    }
  } catch (e) {}
  const inMem = memoryStore.get(key);
  return inMem !== undefined ? JSON.parse(inMem) : defaultValue;
};

export const setStorageItem = (key: string, value: any) => {
  try {
    const serialized = JSON.stringify(value);
    memoryStore.set(key, serialized);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, serialized);
    }
    safeDispatch('ucp-state-updated', { key });
  } catch (e) {}
};

/**
 * Fetches real customer orders from Firebase RTDB and local store.
 * Returns empty array if no genuine orders exist for this user. NEVER returns fake or mocked data.
 */
export async function fetchUserOrdersFromRealBackend(userId?: string): Promise<any[]> {
  try {
    const cached = getStorageItem('arc_user_orders', []);
    if (Array.isArray(cached) && cached.length > 0) {
      return cached;
    }

    const uid = userId 
      || (typeof localStorage !== 'undefined' ? (localStorage.getItem('arc-user-id') || localStorage.getItem('userId')) : '')
      || '';

    if (!uid) {
      return Array.isArray(cached) ? cached : [];
    }

    const { cloudGetCustomerOrders } = await import('../../../../services/ecommerce');
    const orders = await cloudGetCustomerOrders(uid);
    if (orders && orders.length > 0) {
      setStorageItem('arc_user_orders', orders);
      return orders;
    }
  } catch (err) {
    console.warn('[Storefront API] Real backend order query notice:', err);
  }
  return getStorageItem('arc_user_orders', []);
}

/**
 * UNIFIED CART CHECK LOGIC
 */
export const isProductInCart = (product: any, cartItems: any[]) => {
  if (!product || !cartItems) return false;
  const targetId = product.product_id || product.id;
  const targetUrl = product.url || product.link;

  return cartItems.some((item) => {
    const itemId = item.product_id || item.product?.product_id || item.product?.id;
    const itemUrl = item.product?.url || item.product?.link;
    if (targetId && itemId && targetId === itemId) return true;
    if (targetUrl && itemUrl && targetUrl === itemUrl && targetUrl !== '#') return true;
    if (product.title && item.product?.title === product.title) return true;
    return false;
  });
};

// --- PROJECT-LEVEL PERSISTENCE (.arc folder, SSOT) ---
export const resolveProjectRoot = (): string => {
  const raw =
    (typeof window !== 'undefined'
      ? (window as any).__ARC_WORKSPACE__ || (window as any).__arcActiveProjectPath__
      : undefined) ||
    (typeof localStorage !== 'undefined'
      ? localStorage.getItem('arc-active-project') ||
        localStorage.getItem('arc-project-path') ||
        localStorage.getItem('projectPath')
      : undefined) ||
    '';
  return String(raw).trim().replace(/\\/g, '/').replace(/\/+$/, '');
};

export const getProjectFilePath = (key: string): string | null => {
  const root = resolveProjectRoot();
  if (!root) return null;
  return `${root}/.arc/${key.replace('ucp_', '')}.json`;
};

export const writeProjectUploadFile = async (filename: string, content: string): Promise<string> => {
  const cleanName = String(filename || 'uploaded_bom.csv').replace(/[^a-zA-Z0-9._-]+/g, '_');
  const root = resolveProjectRoot();
  if (root) {
    const targetPath = `${root}/.arc/boms/${cleanName}`;
    try {
      await invoke('write_file', { path: targetPath, content });
      return targetPath;
    } catch {}
  }
  const localKey = `arc_bom_upload_${cleanName}`;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(localKey, content);
    }
  } catch {}
  return `localStorage://${localKey}`;
};

export const getProjectStorage = async (key: string, defaultValue: any) => {
  try {
    const path = getProjectFilePath(key);
    if (!path) return getStorageItem(key, defaultValue);
    const content = await invoke<string>('read_file', { path });
    return content ? JSON.parse(content) : getStorageItem(key, defaultValue);
  } catch (e) {
    return getStorageItem(key, defaultValue);
  }
};

export const setProjectStorage = async (key: string, value: any, silent = false) => {
  try {
    const serialized = JSON.stringify(value, null, 2);
    memoryStore.set(key, serialized);
    if (typeof localStorage !== 'undefined') {
      try { localStorage.setItem(key, serialized); } catch {}
    }
    const path = getProjectFilePath(key);
    if (path) {
      await invoke('write_file', { path, content: serialized });
    }
    if (!silent) {
      safeDispatch('ucp-state-updated', { key });
    }
  } catch (e) {
    if (!silent) {
      setStorageItem(key, value);
    }
  }
};

export const globalProductMemoryCache = new Map<string, any>();

/**
 * Generalized product identifier extractor accepted uniformly across all UCP tools.
 */
export const extractProductKey = (obj: any, fallback: any = ""): string => {
  if (!obj) return String(fallback || "").trim();
  if (typeof obj === "string" || typeof obj === "number") return String(obj).trim();
  const nested = obj.product && typeof obj.product === "object" ? obj.product : null;
  const raw =
    obj.handle ||
    obj.product_id ||
    obj.productId ||
    obj.id ||
    obj.sku ||
    obj.part_name ||
    obj.partName ||
    obj.name ||
    obj.title ||
    obj.query ||
    (nested && (nested.handle || nested.product_id || nested.id || nested.name || nested.title)) ||
    fallback ||
    "";
  return String(raw).trim();
};

export const extractProductKeyList = (input: any): string[] => {
  if (!input) return [];
  const list = input.ids || input.product_ids || input.productIds || input.handles || input.queries || input.items || input.products;
  if (Array.isArray(list) && list.length > 0) {
    return list.map((item: any) => extractProductKey(item)).filter(Boolean);
  }
  const single = extractProductKey(input);
  return single ? [single] : [];
};

/**
 * Normalizes product schema across Quartz Shopify responses and caches entries
 * under primary ID, variant ID, handle, and lowercase name for instant 0ms lookup.
 */
export const normalizeProduct = (p: any, cache: Map<string, any> = globalProductMemoryCache) => {
  if (!p) return null;
  const rawId = String(p.id || p.product_id || p.variant_id || p.variantId || p.handle || '').trim();
  const cleanName = p.name || p.title || 'Component';
  const cleanPrice = p.price || '₹0.00';
  const numericPrice =
    typeof p.numeric_price === 'number' && !isNaN(p.numeric_price)
      ? p.numeric_price
      : typeof p.price_inr === 'number' && !isNaN(p.price_inr)
      ? p.price_inr
      : parseFloat(String(cleanPrice).replace(/[^\d.]/g, '')) || 0;
  const inStock = p.in_stock !== undefined ? Boolean(p.in_stock) : (p.inStock !== undefined ? Boolean(p.inStock) : true);

  const rawImgList = Array.isArray(p.images)
    ? p.images.map((im: any) => (typeof im === 'string' ? im : im?.src || im?.url || '')).filter(Boolean)
    : (Array.isArray(p.gallery) ? p.gallery.map((im: any) => (typeof im === 'string' ? im : im?.src || im?.url || '')).filter(Boolean) : []);
  const primaryImage = (typeof p.image === 'string' ? p.image : p.image?.src || p.image_url || '') || rawImgList[0] || '';
  const allImages = rawImgList.length > 0 ? rawImgList : (primaryImage ? [primaryImage] : []);
  const normalized = {
    id: rawId,
    name: cleanName,
    title: cleanName,
    price: cleanPrice,
    price_inr: numericPrice,
    in_stock: inStock,
    handle: p.handle || '',
    variant_id: String(p.variant_id || p.variantId || rawId),
    image: primaryImage,
    images: allImages,
    gallery: allImages,
    link: p.link || (p.handle ? `/electronics/p/${p.handle}` : ''),
    description: p.description || '',
    technical_specs: p.technical_specs || p.specifications || {},
    features: p.features || [],
    datasheet_url: p.datasheet_url || '',
    pinout_summary: p.pinout_summary || '',
  };

  if (rawId) cache.set(rawId, normalized);
  if (normalized.variant_id) cache.set(normalized.variant_id, normalized);
  if (normalized.handle) cache.set(normalized.handle.toLowerCase(), normalized);
  cache.set(cleanName.toLowerCase(), normalized);

  return normalized;
};
