// Direct RTDB communication from Arc IDE is strictly eliminated.
// All cart, wishlist, and order persistence routes via the Go server API.
import { CompactCartItem, StoredOrderItem, StoredOrder } from "./types";
import { getCachedProductDetails, fetchProductsBatch, NormalizedProduct } from "./catalog";
import { cleanKey } from "./rtdbCommon";
import {
  cloudSaveCart,
  cloudGetUserCart,
  cloudSaveWishlist,
  cloudGetUserWishlist,
  cloudGetCustomerOrders
} from "./rtdbCloudClient";
import { fromCompactOrder } from "./rtdbOrderCompression";

const LAST_SYNCED_CART_HASH = new Map<string, string>();
const LAST_SYNCED_WISHLIST_HASH = new Map<string, string>();

export async function saveUserCart(
  _db: any,
  uid: string,
  items: CompactCartItem[]
): Promise<void> {
  if (!uid) return;
  const cleanUid = cleanKey(uid);
  const compact = (items || []).map(it => ({
    id: String(it.id || it.vId || ""),
    vId: it.vId ? String(it.vId) : undefined,
    qty: Number(it.qty || 1),
    ...(it.price ? { price: Number(it.price) } : {})
  }));

  const hash = JSON.stringify(compact);

  // 1. Instant local storage update
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(`arc_cart_${cleanUid}`, hash);
    } catch {}
  }

  // 2. Diff check
  if (LAST_SYNCED_CART_HASH.get(cleanUid) === hash) {
    return;
  }
  LAST_SYNCED_CART_HASH.set(cleanUid, hash);

  // 3. Save via Go Cloud API
  await cloudSaveCart(uid, compact).catch(err => {
    console.warn("[CloudCart] saveUserCart warning:", err.message);
  });
}

export function getLocalUserCart(uid: string): CompactCartItem[] {
  if (!uid) return [];
  const cleanUid = cleanKey(uid);
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(`arc_cart_${cleanUid}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      }
    } catch {}
  }
  return [];
}

export async function getUserCart(
  _db: any,
  uid: string
): Promise<CompactCartItem[]> {
  if (!uid) return [];
  const cleanUid = cleanKey(uid);

  // 1. Fetch from Go Cloud API
  try {
    const cloudItems = await cloudGetUserCart(uid);
    if (cloudItems && cloudItems.length > 0) {
      if (typeof localStorage !== "undefined") {
        try {
          localStorage.setItem(`arc_cart_${cleanUid}`, JSON.stringify(cloudItems));
        } catch {}
      }
      return cloudItems;
    }
  } catch {}

  // 2. LocalStorage fallback
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(`arc_cart_${cleanUid}`);
      return raw ? JSON.parse(raw) : [];
    } catch {}
  }
  return [];
}

export function subscribeUserCart(
  _db: any,
  uid: string,
  callback: (items: CompactCartItem[]) => void
): () => void {
  if (!uid) return () => {};
  let active = true;
  getUserCart(null, uid).then(items => {
    if (active) callback(items);
  }).catch(() => {});
  return () => { active = false; };
}

export async function saveUserWishlist(
  _db: any,
  uid: string,
  productIds: string[]
): Promise<void> {
  if (!uid) return;
  const cleanUid = cleanKey(uid);
  const distinctIds = Array.from(new Set(productIds.map(String).filter(Boolean))).sort();
  const hash = JSON.stringify(distinctIds);

  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(`arc_wishlist_${cleanUid}`, hash);
    } catch {}
  }

  if (LAST_SYNCED_WISHLIST_HASH.get(cleanUid) === hash) {
    return;
  }
  LAST_SYNCED_WISHLIST_HASH.set(cleanUid, hash);

  await cloudSaveWishlist(uid, distinctIds).catch(err => {
    console.warn("[CloudWishlist] saveUserWishlist warning:", err.message);
  });
}

export async function getUserWishlist(
  _db: any,
  uid: string
): Promise<string[]> {
  if (!uid) return [];
  const cleanUid = cleanKey(uid);

  // 1. Fetch from Go Cloud API
  try {
    const cloudWishes = await cloudGetUserWishlist(uid);
    if (cloudWishes && cloudWishes.length > 0) {
      if (typeof localStorage !== "undefined") {
        try {
          localStorage.setItem(`arc_wishlist_${cleanUid}`, JSON.stringify(cloudWishes));
        } catch {}
      }
      return cloudWishes;
    }
  } catch {}

  // 2. LocalStorage fallback
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(`arc_wishlist_${cleanUid}`);
      return raw ? JSON.parse(raw) : [];
    } catch {}
  }
  return [];
}

export function subscribeUserWishlist(
  _db: any,
  uid: string,
  callback: (productIds: string[]) => void
): () => void {
  if (!uid) return () => {};
  let active = true;
  getUserWishlist(null, uid).then(wishes => {
    if (active) callback(wishes);
  }).catch(() => {});
  return () => { active = false; };
}

export function subscribeCustomerOrders(
  _db: any,
  uid: string,
  callback: (orders: StoredOrder[]) => void
): () => void {
  if (!uid) return () => {};
  let active = true;
  cloudGetCustomerOrders(uid).then(orders => {
    if (active && orders) callback(orders);
  }).catch(() => {});
  return () => { active = false; };
}

export async function hydrateCartWithShopify(
  cart: CompactCartItem[]
): Promise<StoredOrderItem[]> {
  if (!cart || cart.length === 0) return [];

  const uncachedIds = new Set<string>();
  cart.forEach(item => {
    const id = item.id || item.vId;
    if (id && !getCachedProductDetails(id)) {
      uncachedIds.add(id);
    }
  });

  if (uncachedIds.size > 0) {
    try {
      await fetchProductsBatch(Array.from(uncachedIds));
    } catch {}
  }

  return cart.map((item) => {
    const id = String(item.id || item.vId || "");
    const variantId = item.vId ? String(item.vId) : id;
    const details = getCachedProductDetails(id) || getCachedProductDetails(variantId);

    const numericPrice = typeof item.price === "number" ? item.price : (details?.numericPrice || 0);
    const price = `₹${numericPrice}`;

    return {
      id,
      variantId,
      title: details?.title || `Component #${id}`,
      price,
      numericPrice,
      baseNumericPrice: details?.baseNumericPrice || Math.round(numericPrice / 1.05),
      qty: Number(item.qty || 1),
      image: details?.image || "https://placehold.co/400x400/27272a/a1a1aa?text=Component",
      link: details?.link || "",
      sku: details?.sku
    };
  });
}

export async function hydrateWishlistWithShopify(
  productIds: string[]
): Promise<NormalizedProduct[]> {
  if (!productIds || productIds.length === 0) return [];

  const uncachedIds = new Set<string>();
  productIds.forEach(id => {
    if (id && !getCachedProductDetails(id)) {
      uncachedIds.add(id);
    }
  });

  if (uncachedIds.size > 0) {
    try {
      await fetchProductsBatch(Array.from(uncachedIds));
    } catch {}
  }

  const results: NormalizedProduct[] = [];
  productIds.forEach(id => {
    const details = getCachedProductDetails(id);
    if (details) results.push(details);
  });
  return results;
}
