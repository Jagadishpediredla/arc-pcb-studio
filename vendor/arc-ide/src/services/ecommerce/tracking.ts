import { fetchWithTimeout } from '../../utils/fetchWithTimeout';
/**
 * Arc Electronics Live Courier Tracking Client
 * Connects to Quartz Components Cloudflare Worker Proxy
 * 100% Platform-agnostic (Web, Mobile Expo, Desktop).
 */

import { LiveTrackingResult, TrackingScan } from "./types";

const TRACKING_PROXY_URL = "https://track-proxy.priyanshu-f1b.workers.dev/";

// ── 60-SECOND IN-MEMORY TRACKING TTL CACHE ──────────────────────────────
const TRACKING_CACHE = new Map<string, { timestamp: number; data: LiveTrackingResult }>();
const TRACKING_CACHE_TTL_MS = 60 * 1000;

/**
 * Queries real-time courier checkpoints for any Quartz order
 * @param identifier Customer mobile number or email address
 * @param orderNumber Quartz order number (e.g. "QC19482" or "19482")
 */
export async function fetchLiveCourierTracking(
  identifier: string,
  orderNumber: string
): Promise<LiveTrackingResult> {
  const cleanOrder = orderNumber.replace(/^[#\s]+/, "").trim();
  const cleanIdent = identifier.trim();

  if (!cleanOrder || !cleanIdent) {
    return {
      success: false,
      error: "Both Order Number and Phone/Email are required for tracking lookup."
    };
  }

  const cacheKey = `${cleanIdent.toLowerCase()}:${cleanOrder.toLowerCase()}`;
  const cached = TRACKING_CACHE.get(cacheKey);
  if (cached && (Date.now() - cached.timestamp < TRACKING_CACHE_TTL_MS)) {
    return cached.data;
  }

  try {
    const response = await fetchWithTimeout(TRACKING_PROXY_URL, {
      timeoutMs: 10000,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({
        identifier: cleanIdent,
        order_number: cleanOrder
      })
    });

    if (!response.ok) {
      return {
        success: false,
        error: `Tracking service responded with status ${response.status}`
      };
    }

    const data = await response.json();

    const scans: TrackingScan[] = Array.isArray(data.scans)
      ? data.scans.map((s: any) => ({
          timestamp: s.timestamp || s.date || "",
          location: s.location || s.city || "Transit Facility",
          details: s.details || s.activity || s.status || "In Transit"
        }))
      : [];

    const result: LiveTrackingResult = {
      success: true,
      orderNumber: cleanOrder,
      courier: data.carrier || data.courier || data.shipping_partner || "Delhivery Surface",
      awb: data.awb || data.tracking_number || data.waybill || "",
      currentStatus: data.status || data.current_status || "Processing at Central Warehouse",
      scans,
      raw: data
    };

    TRACKING_CACHE.set(cacheKey, { timestamp: Date.now(), data: result });
    return result;
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to establish connection to tracking proxy."
    };
  }
}
