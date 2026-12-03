/**
 * Arc Sovereign Cloud Sync Service (Web, IDE, Mobile)
 *
 * Lightweight, discrete, event-driven HTTP synchronization with SHA-256 ETag/Hash checking.
 * - Zero continuous WebSockets or long polling connections (0 idle server load & no quota burn)
 * - 0ms instant optimistic UI (reads/writes local cache first)
 * - Single-shot conditional fetch on launch and window focus
 * - 600ms debounced discrete HTTP POST on user state modifications
 */

const SYNC_HASH_KEY = 'arc_cloud_sync_hash_v1';
const ANON_DEVICE_KEY = 'arc_anon_device_id_v1';
const DEBOUNCE_MS = 600;

export interface ArcSyncStatePayload {
  shoppee_chat?: any[];
  cart?: any[];
  wishlist?: string[];
  recent_viewed?: any[];
  addresses?: any[];
}

class ArcCloudSyncService {
  private syncTimer: any = null;
  private pendingPatch: ArcSyncStatePayload = {};
  private isSyncing = false;
  private currentHash: string = '';

  constructor() {
    if (typeof window !== 'undefined') {
      try {
        this.currentHash = localStorage.getItem(SYNC_HASH_KEY) || '';
      } catch {}

      // Conditional single-shot sync on tab focus or visibility return
      window.addEventListener('focus', () => this.syncFromCloud());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          this.syncFromCloud();
        }
      });
    }
  }

  /**
   * Resolves backend API URL across environments (local dev proxy, IDE localhost:8080, Cloud Run).
   */
  public getBaseURL(): string {
    if (typeof window === 'undefined') return 'http://127.0.0.1:8080';
    // In browser, relative URL works for same-origin or Vite proxy
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return '';
    }
    // Production Cloud Run / Cloudflare fallback
    return 'https://arc-cloud-engine-374358870768.asia-south1.run.app';
  }

  /**
   * Retrieves persistent user UID or client device ID.
   */
  public getSyncUID(): string {
    if (typeof window === 'undefined') return 'guest';
    try {
      // 1. Authenticated Arc session or Firebase session
      const rawSession = localStorage.getItem('arc_auth_session');
      if (rawSession) {
        const parsed = JSON.parse(rawSession);
        if (parsed.uid) return parsed.uid;
      }
      const rawUser = localStorage.getItem('arc_user_profile');
      if (rawUser) {
        const parsed = JSON.parse(rawUser);
        if (parsed.uid) return parsed.uid;
      }
    } catch {}

    // 2. Persistent guest device ID
    try {
      let anonId = localStorage.getItem(ANON_DEVICE_KEY);
      if (!anonId) {
        anonId = 'dev_' + Math.random().toString(36).substring(2, 11) + Date.now().toString(36);
        localStorage.setItem(ANON_DEVICE_KEY, anonId);
      }
      return anonId;
    } catch {
      return 'anon_device';
    }
  }

  /**
   * Single-shot conditional fetch from cloud with hash/ETag comparison.
   */
  public async syncFromCloud(): Promise<void> {
    if (typeof window === 'undefined' || this.isSyncing) return;
    this.isSyncing = true;

    try {
      const uid = this.getSyncUID();
      const baseUrl = this.getBaseURL();
      const url = `${baseUrl}/v1/ecommerce/sync-state?uid=${encodeURIComponent(uid)}&hash=${encodeURIComponent(this.currentHash)}`;

      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'Accept': 'application/json',
          ...(this.currentHash ? { 'If-None-Match': `"${this.currentHash}"` } : {})
        }
      });

      if (!res.ok) return;

      const body = await res.json();

      // If already synced, zero payload transferred!
      if (body.status === 'synced') {
        return;
      }

      if (body.status === 'updated' && body.data) {
        this.currentHash = body.hash || '';
        try {
          localStorage.setItem(SYNC_HASH_KEY, this.currentHash);
        } catch {}

        const { shoppee_chat, cart, wishlist, recent_viewed, addresses } = body.data;

        // Dispatch local events so components update immediately
        if (Array.isArray(shoppee_chat)) {
          try {
            sessionStorage.setItem('arc_shoppee_web_session_chat_v1', JSON.stringify(shoppee_chat));
            localStorage.setItem('arc_shoppee_chat_cache', JSON.stringify(shoppee_chat));
          } catch {}
          window.dispatchEvent(new CustomEvent('arc-shoppee-chat-synced', { detail: shoppee_chat }));
        }

        if (Array.isArray(cart)) {
          try {
            localStorage.setItem('arc_web_cart', JSON.stringify(cart));
          } catch {}
          window.dispatchEvent(new CustomEvent('arc-cart-updated', { detail: cart }));
        }

        if (Array.isArray(wishlist)) {
          try {
            localStorage.setItem('arc_wishlist_ids', JSON.stringify(wishlist));
          } catch {}
          window.dispatchEvent(new CustomEvent('arc-wishlist-synced', { detail: wishlist }));
        }

        if (Array.isArray(recent_viewed)) {
          try {
            localStorage.setItem('arc_recent_viewed_products', JSON.stringify(recent_viewed));
          } catch {}
          window.dispatchEvent(new CustomEvent('arc-recent-viewed-synced', { detail: recent_viewed }));
        }

        if (Array.isArray(addresses)) {
          try {
            localStorage.setItem('arc_saved_addresses', JSON.stringify(addresses));
          } catch {}
          window.dispatchEvent(new CustomEvent('arc-addresses-synced', { detail: addresses }));
        }
      }
    } catch {
      // Offline or network error: fail silently; local cache remains active
    } finally {
      this.isSyncing = false;
    }
  }

  /**
   * Debounced discrete push to cloud Go backend and RTDB.
   */
  public pushPatch(patch: ArcSyncStatePayload): void {
    if (typeof window === 'undefined') return;

    this.pendingPatch = {
      ...this.pendingPatch,
      ...patch
    };

    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
    }

    this.syncTimer = setTimeout(async () => {
      const toSend = { ...this.pendingPatch };
      this.pendingPatch = {};
      const uid = this.getSyncUID();
      const baseUrl = this.getBaseURL();

      try {
        const res = await fetch(`${baseUrl}/v1/ecommerce/sync-state`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            uid,
            patch: toSend,
          }),
        });

        if (res.ok) {
          const body = await res.json();
          if (body.hash) {
            this.currentHash = body.hash;
            try {
              localStorage.setItem(SYNC_HASH_KEY, this.currentHash);
            } catch {}
          }
        }
      } catch {
        // Will retry on next state change or focus
      }
    }, DEBOUNCE_MS);
  }

  /**
   * Clears Shoppee chat from cloud and local storage.
   */
  public async clearShoppeeChat(): Promise<void> {
    const uid = this.getSyncUID();
    const baseUrl = this.getBaseURL();

    try {
      sessionStorage.removeItem('arc_shoppee_web_session_chat_v1');
      localStorage.removeItem('arc_shoppee_chat_cache');
    } catch {}

    try {
      await fetch(`${baseUrl}/v1/ecommerce/shoppee/chat?uid=${encodeURIComponent(uid)}`, {
        method: 'DELETE',
      });
    } catch {}
  }
}

export const arcCloudSync = new ArcCloudSyncService();
