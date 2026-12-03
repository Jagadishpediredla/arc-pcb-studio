import { fetchWithTimeout } from '../../utils/fetchWithTimeout';
import { StoredOrder } from "./types";
import {
  cleanKey,
  OrdersDeltaIndex,
  DeltaSyncResult,
  getActiveCloudBaseUrl,
  getStoredAuthToken
} from "./rtdbCommon";
import { fromCompactOrder } from "./rtdbOrderCompression";

const MEMORY_ORDERS_INDEX = new Map<string, OrdersDeltaIndex>();

export function getLocalOrdersIndex(uid: string): {
  inTransit: StoredOrder[];
  history: StoredOrder[];
  all: StoredOrder[];
  watermark: string;
} {
  if (!uid) return { inTransit: [], history: [], all: [], watermark: "" };
  const cleanUid = cleanKey(uid);
  let index: OrdersDeltaIndex | null = null;

  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(`arc_orders_cache_${cleanUid}`);
      if (raw) {
        index = JSON.parse(raw);
      }
    } catch {}
  }
  if (!index && MEMORY_ORDERS_INDEX.has(cleanUid)) {
    index = MEMORY_ORDERS_INDEX.get(cleanUid)!;
  }

  if (!index || !index.orders) {
    return { inTransit: [], history: [], all: [], watermark: "" };
  }

  const allOrders = Object.values(index.orders).map(fromCompactOrder);
  const inTransit: StoredOrder[] = [];
  const history: StoredOrder[] = [];

  for (const ord of allOrders) {
    const s = (ord.status || "").toLowerCase();
    if (s.includes("deliver") || s.includes("complet") || s.includes("cancel")) {
      history.push(ord);
    } else {
      inTransit.push(ord);
    }
  }

  inTransit.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  history.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  allOrders.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  return {
    inTransit,
    history,
    all: allOrders,
    watermark: index.watermark || ""
  };
}

export async function cloudGetCustomerOrdersDelta(
  uid: string,
  token?: string,
  baseUrl?: string
): Promise<DeltaSyncResult> {
  if (!uid) {
    return { inTransit: [], history: [], all: [], isDelta: false, watermark: "", newOrUpdatedCount: 0 };
  }
  const cleanUid = cleanKey(uid);
  const local = getLocalOrdersIndex(uid);
  const watermark = local.watermark;

  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/orders?since=${encodeURIComponent(watermark)}&format=delta`;
  const t = token || getStoredAuthToken();
  if (!t) { return { ...local, isDelta: false, newOrUpdatedCount: 0 }; }
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "GET",
    headers: {
      "Accept": "application/json",
      ...(t ? { "Authorization": `Bearer ${t}` } : {}),
      "X-Tenant-UserId": uid
    }
  });

  if (!resp.ok) {
    return { ...local, isDelta: false, newOrUpdatedCount: 0 };
  }

  const data = await resp.json();
  const incomingRaw = Array.isArray(data) ? data : (data.orders || []);
  const incomingWatermark = (!Array.isArray(data) && data.watermark) ? data.watermark : new Date().toISOString();
  const isDelta = !Array.isArray(data) ? Boolean(data.isDelta) : false;

  const currentMap: Record<string, StoredOrder> = {};
  if (local.all.length > 0) {
    local.all.forEach(o => {
      currentMap[o.orderId] = o;
    });
  }

  incomingRaw.forEach((rawOrd: any) => {
    const full = fromCompactOrder(rawOrd);
    if (full.orderId) {
      currentMap[full.orderId] = full;
    }
  });

  const mergedList = Object.values(currentMap);
  const inTransit: StoredOrder[] = [];
  const history: StoredOrder[] = [];

  for (const ord of mergedList) {
    const s = (ord.status || "").toLowerCase();
    if (s.includes("deliver") || s.includes("complet") || s.includes("cancel")) {
      history.push(ord);
    } else {
      inTransit.push(ord);
    }
  }

  inTransit.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  history.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  mergedList.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const updatedIndex: OrdersDeltaIndex = {
    orders: currentMap,
    watermark: incomingWatermark || watermark,
    inTransitIds: inTransit.map(o => o.orderId),
    historyIds: history.map(o => o.orderId),
    lastSyncedAt: Date.now()
  };

  MEMORY_ORDERS_INDEX.set(cleanUid, updatedIndex);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(`arc_orders_cache_${cleanUid}`, JSON.stringify(updatedIndex));
    } catch {}
  }

  return {
    inTransit,
    history,
    all: mergedList,
    isDelta,
    watermark: updatedIndex.watermark,
    newOrUpdatedCount: incomingRaw.length
  };
}
