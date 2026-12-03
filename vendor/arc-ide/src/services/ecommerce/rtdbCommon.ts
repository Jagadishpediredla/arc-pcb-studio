/**
 * rtdbCommon.ts
 * Shared constants, cleanKey utility, auth token resolvers, and interfaces for RTDB.
 */

import { StoredOrder } from './types';
import { serverConfig } from '../serverConfig';

export const cleanKey = (key: string) => key.replace(/[.#$[\]/]/g, "_");

export interface OrdersDeltaIndex {
  orders: Record<string, any>;
  watermark: string;
  inTransitIds: string[];
  historyIds: string[];
  lastSyncedAt: number;
}

export interface DeltaSyncResult {
  inTransit: StoredOrder[];
  history: StoredOrder[];
  all: StoredOrder[];
  isDelta: boolean;
  watermark: string;
  newOrUpdatedCount: number;
}

export const DEFAULT_CLOUD_URL = serverConfig.getActiveBaseUrl();

export function getActiveCloudBaseUrl(): string {
  return serverConfig.getActiveBaseUrl();
}

export function getStoredAuthToken(): string {
  if (typeof localStorage !== "undefined") {
    const direct = localStorage.getItem("firebaseIdToken") || localStorage.getItem("arc-auth-token") || "";
    if (direct) return direct;
    try {
      const userRaw = localStorage.getItem("arc-auth-user-json") || localStorage.getItem("arcAuthUserJson");
      if (userRaw) {
        const parsed = JSON.parse(userRaw);
        return parsed?.firebaseToken || parsed?.stsTokenManager?.accessToken || parsed?.token || "";
      }
    } catch {}
  }
  return "";
}

export const CACHE_KEY_COMPLETED = "arc_master_completed_orders_v2";
export const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes TTL

export function invalidateMasterCache(): void {
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(CACHE_KEY_COMPLETED);
  }
}
