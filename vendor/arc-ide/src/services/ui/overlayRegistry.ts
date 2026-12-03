import { useEffect, useRef } from 'react';

/**
 * Semantic Z-Index hierarchy shared across workspace layers, overlays, and modals.
 */
export const Z_INDEX = {
  BASE: 0,
  ACTIVE_TAB_LAYER: 10,
  DIFF_LAYER: 50,
  SIDEBAR_FLOAT: 80,
  FULLSCREEN_BACKDROP: 99985,
  FULLSCREEN_PANE: 99990,
  MODAL: 100000,
  POPOVER_MENU: 100005,
  TOAST: 100020,
  SPLASH: 100050,
} as const;

export const OVERLAY_PRIORITY = {
  FULLSCREEN_PANE: 200,
  MODAL: 300,
  POPOVER_MENU: 400,
  CRITICAL_PROMPT: 500,
} as const;

interface RegisteredOverlay {
  id: string;
  priority: number;
  registeredAt: number;
  onDismiss: () => void;
}

const activeOverlays = new Map<string, RegisteredOverlay>();
let listenerAttached = false;
let sequence = 0;

function handleGlobalEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || activeOverlays.size === 0) return;

  const sorted = Array.from(activeOverlays.values()).sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.registeredAt - a.registeredAt;
  });

  const top = sorted[0];
  if (!top) return;

  event.preventDefault();
  event.stopImmediatePropagation();
  top.onDismiss();
}

function ensureGlobalListener(): void {
  if (typeof window === 'undefined' || listenerAttached) return;
  window.addEventListener('keydown', handleGlobalEscape, true);
  listenerAttached = true;
}

function teardownGlobalListenerIfEmpty(): void {
  if (typeof window === 'undefined' || !listenerAttached || activeOverlays.size > 0) return;
  window.removeEventListener('keydown', handleGlobalEscape, true);
  listenerAttached = false;
}

export function registerOverlayDismissHandler(
  id: string,
  priority: number,
  onDismiss: () => void
): () => void {
  ensureGlobalListener();
  sequence += 1;
  activeOverlays.set(id, {
    id,
    priority,
    registeredAt: sequence,
    onDismiss,
  });

  return () => {
    activeOverlays.delete(id);
    teardownGlobalListenerIfEmpty();
  };
}

export function useDismissibleOverlay(
  id: string,
  isOpen: boolean,
  onDismiss: () => void,
  priority: number = OVERLAY_PRIORITY.POPOVER_MENU
): void {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!isOpen) return;
    return registerOverlayDismissHandler(id, priority, () => {
      onDismissRef.current();
    });
  }, [id, isOpen, priority]);
}

export function getActiveOverlayIds(): string[] {
  return Array.from(activeOverlays.keys());
}
