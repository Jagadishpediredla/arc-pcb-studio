/**
 * AgentJobManager — Non-Blocking Background Sub-Agent & Task Execution Engine
 * 
 * Strict portability constraint:
 * Pure TypeScript using standard Web APIs.
 * Zero Node/Electron native dependencies — ready for immediate use in arc-ide and arc-mobile.
 * 
 * Implements:
 * 1. Asynchronous sub-agent job spawning (the main LLM does not hang or freeze)
 * 2. Real-time background job state tracking (running, pending, completed, failed, cancelled)
 * 3. Reactive job completion callbacks (system notification injection on finish)
 * 4. Human vs Agent caller context passing
 */

import {
    ISpecialistAgent,
    AgentProgressEvent,
    ModelMessage,
    SpecialistTurnResult
} from '../types';
import { subAgentDraftManager } from './SubAgentDraftManager';
import { subAgentSessionBridge, normalizeSpecialistKey } from './SubAgentSessionBridge';
import { mergePriorAndCallerHistory } from './subAgentSessionPersistence';
import { mainAgentWakeupBridge } from './MainAgentWakeupBridge';

export type JobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
export type JobType = 'subagent' | 'terminal_command' | 'batch_task';

export interface AgentJob {
    id: string;
    type: JobType;
    specialist?: string;
    command?: string;
    description: string;
    status: JobStatus;
    createdAt: number;
    startedAt?: number;
    completedAt?: number;
    durationMs?: number;
    progressMessage?: string;
    workspaceDir?: string;
    result?: any;
    error?: string;
    abortController?: AbortController;
}

export type JobCompletionListener = (job: AgentJob) => void;

export class AgentJobManager {
    private jobs: Map<string, AgentJob> = new Map();
    private completionListeners: Set<JobCompletionListener> = new Set();
    private maxHistory: number = 100;
    private notifiedJobs: Set<string> = new Set();

    constructor(maxHistory = 100) {
        this.maxHistory = maxHistory;
    }

    /**
     * Spawns a sub-agent task in the background or synchronously.
     * Enforces single persistent conversation history, live draft step tracking,
     * multimodal image passing, and automatic Main Agent wakeup upon async completion.
     */
    async spawnSubagentJob(params: {
        agent: ISpecialistAgent;
        specialistName: string;
        message: string;
        guidedMessage?: string;
        intent?: string;
        isAsync?: boolean;
        caller?: 'human' | 'agent';
        images?: string[];
        history?: ModelMessage[];
    }): Promise<{
        jobId: string;
        status: JobStatus;
        message: string;
        result?: any;
    }> {
        const jobId = `job_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const abortController = new AbortController();
        const now = Date.now();
        const isAsyncExec = params.isAsync ?? true;

        const callerPrefix = params.caller === 'human'
            ? ''
            : '[CALLER: MAIN ARC AGENT]';
        const intentPrefix = params.intent
            ? `[COMMUNICATION INTENT: ${params.intent.toUpperCase()}]`
            : '';
        const guidedMessage = params.guidedMessage ?? (
            params.caller === 'human'
                ? params.message
                : [callerPrefix, intentPrefix, '', params.message].filter((s, idx) => idx === 2 || Boolean(s)).join('\n').trim()
        );

        const job: AgentJob = {
            id: jobId,
            type: 'subagent',
            specialist: params.specialistName,
            description: params.message.slice(0, 160),
            status: 'running',
            createdAt: now,
            startedAt: now,
            abortController
        };

        this.jobs.set(jobId, job);
        this.pruneOldJobs();

        // Initialize live draft buffer (Top: Main Agent prompt, Middle: tool deltas, Bottom: complete final output)
        subAgentDraftManager.initDraft({
            jobId,
            specialist: params.specialistName,
            intent: params.intent || 'TASK',
            prompt: params.message,
        });

        // Synchronous inline calls return directly to caller; do not double-wake Main Agent
        if (!isAsyncExec) {
            mainAgentWakeupBridge.markSyncJob(jobId);
        }

        const canonicalKey = normalizeSpecialistKey(params.specialistName);

        const executeBody = async () => {
            try {
                let turnResult: SpecialistTurnResult;

                if (canonicalKey) {
                    turnResult = await subAgentSessionBridge.enqueueTurn(canonicalKey, async () => {
                        if (abortController.signal.aborted) {
                            throw new Error('Sub-agent job cancelled before execution');
                        }
                        const { meta, priorModelHistory, streamingMsgId, attachments } =
                            await subAgentSessionBridge.beginDelegationTurn({
                                specialist: canonicalKey,
                                jobId,
                                intent: params.intent || 'TASK',
                                rawMessage: params.message,
                                guidedMessage,
                                images: params.images,
                            });

                        const effectiveHistory = mergePriorAndCallerHistory(priorModelHistory, params.history);

                        try {
                            const runTurnFn = params.agent.runTurn as (
                                u: string,
                                h: ModelMessage[],
                                p?: (event: AgentProgressEvent) => void,
                                a?: Array<{ content?: string; path?: string; mimeType?: string; name?: string }>,
                                o?: { signal?: AbortSignal }
                            ) => Promise<SpecialistTurnResult>;
                            const res = await runTurnFn.call(
                                params.agent,
                                guidedMessage,
                                effectiveHistory,
                                (progress: AgentProgressEvent) => {
                                    job.progressMessage = progress.message || progress.type;
                                    if (progress.type === 'tool_call' && progress.toolName) {
                                        subAgentDraftManager.recordToolStep(
                                            jobId,
                                            progress.toolName,
                                            progress.toolArgs,
                                            progress.metadata?.callId
                                        );
                                    }
                                    subAgentSessionBridge.recordProgressEvent(meta, streamingMsgId, progress);
                                },
                                attachments,
                                { signal: abortController.signal }
                            );

                            const wasAborted = abortController.signal.aborted;
                            await subAgentSessionBridge.finishDelegationTurn(meta, streamingMsgId, {
                                finalText: res.response,
                                isError: wasAborted || res.status === 'error',
                                error: wasAborted ? 'Sub-agent job cancelled' : res.error,
                            });
                            return res;
                        } catch (innerErr: any) {
                            await subAgentSessionBridge.finishDelegationTurn(meta, streamingMsgId, {
                                finalText: '',
                                isError: true,
                                error: innerErr?.message || String(innerErr),
                            });
                            throw innerErr;
                        }
                    });
                } else {
                    if (abortController.signal.aborted) {
                        throw new Error('Sub-agent job cancelled before execution');
                    }
                    const attachments = subAgentSessionBridge.buildImageAttachments(params.images, params.message);
                    const runTurnFn = params.agent.runTurn as (
                        u: string,
                        h: ModelMessage[],
                        p?: (event: AgentProgressEvent) => void,
                        a?: Array<{ content?: string; path?: string; mimeType?: string; name?: string }>,
                        o?: { signal?: AbortSignal }
                    ) => Promise<SpecialistTurnResult>;
                    turnResult = await runTurnFn.call(
                        params.agent,
                        guidedMessage,
                        params.history || [],
                        (progress: AgentProgressEvent) => {
                            job.progressMessage = progress.message || progress.type;
                            if (progress.type === 'tool_call' && progress.toolName) {
                                subAgentDraftManager.recordToolStep(
                                    jobId,
                                    progress.toolName,
                                    progress.toolArgs,
                                    progress.metadata?.callId
                                );
                            }
                        },
                        attachments,
                        { signal: abortController.signal }
                    );
                }

                const finishedAt = Date.now();
                job.completedAt = finishedAt;
                job.durationMs = finishedAt - (job.startedAt || finishedAt);

                if (abortController.signal.aborted) {
                    job.status = 'cancelled';
                    job.error = 'Sub-agent job cancelled';
                    subAgentDraftManager.cancelDraft(jobId, job.durationMs);
                } else if (turnResult.status === 'error') {
                    job.status = 'failed';
                    job.error = turnResult.error || 'Sub-agent reported turn error';
                    subAgentDraftManager.failDraft(jobId, job.error || 'Sub-agent execution failed', job.durationMs);
                } else {
                    job.status = 'completed';
                    job.result = turnResult.response;
                    subAgentDraftManager.completeDraft(jobId, turnResult.response, job.durationMs);
                }
            } catch (err: any) {
                const finishedAt = Date.now();
                job.completedAt = finishedAt;
                job.durationMs = finishedAt - (job.startedAt || finishedAt);
                job.status = abortController.signal.aborted ? 'cancelled' : 'failed';
                job.error = err?.message || String(err);
                if (job.status === 'cancelled') {
                    subAgentDraftManager.cancelDraft(jobId, job.durationMs);
                } else {
                    subAgentDraftManager.failDraft(jobId, job.error || 'Sub-agent execution failed', job.durationMs);
                }
            } finally {
                this.notifyCompletion(job);
            }
        };

        if (isAsyncExec) {
            // Launch asynchronously in background without awaiting
            void executeBody();
            return {
                jobId,
                status: 'running',
                message: `Sub-agent '${params.specialistName}' launched in background (Job ID: ${jobId}).\n[Live Delta Draft: Active — poll via manage_subagents(action="get_status", job_id="${jobId}")]\nThe main agent will be automatically re-invoked upon completion.`
            };
        } else {
            // Synchronous inline call
            await executeBody();
            return {
                jobId,
                status: job.status,
                message: job.status === 'completed' ? 'Sub-agent completed task' : `Sub-agent failed: ${job.error}`,
                result: job.result
            };
        }
    }

    /**
     * Gets live status and output of a specific job.
     */
    getJob(jobId: string): AgentJob | undefined {
        return this.jobs.get(jobId);
    }

    /**
     * Lists active or completed jobs.
     */
    listJobs(filter: 'all' | 'running' | 'completed' = 'all'): Array<Omit<AgentJob, 'abortController'>> {
        const list: Array<Omit<AgentJob, 'abortController'>> = [];
        for (const job of this.jobs.values()) {
            if (filter === 'running' && (job.status !== 'running' && job.status !== 'pending')) {
                continue;
            }
            if (filter === 'completed' && (job.status !== 'completed' && job.status !== 'failed' && job.status !== 'cancelled')) {
                continue;
            }
            const { abortController: _, ...clean } = job;
            list.push(clean);
        }
        return list.sort((a, b) => b.createdAt - a.createdAt);
    }

    /**
     * Cancels an active background job.
     */
    cancelJob(jobId: string): boolean {
        const job = this.jobs.get(jobId);
        if (!job || job.status !== 'running') {
            return false;
        }
        job.abortController?.abort();
        job.status = 'cancelled';
        job.completedAt = Date.now();
        if (job.startedAt) {
            job.durationMs = job.completedAt - job.startedAt;
        }
        subAgentDraftManager.cancelDraft(jobId, job.durationMs);
        this.notifyCompletion(job);
        return true;
    }

    /**
     * Awaits a background job until completion using exponential backoff polling.
     * Implements the OpenAI Codex awaiter pattern (codex-rs/core/src/agent/builtins/awaiter.toml).
     */
    async awaitJob(
        jobId: string,
        maxTimeoutMs: number = 60000,
        initialDelayMs: number = 500,
        maxDelayMs: number = 5000,
        signal?: AbortSignal
    ): Promise<AgentJob> {
        const job = this.jobs.get(jobId);
        if (!job) {
            throw new Error(`Job not found: ${jobId}`);
        }

        if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
            return job;
        }

        const startTime = Date.now();
        let currentDelay = initialDelayMs;

        while (Date.now() - startTime < maxTimeoutMs) {
            if (signal?.aborted) {
                const err = new Error(`Job ${jobId} await aborted by user`);
                err.name = 'AbortError';
                throw err;
            }
            await new Promise<void>((resolve, reject) => {
                let timer: ReturnType<typeof setTimeout>;
                const onAbort = () => {
                    clearTimeout(timer);
                    const err = new Error(`Job ${jobId} await aborted by user`);
                    err.name = 'AbortError';
                    reject(err);
                };
                timer = setTimeout(() => {
                    signal?.removeEventListener('abort', onAbort);
                    resolve();
                }, currentDelay);
                signal?.addEventListener('abort', onAbort, { once: true });
            });
            const currentJob = this.jobs.get(jobId);
            if (!currentJob) throw new Error(`Job ${jobId} disappeared while awaiting`);

            if (currentJob.status === 'completed' || currentJob.status === 'failed' || currentJob.status === 'cancelled') {
                return currentJob;
            }

            // Exponential backoff
            currentDelay = Math.min(currentDelay * 1.5, maxDelayMs);
        }

        return this.jobs.get(jobId)!;
    }

    /**
     * Subscribes to job completion events.
     */
    onJobCompleted(listener: JobCompletionListener): () => void {
        this.completionListeners.add(listener);
        return () => this.completionListeners.delete(listener);
    }

    /**
     * Formats a reactive system notification block for injection into conversation history.
     */
    formatCompletionNotification(job: AgentJob): string {
        const statusLabel = job.status.toUpperCase();
        const durationSec = ((job.durationMs || 0) / 1000).toFixed(1);
        const output = job.result
            ? (typeof job.result === 'string' ? job.result : JSON.stringify(job.result))
            : (job.error || 'No output produced');

        const workspacePart = job.workspaceDir
            ? `Intercom Workspace: ${job.workspaceDir}\nRules: Shared temporary workspace retained for 10 minutes. Live transcript.jsonl, status.json, and output files are preserved here.\n`
            : '';

        return `\n<SYSTEM_NOTIFICATION>\n[BACKGROUND JOB ${statusLabel}]\nJob ID: ${job.id}\nSpecialist: ${job.specialist || job.type}\nDuration: ${durationSec}s\n${workspacePart}Result:\n${output}\n</SYSTEM_NOTIFICATION>\n`;
    }

    private notifyCompletion(job: AgentJob) {
        if (this.notifiedJobs.has(job.id)) return;
        this.notifiedJobs.add(job.id);
        if (this.notifiedJobs.size > this.maxHistory * 2) {
            const first = this.notifiedJobs.values().next().value;
            if (first) this.notifiedJobs.delete(first);
        }
        for (const listener of this.completionListeners) {
            try {
                listener(job);
            } catch (err) {
                console.error('[AgentJobManager] Listener error:', err);
            }
        }
        void mainAgentWakeupBridge.notifyJobFinished(job);
    }

    private pruneOldJobs() {
        const TERMINAL_JOB_TTL_MS = 30 * 60 * 1000;
        const MAX_TERMINAL_JOBS = 50;
        const now = Date.now();

        const terminal = Array.from(this.jobs.entries())
            .filter(([_, j]) => j.status !== 'running' && j.status !== 'pending')
            .sort((a, b) => (a[1].completedAt || a[1].createdAt) - (b[1].completedAt || b[1].createdAt));

        for (const [id, j] of terminal) {
            const finishedAt = j.completedAt || j.createdAt;
            if (now - finishedAt > TERMINAL_JOB_TTL_MS) {
                this.jobs.delete(id);
                this.notifiedJobs.delete(id);
            }
        }

        const remainingTerminal = Array.from(this.jobs.entries())
            .filter(([_, j]) => j.status !== 'running' && j.status !== 'pending')
            .sort((a, b) => (a[1].completedAt || a[1].createdAt) - (b[1].completedAt || b[1].createdAt));

        while ((remainingTerminal.length > MAX_TERMINAL_JOBS || this.jobs.size > this.maxHistory) && remainingTerminal.length > 0) {
            const oldest = remainingTerminal.shift();
            if (oldest) {
                this.jobs.delete(oldest[0]);
                this.notifiedJobs.delete(oldest[0]);
            }
        }
    }

    /**
     * Aborts all active background jobs and clears listeners/maps on teardown.
     */
    dispose(): void {
        for (const job of this.jobs.values()) {
            if (job.status === 'running' || job.status === 'pending') {
                job.abortController?.abort();
                job.status = 'cancelled';
                job.completedAt = Date.now();
                subAgentDraftManager.cancelDraft(job.id, job.durationMs);
            }
        }
        this.completionListeners.clear();
        this.notifiedJobs.clear();
        this.jobs.clear();
    }
}
