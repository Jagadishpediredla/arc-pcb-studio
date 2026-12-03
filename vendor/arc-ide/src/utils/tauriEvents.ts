import { listen, type Event } from '@tauri-apps/api/event';

function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
}

/**
 * Race-safe wrapper around Tauri's async `listen()`.
 * Guarantees cleanup if the caller unmounts or re-runs an effect before `listen()` resolves.
 */
export function subscribeTauriEvent<T = unknown>(
  eventName: string,
  handler: (event: Event<T>) => void,
  options?: { requireTauri?: boolean }
): () => void {
  if (options?.requireTauri && !isTauriRuntime()) {
    return () => {};
  }

  let disposed = false;
  let unlisten: (() => void) | undefined;

  listen<T>(eventName, handler)
    .then((fn) => {
      if (disposed) {
        try {
          fn();
        } catch {
          // Ignore teardown errors on already-disposed listener
        }
        return;
      }
      unlisten = fn;
    })
    .catch((err) => {
      if (!disposed && isTauriRuntime()) {
        console.warn(`[TauriEvents] Failed to listen to "${eventName}":`, err);
      }
    });

  return () => {
    disposed = true;
    if (unlisten) {
      const fn = unlisten;
      unlisten = undefined;
      try {
        fn();
      } catch {
        // Ignore teardown errors
      }
    }
  };
}
