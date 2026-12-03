/**
 * Arc Electronics Hero Banners
 * Pure Go Cloud API + Local cache architecture.
 * Direct RTDB communication from Arc IDE is strictly eliminated.
 */
import { getActiveCloudBaseUrl } from "./rtdbCommon";

export interface StoreBanner {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  imageUrl: string;
  imageBase64?: string;
  link: string;
  categoryHandle?: string;
  order: number;
  active: boolean;
  themeColor?: string;
  updatedAt?: string;
}

export const DEFAULT_ARC_BANNERS: StoreBanner[] = [
  {
    id: "banner_1",
    title: "Trust & Assurance",
    subtitle: "100% Genuine Certified Components & Fast Dispatch",
    badge: "CERTIFIED QUALITY",
    imageUrl: "https://arc-ide-bc61e.web.app/banners/banner_1.webp",
    link: "top-brands",
    categoryHandle: "top-brands",
    order: 1,
    active: true,
    themeColor: "#0284c7"
  },
  {
    id: "banner_pcb_services",
    title: "Custom PCB Fabrication & SMT",
    subtitle: "Upload Gerbers or Send Directly from Circuit Tab • Live Tracking",
    badge: "PCB SERVICES",
    imageUrl: "/categories/pcb_services_hero.jpg",
    link: "pcb-services",
    categoryHandle: "pcb-services",
    order: 2,
    active: true,
    themeColor: "#0ea5e9"
  },
  {
    id: "banner_2",
    title: "Build What's Next",
    subtitle: "Electronics Innovation & Embedded Systems",
    badge: "NEXT-GEN HARDWARE",
    imageUrl: "https://arc-ide-bc61e.web.app/banners/banner_2.webp",
    link: "development-boards",
    categoryHandle: "development-boards",
    order: 2,
    active: true,
    themeColor: "#38bdf8"
  },
  {
    id: "banner_3",
    title: "Neon Electronics Mega Sale",
    subtitle: "Festive Offers & Microcontroller Deals",
    badge: "FESTIVE OFFERS",
    imageUrl: "https://arc-ide-bc61e.web.app/banners/banner_3.webp",
    link: "development-boards",
    categoryHandle: "development-boards",
    order: 3,
    active: true,
    themeColor: "#a855f7"
  },
  {
    id: "banner_4",
    title: "Power Your Projects",
    subtitle: "35% Off Power Modules, Batteries & BMS",
    badge: "35% OFF POWER",
    imageUrl: "https://arc-ide-bc61e.web.app/banners/banner_4.webp",
    link: "batteries-power-supplies-and-accessories-1",
    categoryHandle: "batteries-power-supplies-and-accessories-1",
    order: 4,
    active: true,
    themeColor: "#f59e0b"
  }
];

const CACHE_KEY = "arc_cached_store_banners_v4";

/**
 * Universal safe local storage accessor.
 */
function getCachedBannersLocal(): StoreBanner[] | null {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(CACHE_KEY);
      if (raw) return JSON.parse(raw);
    }
  } catch {
    // Non-blocking
  }
  return null;
}

function setCachedBannersLocal(banners: StoreBanner[]): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CACHE_KEY, JSON.stringify(banners));
    }
  } catch {
    // Non-blocking
  }
}

/**
 * Live subscription to Firebase RTDB banners.
 * Updates in real-time with zero polling and zero cloud dependencies.
 */
export function subscribeStoreBanners(
  _db: any,
  callback: (banners: StoreBanner[]) => void
): () => void {
  const cached = getCachedBannersLocal();
  if (cached && cached.length > 0) {
    callback(cached);
  } else {
    callback(DEFAULT_ARC_BANNERS);
  }
  fetchStoreBanners().then(b => {
    if (b && b.length > 0) callback(b);
  }).catch(() => {});
  return () => {};
}

export async function fetchStoreBanners(
  _db?: any,
  options: { forceRefresh?: boolean } = {}
): Promise<StoreBanner[]> {
  const cached = getCachedBannersLocal();

  if (cached && cached.length > 0 && !options.forceRefresh) {
    refreshBannersFromCloud().catch(() => {});
    return cached;
  }

  const fresh = await refreshBannersFromCloud();
  if (fresh && fresh.length > 0) {
    return fresh;
  }

  return cached || DEFAULT_ARC_BANNERS;
}

async function refreshBannersFromCloud(): Promise<StoreBanner[] | null> {
  try {
    const cloudUrl = `${getActiveCloudBaseUrl()}/v1/ecommerce/banners`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);

    const resp = await fetch(cloudUrl, { signal: controller.signal });
    clearTimeout(timer);

    if (resp.ok) {
      const data = await resp.json();
      if (Array.isArray(data) && data.length > 0) {
        setCachedBannersLocal(data);
        return data;
      }
    }
  } catch {}
  return null;
}
