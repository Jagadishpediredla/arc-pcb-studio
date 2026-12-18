/**
 * MainAgentWakeupBridge — Automatic Re-Invocation of Main Agent on Sub-Agent Completion
 *
 * When a background/async sub-agent completes its turn (zero remaining tool calls) or fails:
 *   1. Reads any final unseen steps from SubAgentDraftManager so no step is missed or repeated.
 *   2. Formats a compact, high-signal completion wakeup notification containing the specialist's
 *      complete final response.
 *   3. Automatically invokes the Main Agent:
 *      - If Main Agent is IDLE: starts a new Main Agent turn immediately (`triggerIdleTurn`)
 *      - If Main Agent is RUNNING: injects/queues into the active turn (`queueOrSteerBusyTurn`)
 *   4. Never double-wakes for synchronous `action='call'` jobs that already return inline.
 */

import type { AgentJob } from './AgentJobManager';
import { subAgentDraftManager } from './SubAgentDraftManager';

export interface MainAgentRuntimeHandle {
    sessionId: string;
    isRunning: () => boolean;
    triggerIdleTurn: (text: string) => Promise<void> | void;
    queueOrSteerBusyTurn: (text: string) => Promise<void> | void;
}

class MainAgentWakeupBridge {
    private activeHandle: MainAgentRuntimeHandle | null = null;
    private syncJobIds = new Set<string>();
    private deliveredJobIds = new Set<string>();
    private pendingWakeups: string[] = [];

    /**
     * Marks a job as synchronously awaited by an inline tool call so it does not
     * also trigger an external re-invocation when it finishes.
     */
    markSyncJob(jobId: string): void {
        if (jobId) this.syncJobIds.add(jobId);
    }

    unmarkSyncJob(jobId: string): void {
        if (jobId) this.syncJobIds.delete(jobId);
    }

    /**
     * Registers the active Main Agent ChatSidebar instance for automatic wake-ups.
     * Flushes any pending wake-up messages queued while the Main Agent was unmounted.
     */
    registerMainAgent(handle: MainAgentRuntimeHandle): () => void {
        this.activeHandle = handle;

        if (this.pendingWakeups.length > 0) {
            const queued = [...this.pendingWakeups];
            this.pendingWakeups = [];
            void (async () => {
                for (const msg of queued) {
                    await this.dispatchToHandle(handle, msg);
                }
            })();
        }

        return () => {
            if (this.activeHandle === handle) {
                this.activeHandle = null;
            }
        };
    }

    hasRegisteredHandler(): boolean {
        return this.activeHandle !== null;
    }

    /**
     * Builds the compact wakeup payload from the finished job and its draft.
     */
    formatWakeupPayload(job: AgentJob): string {
        const delta = subAgentDraftManager.getDeltaStatus(job.id, 'MAIN_AGENT');
        const statusLabel = job.status.toUpperCase();
        const durationSec = ((job.durationMs || 0) / 1000).toFixed(1);
        const output = job.status === 'completed'
            ? (typeof job.result === 'string'
                ? job.result
                : JSON.stringify(job.result ?? ''))
            : (job.error || 'Sub-agent failed without output');

        let toolsSummary = '';
        if (delta.new_tool_steps.length > 0) {
            const counts = new Map<string, number>();
            for (const step of delta.new_tool_steps) {
                const name = step.toolName || 'tool';
                counts.set(name, (counts.get(name) || 0) + 1);
            }
            const parts: string[] = [];
            for (const [name, count] of counts.entries()) {
                parts.push(count > 1 ? `${name} x${count}` : name);
            }
            toolsSummary = ` | ${parts.join(', ')}`;
        }

        const specialist = job.specialist || 'SUBAGENT';
        return [
            `<SYSTEM_NOTIFICATION>`,
            `[SUBAGENT ${specialist} ${statusLabel} (${durationSec}s${toolsSummary})]`,
            output,
            `</SYSTEM_NOTIFICATION>`,
        ].join('\n');
    }

    /**
     * Called when an AgentJob completes, fails, or cancels.
     */
    async notifyJobFinished(job: AgentJob): Promise<void> {
        if (!job?.id) return;
        if (this.syncJobIds.has(job.id)) {
            this.syncJobIds.delete(job.id);
            return;
        }
        if (job.status === 'cancelled' || this.deliveredJobIds.has(job.id)) {
            return;
        }
        this.deliveredJobIds.add(job.id);

        const payload = this.formatWakeupPayload(job);

        if (typeof window !== 'undefined') {
            try {
                window.dispatchEvent(new CustomEvent('arc-subagent-completed', {
                    detail: {
                        jobId: job.id,
                        specialist: job.specialist,
                        status: job.status,
                        payload,
                    }
                }));
            } catch {}
        }

        if (this.activeHandle) {
            await this.dispatchToHandle(this.activeHandle, payload);
        } else {
            this.pendingWakeups.push(payload);
        }
    }

    private async dispatchToHandle(handle: MainAgentRuntimeHandle, payload: string): Promise<void> {
        try {
            if (handle.isRunning()) {
                await handle.queueOrSteerBusyTurn(payload);
            } else {
                await handle.triggerIdleTurn(payload);
            }
        } catch (err) {
            console.error('[MainAgentWakeupBridge] Failed to wake Main Agent:', err);
        }
    }

    resetForTests(): void {
        this.activeHandle = null;
        this.syncJobIds.clear();
        this.deliveredJobIds.clear();
        this.pendingWakeups = [];
    }
}

export const mainAgentWakeupBridge = new MainAgentWakeupBridge();
