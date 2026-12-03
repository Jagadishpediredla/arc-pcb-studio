/**
 * rtdbOrderCompression.ts
 * Compact serialization and order operations.
 * Direct RTDB communication from Arc IDE is strictly eliminated.
 * All order and fulfillment operations route via the sovereign Go cloud API.
 */

import {
  ShippingAddress,
  StoredOrder,
  StoredOrderItem,
  FulfillmentOrder,
  CompactOrder,
  CompactOrderItem,
} from "./types";
import {
  fetchProductsBatch,
  getCachedProductDetails,
} from "./catalog";
import {
  cleanKey,
  CACHE_KEY_COMPLETED,
  CACHE_TTL_MS,
  invalidateMasterCache,
} from "./rtdbCommon";
import { 
  cloudUpdateFulfillmentStatus, 
  cloudSaveCustomerOrder, 
  cloudGetCustomerOrders,
  cloudGetFulfillmentQueue 
} from "./rtdbCloudClient";

/**
 * Converts rich order object into minimal, lightweight JSON for RTDB.
 * Eliminates redundant image URLs, titles, web links, and descriptions.
 * Payload is reduced from ~5 KB to ~250 bytes (>95% Firebase cost reduction).
 */
export function toCompactOrder(order: StoredOrder | FulfillmentOrder): CompactOrder {
  const addr = order.shippingAddress;
  const addressLine = [addr?.addressLine1, addr?.addressLine2, addr?.landmark]
    .filter(Boolean)
    .join(", ")
    .trim();

  const compactItems: CompactOrderItem[] = (order.items || []).map((it) => ({
    id: String(it.id || it.variantId || ""),
    vId: it.variantId ? String(it.variantId) : undefined,
    qty: Number(it.qty || 1),
    price: Number(it.numericPrice || (it.price ? parseFloat(String(it.price).replace(/[^\d.]/g, "")) : 0) || 0),
    handle: (it as any).handle,
  }));

  return {
    orderId: order.orderId,
    userId: (order as FulfillmentOrder).userId || (order as any).userEmail || "anonymous",
    userEmail: (order as FulfillmentOrder).userEmail,
    userDisplayName: (order as FulfillmentOrder).userDisplayName || addr?.fullName,
    name: addr?.fullName || (order as FulfillmentOrder).userDisplayName || "Customer",
    phone: addr?.phone || (order as any).phone || "",
    pin: addr?.pincode || "",
    city: addr?.city || "",
    state: addr?.state || "",
    addr: addressLine || "Address on file",
    date: order.date || new Date().toISOString(),
    dateStr: order.dateStr || (order.date ? order.date.slice(0, 10) : new Date().toISOString().slice(0, 10)),
    total: Number(order.total || 0),
    subtotal: Number(order.subtotal || order.total || 0),
    shippingFee: Number(order.shippingFee || 0),
    baseCostTotal: Number(order.baseCostTotal || 0),
    markupProfit: Number(order.markupProfit || 0),
    paymentStatus: (order as any).paymentStatus || "PAID_AWAITING_FULFILLMENT",
    status: order.status || "Order Placed",
    quartzOrderNumber: order.quartzOrderNumber || order.shopifyOrderNumber,
    shopifyOrderNumber: order.shopifyOrderNumber || order.quartzOrderNumber,
    awb: order.awb,
    courier: order.courier,
    items: compactItems,
    fulfilledAt: order.fulfilledAt,
    completedAt: order.completedAt,
  };
}

/**
 * Reconstitutes a full FulfillmentOrder from compact or legacy RTDB storage.
 */
export function fromCompactOrder(raw: any): FulfillmentOrder {
  if (!raw) return {} as FulfillmentOrder;

  const isFullFormat = raw.shippingAddress && typeof raw.shippingAddress === "object" && raw.shippingAddress.fullName;

  const addr: ShippingAddress = isFullFormat
    ? raw.shippingAddress
    : {
        id: "addr_default",
        fullName: raw.name || raw.userDisplayName || "Customer",
        phone: raw.phone || "",
        addressLine1: raw.addr || "",
        city: raw.city || "",
        state: raw.state || "",
        pincode: raw.pin || "",
        isDefault: true,
      };

  const rawItems = Array.isArray(raw.items)
    ? raw.items
    : (raw.items && typeof raw.items === 'object' ? Object.values(raw.items) : []);

  const items: StoredOrderItem[] = rawItems.map((it: any) => {
    const numeric = typeof it.price === "number" ? it.price : (it.numericPrice || parseFloat(String(it.price || "").replace(/[^\d.]/g, "")) || 0);
    const id = String(it.id || it.vId || "");
    const variantId = it.vId || it.variantId || id;
    const handle = it.handle || "";

    const cached = getCachedProductDetails(id) || getCachedProductDetails(variantId) || (handle ? getCachedProductDetails(handle) : undefined);

    return {
      id,
      variantId,
      title: it.title || cached?.title || `Component #${id}`,
      price: `₹${numeric}`,
      numericPrice: numeric,
      baseNumericPrice: it.baseNumericPrice || Math.round(numeric / 1.05),
      qty: Number(it.qty || 1),
      image: it.image || cached?.image || "https://placehold.co/400x400/27272a/a1a1aa?text=Component",
      link: it.link || cached?.link || (handle ? `https://quartzcomponents.com/products/${handle}` : ""),
      sku: it.sku || cached?.sku,
    };
  });

  return {
    orderId: raw.orderId || "",
    shopifyOrderNumber: raw.shopifyOrderNumber || raw.quartzOrderNumber || raw.orderId || "",
    quartzOrderNumber: raw.quartzOrderNumber || raw.shopifyOrderNumber,
    date: raw.date || new Date().toISOString(),
    dateStr: raw.dateStr || (raw.date ? raw.date.slice(0, 10) : new Date().toISOString().slice(0, 10)),
    total: Number(raw.total || 0),
    subtotal: Number(raw.subtotal || raw.total || 0),
    shippingFee: Number(raw.shippingFee || 0),
    baseCostTotal: Number(raw.baseCostTotal || 0),
    markupProfit: Number(raw.markupProfit || 0),
    status: raw.status || "Order Placed",
    courier: raw.courier,
    awb: raw.awb,
    userId: raw.userId || "",
    userEmail: raw.userEmail,
    userDisplayName: raw.userDisplayName || raw.name,
    phone: raw.phone,
    paymentStatus: raw.paymentStatus || "PAID_AWAITING_FULFILLMENT",
    shippingAddress: addr,
    items,
    fulfilledAt: raw.fulfilledAt,
    completedAt: raw.completedAt,
  };
}

/**
 * 100% Free Shopify Hydration Layer:
 * Fetches product metadata (titles, images, handles) via free Boost Commerce API calls
 * without writing anything to paid RTDB.
 */
export async function hydrateOrderItemsWithShopify(orders: FulfillmentOrder[]): Promise<FulfillmentOrder[]> {
  if (!orders || orders.length === 0) return orders;

  const missingIds = new Set<string>();
  orders.forEach((ord) => {
    (ord.items || []).forEach((it) => {
      const needsTitle = !it.title || it.title.startsWith("Component #");
      const needsImage = !it.image || it.image.includes("placehold.co");
      if ((needsTitle || needsImage) && it.id) {
        missingIds.add(it.id);
      }
    });
  });

  if (missingIds.size === 0) return orders;

  try {
    await fetchProductsBatch(Array.from(missingIds));
  } catch {}

  return orders.map((ord) => {
    const updatedItems = (ord.items || []).map((it) => {
      const details = getCachedProductDetails(it.id) || getCachedProductDetails(it.variantId || "");
      if (details) {
        return {
          ...it,
          title: it.title && !it.title.startsWith("Component #") ? it.title : details.title,
          image: it.image && !it.image.includes("placehold.co") ? it.image : details.image,
          link: it.link || details.link,
          sku: it.sku || details.sku,
        };
      }
      return it;
    });
    return {
      ...ord,
      items: updatedItems,
    };
  });
}

export async function saveCustomerOrder(
  _db: any, 
  uid: string, 
  order: StoredOrder
): Promise<void> {
  if (!uid || !order.orderId) return;
  await cloudSaveCustomerOrder(uid, order).catch(err => {
    console.warn("[CloudOrder] saveCustomerOrder warning:", err.message);
  });
}

export async function getCustomerOrders(
  _db: any, 
  uid: string
): Promise<StoredOrder[]> {
  if (!uid) return [];
  try {
    const list = await cloudGetCustomerOrders(uid);
    if (list && Array.isArray(list)) {
      return list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    }
  } catch (e) {
    console.warn("[CloudOrder] Orders fetch warning:", e);
  }
  return [];
}

export async function pushToFulfillmentQueue(
  _db: any, 
  order: FulfillmentOrder
): Promise<void> {
  if (!order.orderId) return;
  return saveCustomerOrder(null, order.userId, order);
}

export function subscribeUncompletedOrders(
  _db: any, 
  callback: (orders: FulfillmentOrder[]) => void
): () => void {
  let active = true;
  cloudGetFulfillmentQueue().then(queue => {
    if (active && queue) callback(queue);
  }).catch(() => callback([]));
  return () => { active = false; };
}

export const subscribeFulfillmentQueue = subscribeUncompletedOrders;

export async function fulfillAndCompleteOrder(
  _db: any,
  params: {
    orderId: string;
    userId: string;
    quartzOrderNumber: string;
    awbNumber?: string;
    courier?: string;
    existingOrder?: FulfillmentOrder;
  }
): Promise<void> {
  const { orderId, userId, quartzOrderNumber, awbNumber, courier } = params;
  await cloudUpdateFulfillmentStatus({
    orderId,
    userId,
    quartzOrderNumber,
    paymentStatus: "FULFILLED",
    status: "Order Placed",
    awb: awbNumber,
    courier,
  });
  invalidateMasterCache();
}

export async function fulfillOrderOnQuartz(
  _db: any,
  orderId: string,
  userId: string,
  quartzOrderNumber: string,
  awbNumber?: string,
  courier?: string
): Promise<void> {
  return fulfillAndCompleteOrder(null, {
    orderId,
    userId,
    quartzOrderNumber,
    awbNumber,
    courier,
  });
}

export async function fetchCompletedOrdersCached(
  _db: any,
  forceRefresh: boolean = false
): Promise<FulfillmentOrder[]> {
  if (!forceRefresh && typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(CACHE_KEY_COMPLETED);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Date.now() - parsed.timestamp < CACHE_TTL_MS && Array.isArray(parsed.orders)) {
          return parsed.orders;
        }
      }
    } catch {}
  }

  try {
    const list = await cloudGetFulfillmentQueue();
    if (list && Array.isArray(list)) {
      list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
      if (typeof localStorage !== "undefined") {
        try {
          localStorage.setItem(CACHE_KEY_COMPLETED, JSON.stringify({
            timestamp: Date.now(),
            orders: list,
          }));
        } catch {}
      }
      return list;
    }
  } catch (err) {
    console.warn("[CloudOrders] Failed to fetch completed orders:", err);
  }
  return [];
}
