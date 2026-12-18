/**
 * Live Agent 3D Viewport Visual Capture Bridge (`arc-mcad-capture-views`).
 * Supports multi-angle captures (including `back`/`rear`, `xray`, `translucent`,
 * `section_xz`, `section_yz`, `pcb_split_cutaway`, `exploded`), part hiding
 * (`hide_parts`, e.g. lid-off internal audit), `focus_part` close-up zoom, and
 * arbitrary custom azimuth/elevation angles with lossless viewport restoration.
 */

export const MCAD_STANDARD_CAPTURE_PRESETS = [
  'iso_front',
  'iso_rear',
  'top',
  'front',
  'back',
  'rear',
  'left',
  'right',
  'bottom',
  'xray',
  'translucent',
  'section_xz',
  'section_yz',
  'pcb_split_cutaway',
  'exploded',
  'exploded_audit',
] as const;

export type McadCapturePresetId = (typeof MCAD_STANDARD_CAPTURE_PRESETS)[number] | string;

export interface McadCustomCaptureAngle {
  label?: string;
  azimuth_deg: number;
  elevation_deg: number;
  mode?: 'shaded-edges' | 'xray' | 'translucent' | 'wireframe';
}

function dispatchBusEvent(bus: EventBusLike, type: string, detail: unknown): void {
  if (typeof CustomEvent !== 'undefined' && typeof EventTarget !== 'undefined' && bus instanceof EventTarget) {
    bus.dispatchEvent(new CustomEvent(type, { detail }));
  } else {
    bus.dispatchEvent({ type, detail });
  }
}

export const MCAD_CAPTURE_REQUEST_EVENT = 'arc-mcad-capture-views-request';
export const MCAD_CAPTURE_RESPONSE_EVENT = 'arc-mcad-capture-views-response';
export const MCAD_CAPTURE_READY_EVENT = 'arc-mcad-capture-ready';

export interface McadCapturedViewSnapshot {
  presetId: string;
  width: number;
  height: number;
  dataUrlPng: string;
  capturedAtMs: number;
}

export interface McadCaptureViewsRequest {
  requestId: string;
  presets: string[];
  widthPx?: number;
  heightPx?: number;
  hideParts?: string[];
  focusPart?: string;
  customAngles?: McadCustomCaptureAngle[];
}

export interface McadCaptureViewsResponse {
  requestId: string;
  ok: boolean;
  snapshots: McadCapturedViewSnapshot[];
  error?: string;
}

export interface EventBusLike {
  addEventListener(type: string, listener: (ev: any) => void): void;
  removeEventListener(type: string, listener: (ev: any) => void): void;
  dispatchEvent(ev: any): boolean;
}

let _reqCounter = 0;
let _hasRegisteredHandler = false;

export function isMcadCaptureHandlerReady(): boolean {
  return _hasRegisteredHandler;
}

/**
 * Registers a viewer-side capture handler on the event bus.
 * Returns an unsubscribe cleanup callback.
 */
export function registerMcadCaptureHandler(
  bus: EventBusLike,
  captureFn: (req: McadCaptureViewsRequest) => Promise<McadCapturedViewSnapshot[]>
): () => void {
  _hasRegisteredHandler = true;
  dispatchBusEvent(bus, MCAD_CAPTURE_READY_EVENT, { ready: true });

  const onRequest = async (ev: any) => {
    const detail = ev?.detail as McadCaptureViewsRequest | undefined;
    if (!detail?.requestId || !Array.isArray(detail.presets)) return;
    let payload: McadCaptureViewsResponse;
    try {
      const snapshots = await captureFn(detail);
      payload = { requestId: detail.requestId, ok: true, snapshots };
    } catch (err) {
      payload = {
        requestId: detail.requestId,
        ok: false,
        snapshots: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
    dispatchBusEvent(bus, MCAD_CAPTURE_RESPONSE_EVENT, payload);
  };

  bus.addEventListener(MCAD_CAPTURE_REQUEST_EVENT, onRequest);
  return () => {
    _hasRegisteredHandler = false;
    bus.removeEventListener(MCAD_CAPTURE_REQUEST_EVENT, onRequest);
  };
}

/**
 * Requests a batch of framed PNG views from the active 3D viewport with timeout safety.
 */
export function requestMcadVisualCaptures(
  bus: EventBusLike,
  presets: string[],
  opts?: {
    widthPx?: number;
    heightPx?: number;
    timeoutMs?: number;
    hideParts?: string[];
    focusPart?: string;
    customAngles?: McadCustomCaptureAngle[];
  }
): Promise<McadCaptureViewsResponse> {
  const requestId = `mcad_cap_${Date.now()}_${++_reqCounter}`;
  const timeoutMs = opts?.timeoutMs ?? 8000;

  return new Promise<McadCaptureViewsResponse>((resolve) => {
    let settled = false;
    const finish = (resp: McadCaptureViewsResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bus.removeEventListener(MCAD_CAPTURE_RESPONSE_EVENT, onResponse);
      resolve(resp);
    };

    const onResponse = (ev: any) => {
      const detail = ev?.detail as McadCaptureViewsResponse | undefined;
      if (!detail || detail.requestId !== requestId) return;
      finish(detail);
    };

    const timer = setTimeout(() => {
      finish({
        requestId,
        ok: false,
        snapshots: [],
        error: `Timed out after ${timeoutMs}ms waiting for 3D viewport visual capture.`,
      });
    }, timeoutMs);

    bus.addEventListener(MCAD_CAPTURE_RESPONSE_EVENT, onResponse);
    dispatchBusEvent(bus, MCAD_CAPTURE_REQUEST_EVENT, {
      requestId,
      presets,
      widthPx: opts?.widthPx ?? 960,
      heightPx: opts?.heightPx ?? 640,
      ...(opts?.hideParts?.length ? { hideParts: opts.hideParts } : {}),
      ...(opts?.focusPart ? { focusPart: opts.focusPart } : {}),
      ...(opts?.customAngles?.length ? { customAngles: opts.customAngles } : {}),
    } satisfies McadCaptureViewsRequest);
  });
}
