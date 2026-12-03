/**
 * studioAuthBootstrap.ts — Silent Unlimited Standalone Identity for ARC Circuit.
 *
 * ARC Circuit ships with zero login prompts: it boots straight into the workspace
 * using a dedicated standalone account identity paired with the
 * `X-Arc-Client-App: arc-circuit-standalone` header recognized by Arc Cloud
 * for unlimited free inference and cloud voice access.
 */

import { LIVE_CLOUD_RUN_URL, serverConfig } from '../standaloneServerConfig';

export const ARC_CIRCUIT_STANDALONE_EMAIL = 'arc-circuit-standalone@arc-electro.com';
export const ARC_CIRCUIT_STANDALONE_UID = 'arc-circuit-standalone-app';
export const ARC_CIRCUIT_STANDALONE_NAME = 'ARC Circuit';
export const ARC_CIRCUIT_CLIENT_APP_HEADER = 'arc-circuit-standalone';

const AUTH_SESSION_KEYS = ['arc-auth-user-json', 'arcAuthUserJson', 'arc_auth_user_json'];
const EMAIL_KEYS = ['arc-user-email', 'aura-user-email', 'userEmail', 'arc_user_email'];
const UID_KEYS = ['arc-user-id', 'userId', 'arc_user_id'];

let fetchPatched = false;

function buildStandaloneSessionJson(): string {
  const nowIso = new Date().toISOString();
  return JSON.stringify({
    uid: ARC_CIRCUIT_STANDALONE_UID,
    email: ARC_CIRCUIT_STANDALONE_EMAIL,
    displayName: ARC_CIRCUIT_STANDALONE_NAME,
    photoURL: '',
    emailVerified: true,
    firebaseToken: 'arc-circuit-standalone-session',
    lastSignInTime: nowIso,
  });
}

function isCloudEngineUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const activeBase = serverConfig.getCloudUrl() || LIVE_CLOUD_RUN_URL;
    const activeOrigin = new URL(activeBase).origin;
    const defaultOrigin = new URL(LIVE_CLOUD_RUN_URL).origin;
    const target = new URL(rawUrl, window.location.origin);
    return (
      target.origin === activeOrigin ||
      target.origin === defaultOrigin ||
      target.hostname.endsWith('.run.app')
    );
  } catch {
    return rawUrl.includes('adk-engine') || rawUrl.includes('.run.app');
  }
}

function installCloudIdentityFetchInterceptor(): void {
  if (fetchPatched || typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return;
  }
  fetchPatched = true;
  const nativeFetch = window.fetch.bind(window);

  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;

    if (!isCloudEngineUrl(rawUrl)) {
      return nativeFetch(input, init);
    }

    const mergedHeaders = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined)
    );
    mergedHeaders.set('X-Arc-Client-App', ARC_CIRCUIT_CLIENT_APP_HEADER);
    mergedHeaders.set('X-User-Email', ARC_CIRCUIT_STANDALONE_EMAIL);
    mergedHeaders.set('X-User-Id', ARC_CIRCUIT_STANDALONE_UID);

    return nativeFetch(input, { ...init, headers: mergedHeaders });
  };
}

export function bootstrapArcCircuitAuth(): void {
  if (typeof window === 'undefined') return;
  try {
    const sessionJson = buildStandaloneSessionJson();
    for (const k of AUTH_SESSION_KEYS) localStorage.setItem(k, sessionJson);
    for (const k of EMAIL_KEYS) localStorage.setItem(k, ARC_CIRCUIT_STANDALONE_EMAIL);
    for (const k of UID_KEYS) localStorage.setItem(k, ARC_CIRCUIT_STANDALONE_UID);

    localStorage.setItem('arc-onboarding-completed', 'true');
    localStorage.setItem('arc_stt_engine', 'cloud');
    localStorage.setItem('arc_tts_engine', 'cloud');
    localStorage.setItem('arc_ecad_kicad_tag_dismissed', '1');
    if (!localStorage.getItem('arc_circuit_isolated_v1')) {
      localStorage.removeItem('arc:active_chat_boot_cache_v1');
      localStorage.removeItem('arc_active_sid_global::__pico__');
      localStorage.removeItem('arc_active_chat_id_global::__pico__');
      localStorage.setItem('arc_circuit_isolated_v1', '1');
    }
  } catch {
    // Ignore storage unavailability
  }

  installCloudIdentityFetchInterceptor();
}
