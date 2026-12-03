/**
 * rtdbCloudClient.ts
 * Zero-Trust Authenticated Cloud REST client for eCommerce profile, addresses,
 * orders, cart, and wishlist operations.
 */

import {
  ShippingAddress,
  UserEcommerceProfile,
  StoredOrder,
  FulfillmentOrder,
  CompactCartItem,
} from './types';
import { getActiveCloudBaseUrl, getStoredAuthToken } from './rtdbCommon';
import { fetchWithTimeout } from '../../utils/fetchWithTimeout';

// ── CLOUD REST CLIENT (ZERO-TRUST SECURE) ────────────────────────────────

function buildAuthHeaders(uid: string, token?: string): Record<string, string> {
  const t = token || getStoredAuthToken();
  const headers: Record<string, string> = {
    "X-Tenant-UserId": uid,
    "X-User-ID": uid
  };
  if (t) headers["Authorization"] = `Bearer ${t}`;
  try {
    if (typeof localStorage !== "undefined") {
      const u = localStorage.getItem("arc-auth-user-json") || localStorage.getItem("arcAuthUserJson");
      if (u) {
        const p = JSON.parse(u);
        if (p?.email) headers["X-User-Email"] = p.email;
      }
    }
  } catch {}
  return headers;
}

export async function cloudSaveUserProfile(
  uid: string, 
  profile: Partial<UserEcommerceProfile>,
  token?: string,
  baseUrl?: string
): Promise<void> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/profile?userId=${encodeURIComponent(uid)}`;
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildAuthHeaders(uid, token)
    },
    body: JSON.stringify({ ...profile, userId: uid })
  });
  if (!resp.ok) {
    throw new Error(`Failed to save user profile: HTTP ${resp.status}`);
  }
}

export async function cloudGetUserProfile(
  uid: string,
  token?: string,
  baseUrl?: string
): Promise<UserEcommerceProfile | null> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/profile?userId=${encodeURIComponent(uid)}`;
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "GET",
    headers: {
      "Accept": "application/json",
      ...buildAuthHeaders(uid, token)
    }
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  return data && data.uid ? (data as UserEcommerceProfile) : null;
}

export async function cloudSaveAddress(
  uid: string,
  address: ShippingAddress,
  token?: string,
  baseUrl?: string
): Promise<void> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/addresses?userId=${encodeURIComponent(uid)}`;
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildAuthHeaders(uid, token)
    },
    body: JSON.stringify({ ...address, userId: uid })
  });
  if (!resp.ok) {
    throw new Error(`Failed to save address: HTTP ${resp.status}`);
  }
}

export async function cloudGetSavedAddresses(
  uid: string,
  token?: string,
  baseUrl?: string
): Promise<ShippingAddress[]> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/addresses?userId=${encodeURIComponent(uid)}`;
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "GET",
    headers: {
      "Accept": "application/json",
      ...buildAuthHeaders(uid, token)
    }
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  return Array.isArray(data) ? (data as ShippingAddress[]) : [];
}

export async function cloudDeleteAddress(
  uid: string,
  addressId: string,
  token?: string,
  baseUrl?: string
): Promise<void> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/addresses?id=${encodeURIComponent(addressId)}&userId=${encodeURIComponent(uid)}`;
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "DELETE",
    headers: {
      ...buildAuthHeaders(uid, token)
    }
  });
  if (!resp.ok) {
    throw new Error(`Failed to delete address: HTTP ${resp.status}`);
  }
}

export async function cloudSaveCustomerOrder(
  uid: string,
  order: StoredOrder,
  token?: string,
  baseUrl?: string
): Promise<void> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/orders?userId=${encodeURIComponent(uid)}`;
  const t = token || getStoredAuthToken();
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(t ? { "Authorization": `Bearer ${t}` } : {})
    },
    body: JSON.stringify({ ...order, userId: uid })
  });
  if (!resp.ok) {
    throw new Error(`Failed to save order: HTTP ${resp.status}`);
  }
}

export async function cloudGetCustomerOrders(
  uid: string,
  token?: string,
  baseUrl?: string
): Promise<StoredOrder[]> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/orders?userId=${encodeURIComponent(uid)}`;
  const t = token || getStoredAuthToken();
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "GET",
    headers: {
      "Accept": "application/json",
      ...(t ? { "Authorization": `Bearer ${t}` } : {})
    }
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  const list = Array.isArray(data) ? (data as StoredOrder[]) : [];
  return list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

export async function cloudGetFulfillmentQueue(
  token?: string,
  baseUrl?: string
): Promise<FulfillmentOrder[]> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/queue`;
  const t = token || getStoredAuthToken();
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "GET",
    headers: {
      "Accept": "application/json",
      ...(t ? { "Authorization": `Bearer ${t}` } : {})
    }
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  const list = Array.isArray(data) ? (data as FulfillmentOrder[]) : [];
  return list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

export async function cloudUpdateFulfillmentStatus(
  params: {
    orderId: string;
    userId: string;
    quartzOrderNumber: string;
    paymentStatus?: string;
    courier?: string;
    awb?: string;
    status?: string;
  },
  token?: string,
  baseUrl?: string
): Promise<void> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/queue`;
  const t = token || getStoredAuthToken();
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(t ? { "Authorization": `Bearer ${t}` } : {})
    },
    body: JSON.stringify(params)
  });
  if (!resp.ok) {
    throw new Error(`Failed to update fulfillment status: HTTP ${resp.status}`);
  }
}

export async function cloudSaveCart(
  uid: string,
  items: CompactCartItem[],
  token?: string,
  baseUrl?: string
): Promise<void> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/cart?userId=${encodeURIComponent(uid)}`;
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildAuthHeaders(uid, token)
    },
    body: JSON.stringify(items)
  });
  if (!resp.ok) {
    throw new Error(`Failed to save cart to cloud: HTTP ${resp.status}`);
  }
}

export async function cloudGetUserCart(
  uid: string,
  token?: string,
  baseUrl?: string
): Promise<CompactCartItem[]> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/cart?userId=${encodeURIComponent(uid)}`;
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "GET",
    headers: {
      "Accept": "application/json",
      ...buildAuthHeaders(uid, token)
    }
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  return Array.isArray(data) ? (data as CompactCartItem[]) : [];
}

export async function cloudSaveWishlist(
  uid: string,
  productIds: string[],
  token?: string,
  baseUrl?: string
): Promise<void> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/wishlist?userId=${encodeURIComponent(uid)}`;
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildAuthHeaders(uid, token)
    },
    body: JSON.stringify(productIds)
  });
  if (!resp.ok) {
    throw new Error(`Failed to save wishlist to cloud: HTTP ${resp.status}`);
  }
}

export async function cloudGetUserWishlist(
  uid: string,
  token?: string,
  baseUrl?: string
): Promise<string[]> {
  const url = `${baseUrl || getActiveCloudBaseUrl()}/v1/ecommerce/wishlist?userId=${encodeURIComponent(uid)}`;
  const resp = await fetchWithTimeout(url, {
    timeoutMs: 12000,
    method: "GET",
    headers: {
      "Accept": "application/json",
      ...buildAuthHeaders(uid, token)
    }
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  return Array.isArray(data) ? (data as string[]) : [];
}
