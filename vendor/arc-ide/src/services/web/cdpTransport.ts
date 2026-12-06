/**
 * cdpTransport.ts — CORS-free CDP target discovery and background child WebView
 * lifecycle management for both Tauri packaged builds and Vite dev harness.
 */

export class AsyncLock {
  private queue: Array<() => void> = [];
  private locked = false;

  async acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const release = () => {
        if (this.queue.length > 0) {
          const next = this.queue.shift()!;
          next();
        } else {
          this.locked = false;
        }
      };

      if (!this.locked) {
        this.locked = true;
        resolve(release);
      } else {
        this.queue.push(() => resolve(release));
      }
    });
  }
}

export const cdpBrowserLock = new AsyncLock();

let cachedWorkerTargetId: string | null = null;

export function invalidateBackgroundBrowserCache(): void {
  cachedWorkerTargetId = null;
}

export function hasTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke)
  );
}

async function invokeNativeTauri<T>(cmd: string, args?: Record<string, any>): Promise<T> {
  try {
    const mod = await import('@tauri-apps/api/core');
    if (mod && typeof mod.invoke === 'function') {
      return await mod.invoke<T>(cmd, args);
    }
  } catch {}
  const direct =
    (window as any).__TAURI_INTERNALS__?.invoke ||
    (window as any).__TAURI__?.invoke;
  if (typeof direct === 'function') {
    return await direct(cmd, args);
  }
  throw new Error('Tauri invoke unavailable');
}

function isMainWindow(t: any): boolean {
  try {
    const origin = new URL(t.url).origin;
    return origin === 'http://localhost:1425' || origin === 'http://127.0.0.1:1425' || origin === 'http://localhost:1420' || origin === 'http://127.0.0.1:1420';
  } catch {
    return false;
  }
}

export async function fetchAllCdpTargets(): Promise<any[]> {
  // Packaged consumer WebView2 builds: discover targets via Rust reqwest (bypasses CORS).
  if (hasTauriRuntime()) {
    try {
      const nativeTargets = await invokeNativeTauri<any[]>('fetch_cdp_targets');
      if (Array.isArray(nativeTargets) && nativeTargets.length > 0) {
        return nativeTargets;
      }
    } catch {}
  }

  const hosts = ['127.0.0.1', '[::1]'];
  const allTargets: any[] = [];
  for (const host of hosts) {
    try {
      const res = await fetch(`http://${host}:9425/json`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list)) {
          for (const item of list) {
            if (!allTargets.some((existing) => existing.id === item.id)) {
              allTargets.push(item);
            }
          }
        }
      }
    } catch {}
  }
  return allTargets;
}

export async function getBackgroundBrowserPage(): Promise<{
  wsUrl: string;
  title: string;
  url: string;
}> {
  let targets = await fetchAllCdpTargets();
  const cached = targets.find(t => t.id === cachedWorkerTargetId && t.webSocketDebuggerUrl);
  if (cached) return { wsUrl: cached.webSocketDebuggerUrl, title: cached.title || '', url: cached.url || '' };

  // Match the dedicated worker's unique bootstrap URL before navigating a CDP target.
  // A regular user tab can be present on the same port.
  const url = `https://www.google.com/#arc-worker-${globalThis.crypto.randomUUID()}`;
  const tabId = 'ai-worker';
  if (hasTauriRuntime()) {
    await invokeNativeTauri('embedded_browser_attach', { tabId, url, x: -20000, y: -20000, width: 1024, height: 768 });
    await invokeNativeTauri('embedded_browser_navigate', { tabId, url });
  } else {
    const mainPage = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl && isMainWindow(t));
    if (!mainPage) throw new Error('The Arc IDE development WebView is unavailable.');
    await evaluateCdp(mainPage.webSocketDebuggerUrl, `(async () => {
      const invoke = window.__TAURI_INTERNALS__?.invoke;
      if (!invoke) throw new Error('The Arc IDE native bridge is unavailable.');
      await invoke('embedded_browser_attach', ${JSON.stringify({ tabId, url, x: -20000, y: -20000, width: 1024, height: 768 })});
      await invoke('embedded_browser_navigate', ${JSON.stringify({ tabId, url })});
    })()`);
  }

  for (let attempt = 0; attempt < 12; attempt++) {
    targets = await fetchAllCdpTargets();
    const worker = targets.find(t => t.type === 'page' && t.url === url && t.webSocketDebuggerUrl);
    if (worker) {
      cachedWorkerTargetId = worker.id;
      return { wsUrl: worker.webSocketDebuggerUrl, title: worker.title || '', url: worker.url };
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('Could not locate the dedicated Arc Browser research tab.');
}

async function sendCdp(wsUrl: string, method: string, params: object, timeoutMs: number): Promise<any> {
  if (hasTauriRuntime()) {
    try {
      return await invokeNativeTauri<any>('cdp_send_command', {
        wsUrl,
        method,
        params,
        timeoutMs,
      });
    } catch (nativeErr: any) {
      const msg = nativeErr?.message || String(nativeErr || '');
      if (!/command .* not found|unavailable/i.test(msg)) {
        throw nativeErr instanceof Error ? nativeErr : new Error(msg);
      }
    }
  }
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const finish = (error: Error | null, result?: unknown) => {
      clearTimeout(timer);
      ws.onclose = null;
      ws.close();
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => finish(new Error(`Arc Browser ${method} timed out`)), timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
    ws.onmessage = event => {
      try {
        const message = JSON.parse(String(event.data));
        if (message.id !== 1) return;
        if (message.error) finish(new Error(message.error.message));
        else finish(null, message.result);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    };
    ws.onerror = () => finish(new Error('Arc Browser WebSocket connection failed.'));
    ws.onclose = () => finish(new Error('Arc Browser WebSocket closed before responding.'));
  });
}

export async function evaluateCdp(wsUrl: string, expression: string, timeoutMs = 15000): Promise<any> {
  const response = await sendCdp(wsUrl, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
  }
  return response.result?.value;
}

export async function navigateCdp(wsUrl: string, url: string, timeoutMs = 8000): Promise<void> {
  let response = await sendCdp(wsUrl, 'Page.navigate', { url }, timeoutMs);
  if (response.errorText && /ERR_ABORTED/i.test(response.errorText)) {
    await sendCdp(wsUrl, 'Page.stopLoading', {}, 2000).catch(() => {});
    await new Promise((r) => setTimeout(r, 250));
    response = await sendCdp(wsUrl, 'Page.navigate', { url }, timeoutMs);
  }
  if (response.errorText) throw new Error(response.errorText);
}
