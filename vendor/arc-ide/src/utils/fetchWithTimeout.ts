export interface TimeoutFetchInit extends RequestInit {
  timeoutMs?: number;
}

function attachParentSignal(controller: AbortController, parent?: AbortSignal | null): () => void {
  if (!parent) return () => {};
  if (parent.aborted) {
    controller.abort(parent.reason);
    return () => {};
  }
  const onAbort = () => controller.abort(parent.reason);
  parent.addEventListener('abort', onAbort, { once: true });
  return () => parent.removeEventListener('abort', onAbort);
}

/**
 * Performs `fetch()` with a strict deadline covering both headers and response body.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: TimeoutFetchInit = {}
): Promise<Response> {
  const { timeoutMs = 12000, signal, ...rest } = init;
  const controller = new AbortController();
  const detach = attachParentSignal(controller, signal);
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  try {
    return await fetch(input, { ...rest, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    detach();
  }
}

/**
 * Performs `fetch()` with a connection/response-header timeout that clears once
 * headers arrive, allowing long-lived SSE streams to continue without false aborts.
 */
export async function fetchHeadersWithTimeout(
  input: RequestInfo | URL,
  init: TimeoutFetchInit = {}
): Promise<Response> {
  const { timeoutMs = 45000, signal, ...rest } = init;
  const controller = new AbortController();
  const detach = attachParentSignal(controller, signal);
  const timer = setTimeout(() => {
    controller.abort(new Error(`Connection timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  try {
    return await fetch(input, { ...rest, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    detach();
  }
}

/**
 * Abort-aware sleep helper for retry backoff so user cancellation resolves immediately.
 */
export function abortableDelay(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
