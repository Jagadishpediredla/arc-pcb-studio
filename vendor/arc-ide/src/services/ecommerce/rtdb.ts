// Direct RTDB communication from Arc IDE is strictly eliminated.
// All eCommerce operations route purely via the sovereign Go cloud API.
import {
  UserEcommerceProfile,
  ShippingAddress,
  StoredOrder,
  FulfillmentOrder,
  UserOrderStats,
  ComponentOrderStats,
  CompactCartItem,
  StoredOrderItem
} from "./types";
import { cleanKey } from "./rtdbCommon";
import {
  cloudSaveUserProfile,
  cloudGetUserProfile,
  cloudSaveAddress,
  cloudGetSavedAddresses,
  cloudDeleteAddress,
  cloudSaveCustomerOrder,
  cloudGetCustomerOrders
} from "./rtdbCloudClient";

// ── RE-EXPORTS: COMMON & DELTA & REST CLIENT ────────────────────────────
export type {
  OrdersDeltaIndex,
  DeltaSyncResult
} from "./rtdbCommon";

export {
  cleanKey,
  DEFAULT_CLOUD_URL,
  getActiveCloudBaseUrl,
  getStoredAuthToken,
  CACHE_KEY_COMPLETED,
  CACHE_TTL_MS,
  invalidateMasterCache
} from "./rtdbCommon";

export {
  cloudSaveUserProfile,
  cloudGetUserProfile,
  cloudSaveAddress,
  cloudGetSavedAddresses,
  cloudDeleteAddress,
  cloudSaveCustomerOrder,
  cloudGetCustomerOrders,
  cloudGetFulfillmentQueue,
  cloudUpdateFulfillmentStatus,
  cloudSaveCart,
  cloudGetUserCart,
  cloudSaveWishlist,
  cloudGetUserWishlist
} from "./rtdbCloudClient";

export {
  getLocalOrdersIndex,
  cloudGetCustomerOrdersDelta
} from "./rtdbOrdersDelta";

// ── RE-EXPORTS: CART & WISHLIST ─────────────────────────────────────────
export {
  saveUserCart,
  getLocalUserCart,
  getUserCart,
  subscribeUserCart,
  saveUserWishlist,
  getUserWishlist,
  subscribeUserWishlist,
  subscribeCustomerOrders,
  hydrateCartWithShopify,
  hydrateWishlistWithShopify
} from "./rtdbCartWishlist";

// ── RE-EXPORTS: ORDERS COMPRESSION & FULFILLMENT ─────────────────────────
export {
  toCompactOrder,
  fromCompactOrder,
  hydrateOrderItemsWithShopify,
  saveCustomerOrder,
  getCustomerOrders,
  pushToFulfillmentQueue,
  subscribeUncompletedOrders,
  subscribeFulfillmentQueue,
  fulfillAndCompleteOrder,
  fulfillOrderOnQuartz,
  fetchCompletedOrdersCached
} from "./rtdbOrderCompression";

// ── RE-EXPORTS: ANALYTICS & TIMEFRAME FILTERS ───────────────────────────
export {
  isOrderToday,
  isOrderYesterday,
  isOrderLastWeek,
  filterOrdersByDate,
  computeOrdersPerUser,
  computeMostOrderedComponents
} from "./rtdbAnalytics";

// ── PURE SOVEREIGN GO REST API CLIENT WRAPPERS ─────────────────────────

export async function saveUserProfile(
  dbOrUid: any, 
  uidOrProfile: any, 
  maybeProfile?: Partial<UserEcommerceProfile>
): Promise<void> {
  const uid = typeof dbOrUid === 'string' ? dbOrUid : (typeof uidOrProfile === 'string' ? uidOrProfile : '');
  const profile = typeof dbOrUid === 'string' ? uidOrProfile : maybeProfile;
  if (!uid || !profile) return;
  return cloudSaveUserProfile(uid, profile);
}

export async function getUserProfile(
  dbOrUid: any, 
  maybeUid?: string
): Promise<UserEcommerceProfile | null> {
  const uid = typeof dbOrUid === 'string' ? dbOrUid : maybeUid;
  if (!uid) return null;
  return cloudGetUserProfile(uid);
}

export async function saveAddress(
  dbOrUid: any, 
  uidOrAddress: any, 
  maybeAddress?: ShippingAddress
): Promise<void> {
  const uid = typeof dbOrUid === 'string' ? dbOrUid : (typeof uidOrAddress === 'string' ? uidOrAddress : '');
  const address = typeof dbOrUid === 'string' ? uidOrAddress : maybeAddress;
  if (!uid || !address || !address.id) return;
  return cloudSaveAddress(uid, address);
}

export async function getSavedAddresses(
  dbOrUid: any, 
  maybeUid?: string
): Promise<ShippingAddress[]> {
  const uid = typeof dbOrUid === 'string' ? dbOrUid : maybeUid;
  if (!uid) return [];
  return cloudGetSavedAddresses(uid);
}

export async function deleteAddress(
  dbOrUid: any, 
  uidOrAddressId: string, 
  maybeAddressId?: string
): Promise<void> {
  const uid = maybeAddressId ? uidOrAddressId : (typeof dbOrUid === 'string' ? dbOrUid : '');
  const addressId = maybeAddressId || uidOrAddressId;
  if (!uid || !addressId) return;
  return cloudDeleteAddress(uid, addressId);
}

export async function saveOrder(uid: string, order: StoredOrder): Promise<void> {
  return cloudSaveCustomerOrder(uid, order);
}

export async function getUserOrders(uid: string): Promise<StoredOrder[]> {
  return cloudGetCustomerOrders(uid);
}

export function subscribeUserProfile(
  _db: any,
  uid: string,
  callback: (profile: UserEcommerceProfile | null) => void
): () => void {
  if (!uid) return () => {};
  let active = true;
  cloudGetUserProfile(uid).then(p => {
    if (active) callback(p);
  }).catch(() => {});
  return () => { active = false; };
}

export function subscribeAddresses(
  _db: any,
  uid: string,
  callback: (addresses: ShippingAddress[]) => void
): () => void {
  if (!uid) return () => {};
  let active = true;
  cloudGetSavedAddresses(uid).then(addrs => {
    if (active) callback(addrs);
  }).catch(() => {});
  return () => { active = false; };
}
