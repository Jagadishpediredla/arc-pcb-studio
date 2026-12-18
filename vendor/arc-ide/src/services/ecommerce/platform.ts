/**
 * Platform Detection & Runtime Capabilities
 * Used across Arc Electronics components to adapt smoothly between:
 * 1. Cloud Web App (arc-landing-page)
 * 2. Desktop Client (arc-ide via Tauri)
 */

export const isArcIDE: boolean = typeof window !== 'undefined' && Boolean(
  (window as any).__TAURI_INTERNALS__ || 
  (window as any).__TAURI__ || 
  (window as any).__ARC_IDE__
);

export const isWeb: boolean = !isArcIDE;
