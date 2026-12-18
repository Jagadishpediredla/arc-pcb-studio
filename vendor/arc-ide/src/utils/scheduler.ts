/**
 * scheduler.ts — Cooperative Task Scheduling & Main Thread Yielding
 *
 * Implements modern web standards for Prioritized Task Scheduling and Long Task breaking:
 * - scheduler.yield() with setTimeout fallback to prevent main thread blocking (INP optimization)
 * - scheduler.postTask() with priority routing ('user-blocking', 'user-visible', 'background')
 * - chunkProcessing() helper to process large collections within 50ms budgets without dropping frames
 */

/**
 * Periodically yields execution back to the browser event loop so that user input,
 * mouse clicks, and layout paints can be serviced without UI freeze.
 */
export async function yieldToMainThread(): Promise<void> {
    if (typeof window !== 'undefined' && 'scheduler' in window && 'yield' in (window as any).scheduler) {
        await (window as any).scheduler.yield();
    } else {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
}

/**
 * Iterates through large collections yielding whenever the time slice exceeds maxDurationMs (default 50ms).
 */
export async function chunkProcessing<T, R>(
    items: T[],
    processItem: (item: T, index: number) => R | Promise<R>,
    maxDurationMs: number = 50
): Promise<R[]> {
    const results: R[] = [];
    let deadline = performance.now() + maxDurationMs;

    for (let i = 0; i < items.length; i++) {
        results.push(await processItem(items[i], i));
        if (performance.now() >= deadline) {
            await yieldToMainThread();
            deadline = performance.now() + maxDurationMs;
        }
    }

    return results;
}

/**
 * Schedules a task with priority ('user-blocking', 'user-visible', 'background').
 */
export function scheduleTask<T>(
    task: () => T | Promise<T>,
    priority: 'user-blocking' | 'user-visible' | 'background' = 'user-visible'
): Promise<T> {
    if (typeof window !== 'undefined' && 'scheduler' in window && 'postTask' in (window as any).scheduler) {
        return (window as any).scheduler.postTask(task, { priority });
    }

    if (priority === 'background' && typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        return new Promise<T>((resolve, reject) => {
            (window as any).requestIdleCallback(async () => {
                try {
                    resolve(await task());
                } catch (err) {
                    reject(err);
                }
            });
        });
    }

    return Promise.resolve().then(task);
}
