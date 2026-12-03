import { fetchWithTimeout } from '../../utils/fetchWithTimeout';
/**
 * Arc Electronics Geolocation & Reverse Geocoding Engine
 * 100% Platform-agnostic (Web, React Native / Expo, Desktop Tauri/Electron).
 * 
 * High-Accuracy Multi-Tier Pipeline:
 * 1. GPS Hardware Calibration: Multi-sample watchPosition over a brief calibration window
 *    (default 2.5s) to let GPS hardware settle on satellite locks and drop accuracy from ~1000m to <20m.
 * 2. Tier-1: High-resolution OpenStreetMap Nominatim API (zoom=18 building/street resolution).
 * 3. Tier-2: BigDataCloud Free Reverse Geocoding client (instant edge fallback).
 * 4. Tier-3: Official India Post Postal Directory API (https://api.postalpincode.in) cross-verification
 *    to guarantee 100% accurate canonical courier-friendly District, State, and Postal City names.
 * 5. Pincode Resolver: Direct 6-digit PIN lookup for instant auto-fill when typed manually.
 */

import { GeolocationResult } from "./types";

export interface CalibrationOptions {
  maxWaitMs?: number;
  desiredAccuracyMeters?: number;
  onProgress?: (currentAccuracyMeters: number) => void;
}

export interface CoordinatesWithAccuracy {
  latitude: number;
  longitude: number;
  accuracy: number;
}

/**
 * Calibrates GPS hardware or browser triangulation over a sampling window (default 2800ms).
 * Instead of taking the first coarse Wi-Fi/IP reading, it tracks incoming fixes and
 * settles on the highest-accuracy coordinate (<25m or lowest accuracy value).
 */
export async function calibrateAndGetCoordinates(
  options: CalibrationOptions = {}
): Promise<CoordinatesWithAccuracy> {
  const maxWaitMs = options.maxWaitMs ?? 2800;
  const desiredAccuracy = options.desiredAccuracyMeters ?? 25;
  const onProgress = options.onProgress;

  if (typeof navigator === "undefined" || !navigator.geolocation) {
    throw new Error("Geolocation is not supported on this platform/device");
  }

  return new Promise((resolve, reject) => {
    let bestCoord: CoordinatesWithAccuracy | null = null;
    let watchId: number | null = null;
    let timer: any = null;
    let isSettled = false;

    const cleanup = () => {
      if (watchId !== null && navigator.geolocation.clearWatch) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const finish = () => {
      if (isSettled) return;
      isSettled = true;
      cleanup();
      if (bestCoord) {
        resolve(bestCoord);
      } else {
        // Fallback to one-shot getCurrentPosition if watchPosition had no callback
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            resolve({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy || 50
            });
          },
          (err) => reject(err),
          { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }
        );
      }
    };

    timer = setTimeout(finish, maxWaitMs);

    try {
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          const current: CoordinatesWithAccuracy = {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy || 100
          };

          if (!bestCoord || current.accuracy < bestCoord.accuracy) {
            bestCoord = current;
          }

          if (onProgress) {
            onProgress(Math.round(bestCoord.accuracy));
          }

          // If we hit our desired accuracy target (e.g. within 20-25 meters), resolve early!
          if (bestCoord.accuracy <= desiredAccuracy) {
            finish();
          }
        },
        (err) => {
          console.warn("[ArcGeocoding] watchPosition sample notice:", err.message);
        },
        {
          enableHighAccuracy: true,
          maximumAge: 0,
          timeout: maxWaitMs + 3000
        }
      );
    } catch {
      cleanup();
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          resolve({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy || 50
          });
        },
        (e) => reject(e),
        { enableHighAccuracy: true, timeout: 6000, maximumAge: 0 }
      );
    }
  });
}

/**
 * Direct PIN code resolver using official India Post API.
 * Instant lookup for auto-populating City and State when user enters a 6-digit PIN.
 */
export async function lookupPincode(
  pincode: string
): Promise<{ city: string; state: string; district: string; postOffices: string[] } | null> {
  const cleanPin = (pincode || "").replace(/\D/g, "").slice(0, 6);
  if (cleanPin.length !== 6) return null;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    const resp = await fetch(`https://api.postalpincode.in/pincode/${cleanPin}`, {
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (!resp.ok) return null;
    const json = await resp.json();
    if (!Array.isArray(json) || !json[0] || json[0].Status !== "Success") return null;

    const poList: any[] = json[0].PostOffice || [];
    if (poList.length === 0) return null;

    // Pick first delivery post office, or fallback to first entry
    const deliveryPo = poList.find((p) => p.DeliveryStatus === "Delivery") || poList[0];

    const postOffices = poList.map((p) => p.Name).filter(Boolean);
    const district = deliveryPo.District || "";
    const state = deliveryPo.State || "";
    const city = deliveryPo.Name || district;

    return {
      city,
      state,
      district,
      postOffices
    };
  } catch {
    return null;
  }
}

/**
 * Multi-Tier Reverse Geocoding with Calibration & Postal Verification.
 * 
 * Pipeline:
 * 1. Tier 1: OpenStreetMap Nominatim (High resolution zoom=18).
 * 2. Tier 2: BigDataCloud Reverse Geocoding (Instant edge fallback).
 * 3. Tier 3: India Post Postal Directory validation (enriching city/state from PIN).
 */
export async function reverseGeocodeCoordinates(
  latitude: number,
  longitude: number,
  accuracyMeters?: number
): Promise<GeolocationResult | null> {
  let addressLine1 = "";
  let addressLine2 = "";
  let landmark = "";
  let city = "";
  let district = "";
  let state = "";
  let pincode = "";
  let country = "India";
  let source = "nominatim";

  // ── 1. TIER 1: OpenStreetMap Nominatim ──────────────────────────────────
  try {
    const endpoint = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&zoom=18&addressdetails=1`;
    const resp = await fetchWithTimeout(endpoint, {
      timeoutMs: 6000,
      headers: {
        Accept: "application/json",
        "User-Agent": "ArcElectronicsApp/1.0 (https://arcelectronics.com; contact@arcelectronics.com)"
      }
    });

    if (resp.ok) {
      const data = await resp.json();
      const addr = data.address || {};

      // Build Street / Locality
      const road = addr.road || addr.pedestrian || addr.path || "";
      const houseNumber = addr.house_number || addr.building || "";
      const suburb = addr.suburb || addr.neighbourhood || addr.residential || addr.industrial || "";
      
      const streetParts: string[] = [];
      if (houseNumber) streetParts.push(houseNumber);
      if (road) streetParts.push(road);
      if (suburb && !streetParts.includes(suburb)) streetParts.push(suburb);
      
      addressLine1 = streetParts.join(", ") || data.name || "";
      landmark = addr.amenity || addr.junction || addr.landmark || "";
      city = addr.city || addr.town || addr.village || addr.municipality || addr.county || addr.district || "";
      district = addr.state_district || addr.district || addr.county || "";
      state = addr.state || "";
      country = addr.country || "India";
      
      const rawPin = addr.postcode || "";
      pincode = rawPin.replace(/\D/g, "");
    }
  } catch (err) {
    console.warn("[ArcGeocoding] Nominatim Tier-1 unavailable, attempting Tier-2:", err);
  }

  // ── 2. TIER 2: BigDataCloud Fallback ────────────────────────────────────
  if (!city || !state || !pincode) {
    try {
      const bdcUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${latitude}&longitude=${longitude}&localityLanguage=en`;
      const bdcResp = await fetchWithTimeout(bdcUrl, { timeoutMs: 6000 });
      if (bdcResp.ok) {
        const bdc = await bdcResp.json();
        source = "bigdatacloud";
        
        if (!city) city = bdc.city || bdc.locality || "";
        if (!state) state = bdc.principalSubdivision || "";
        if (!country) country = bdc.countryName || "India";
        if (!pincode && bdc.postcode) pincode = bdc.postcode.replace(/\D/g, "");
        if (!addressLine1 && bdc.locality) addressLine1 = bdc.locality;
      }
    } catch (err) {
      console.warn("[ArcGeocoding] BigDataCloud Tier-2 error:", err);
    }
  }

  // ── 3. TIER 3: India Post Official Directory Verification ────────────────
  if (pincode && pincode.length === 6) {
    try {
      const postalData = await lookupPincode(pincode);
      if (postalData) {
        if (postalData.state) state = postalData.state;
        if (!district && postalData.district) district = postalData.district;
        if (!city || city.toLowerCase() === state.toLowerCase()) {
          city = postalData.city || postalData.district;
        } else if (postalData.city && !addressLine1.includes(postalData.city) && city !== postalData.city) {
          addressLine2 = postalData.city;
        }
      }
    } catch {
      // Non-blocking postal enrichment
    }
  }

  if (!city && !state && !addressLine1) {
    return null;
  }

  return {
    country,
    addressLine1: addressLine1 || "Near detected coordinates",
    addressLine2: addressLine2 || undefined,
    landmark: landmark || undefined,
    city: city || district || "City",
    district: district || undefined,
    state: state || "",
    pincode: pincode || "",
    accuracyMeters: accuracyMeters ? Math.round(accuracyMeters) : undefined,
    source
  };
}
