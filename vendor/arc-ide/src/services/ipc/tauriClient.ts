import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export interface IpcInvokeOptions {
  /** Single-flight key: concurrent invokes sharing the same key await one IPC request. */
  dedupeKey?: string;
  /** Optional timeout in milliseconds. Rejects with IpcError on expiry. */
  timeoutMs?: number;
}

export class IpcError extends Error {
  readonly command: string;
  readonly cause: unknown;
  readonly timedOut: boolean;

  constructor(command: string, cause: unknown, timedOut = false) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`[IPC:${command}] ${timedOut ? 'Timed out: ' : ''}${detail}`);
    this.name = 'IpcError';
    this.command = command;
    this.cause = cause;
    this.timedOut = timedOut;
  }
}

const inFlightInvokes = new Map<string, Promise<unknown>>();

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);
}

export async function tauriInvoke<T>(
  command: string,
  args?: Record<string, unknown>,
  options?: IpcInvokeOptions
): Promise<T> {
  if (!isTauriRuntime()) {
    throw new IpcError(command, new Error('Tauri runtime is not available'));
  }

  const dedupeKey = options?.dedupeKey;
  if (dedupeKey) {
    const existing = inFlightInvokes.get(dedupeKey);
    if (existing) {
      return existing as Promise<T>;
    }
  }

  const execute = (): Promise<T> => {
    const rawPromise = invoke<T>(command, args).catch((err) => {
      throw err instanceof IpcError ? err : new IpcError(command, err);
    });

    if (!options?.timeoutMs || options.timeoutMs <= 0) {
      return rawPromise;
    }

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new IpcError(command, new Error(`Exceeded ${options.timeoutMs}ms`), true));
        }
      }, options.timeoutMs);

      rawPromise.then(
        (res) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(res);
          }
        },
        (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
        }
      );
    });
  };

  const promise = execute();

  if (!dedupeKey) {
    return promise;
  }

  inFlightInvokes.set(dedupeKey, promise);
  return promise.finally(() => {
    if (inFlightInvokes.get(dedupeKey) === promise) {
      inFlightInvokes.delete(dedupeKey);
    }
  });
}

/**
 * Subscribe to a Tauri backend event with mount-race protection.
 * If the returned disposer runs before listen() resolves, the listener is
 * immediately unregistered on resolution.
 */
export function tauriListen<T>(
  eventName: string,
  handler: (payload: T) => void
): () => void {
  if (!isTauriRuntime()) {
    return () => {};
  }

  let disposed = false;
  let unlisten: UnlistenFn | null = null;

  listen<T>(eventName, (event) => {
    if (!disposed) {
      handler(event.payload);
    }
  })
    .then((fn) => {
      if (disposed) {
        try {
          fn();
        } catch {}
      } else {
        unlisten = fn;
      }
    })
    .catch((err) => {
      if (!disposed) {
        console.error(`[tauriListen:${eventName}] Failed to attach listener:`, err);
      }
    });

  return () => {
    disposed = true;
    if (unlisten) {
      try {
        unlisten();
      } catch {}
      unlisten = null;
    }
  };
}

export function getInFlightInvokeCount(): number {
  return inFlightInvokes.size;
}
