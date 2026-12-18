/**
 * SubAgentDraftManager — Live Token-Efficient Progress Draft & Delta Cursor Engine
 *
 * Maintains a lightweight live draft per Main-Agent -> Sub-Agent delegation:
 *   Top    : Original prompt/task sent by the Main Agent
 *   Middle : Instantaneous ordered tool steps `{ index, toolName, description }` (ZERO args JSON / outputs)
 *   Bottom : Final complete sub-agent response (recorded when turn ends with 0 tool calls)
 *
 * `getDeltaStatus(jobIdOrSpecialist, consumerId)` uses a per-consumer cursor so repeated
 * status polls return ONLY new tool steps since the previous check—never re-dumping earlier steps.
 */

import { extractToolStepDescription } from './toolDescriptionSchema';

export type DraftStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export interface DraftToolStep {
    index: number; // 1-based step number
    toolName: string;
    description: string;
    timestamp: number;
}

export interface SubAgentDraft {
    jobId: string;
    specialist: string;
    intent: string;
    prompt: string;
    status: DraftStatus;
    createdAt: number;
    updatedAt: number;
    completedAt?: number;
    durationMs?: number;
    toolSteps: DraftToolStep[];
    finalResponse?: string;
    error?: string;
}

export interface SubAgentDeltaStatus {
    found: boolean;
    job_id: string;
    specialist: string;
    status: DraftStatus | 'not_found';
    is_first_poll: boolean;
    task_prompt: string;
    delta_from_step: number;
    delta_to_step: number;
    total_steps_so_far: number;
    new_tool_steps: DraftToolStep[];
    final_response?: string;
    error?: string;
    duration_ms?: number;
    formatted_report: string;
}

const KNOWN_SPECIALISTS = new Set(['OFFICE', 'PICO', 'SHOPPEE']);

function normalizeDraftSpecialist(raw?: string): string {
    const upper = (raw || '').trim().toUpperCase();
    return upper === 'DATACORE' ? 'KNOWLEDGE' : upper;
}

class SubAgentDraftManager {
    private drafts = new Map<string, SubAgentDraft>();
    private latestJobBySpecialist = new Map<string, string>();
    private invocationToJobId = new Map<string, string>();
    private consumerCursors = new Map<string, number>(); // key: `${jobId}::${consumerId}` -> last returned step count
    private listeners = new Set<(draft: SubAgentDraft) => void>();
    private maxDrafts = 100;

    /**
     * Subscribes a listener to live draft updates (create, tool step, complete, fail).
     */
    subscribe(listener: (draft: SubAgentDraft) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private emitUpdate(draft: SubAgentDraft): void {
        this.listeners.forEach((listener) => {
            try {
                listener(draft);
            } catch (err) {
                console.error('[SubAgentDraftManager] Listener error:', err);
            }
        });
        if (typeof window !== 'undefined') {
            try {
                window.dispatchEvent(
                    new CustomEvent('arc-subagent-draft-update', { detail: { ...draft } })
                );
            } catch {}
        }
    }

    /**
     * Returns the currently running sub-agent draft if one is actively executing.
     */
    getActiveRunningDraft(): SubAgentDraft | undefined {
        const all = Array.from(this.drafts.values());
        return all
            .filter((d) => d.status === 'running')
            .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    }

    /**
     * Clears all drafts, jobs, and cursors (used in tests and session resets).
     */
    clear(): void {
        this.drafts.clear();
        this.latestJobBySpecialist.clear();
        this.invocationToJobId.clear();
        this.consumerCursors.clear();
    }

    /**
     * Associates a tool invocation ID with a sub-agent job ID.
     */
    associateInvocation(invocationId: string, jobId: string): void {
        if (!invocationId || !jobId) return;
        this.invocationToJobId.set(invocationId, jobId);
    }

    initDraft(params: {
        jobId: string;
        specialist: string;
        intent?: string;
        prompt: string;
    }): SubAgentDraft {
        const now = Date.now();
        const spec = normalizeDraftSpecialist(params.specialist);
        const draft: SubAgentDraft = {
            jobId: params.jobId,
            specialist: spec,
            intent: (params.intent || 'TASK').trim().toUpperCase(),
            prompt: (params.prompt || '').trim(),
            status: 'running',
            createdAt: now,
            updatedAt: now,
            toolSteps: [],
        };

        this.drafts.set(params.jobId, draft);
        if (spec) {
            this.latestJobBySpecialist.set(spec, params.jobId);
        }
        this.pruneOldDrafts();
        this.emitUpdate(draft);
        return draft;
    }

    recordToolStep(
        jobId: string,
        toolName: string,
        args?: Record<string, any>,
        callId?: string
    ): DraftToolStep | null {
        const draft = this.drafts.get(jobId);
        if (!draft) return null;

        if (callId) {
            const existing = draft.toolSteps.find((s) => s.callId === callId);
            if (existing) {
                existing.description = extractToolStepDescription(toolName, args);
                draft.updatedAt = Date.now();
                this.emitUpdate(draft);
                return existing;
            }
        }

        const step: DraftToolStep = {
            index: draft.toolSteps.length + 1,
            toolName: toolName || 'unknown_tool',
            description: extractToolStepDescription(toolName, args),
            timestamp: Date.now(),
            ...(callId ? { callId } : {}),
        };
        draft.toolSteps.push(step);
        draft.updatedAt = step.timestamp;
        this.emitUpdate(draft);
        return step;
    }

    completeDraft(jobId: string, finalResponse: string, durationMs?: number): SubAgentDraft | null {
        const draft = this.drafts.get(jobId);
        if (!draft) return null;

        const now = Date.now();
        draft.status = 'completed';
        draft.finalResponse = finalResponse || '';
        draft.completedAt = now;
        draft.updatedAt = now;
        draft.durationMs = durationMs ?? (now - draft.createdAt);
        this.emitUpdate(draft);
        return draft;
    }

    failDraft(jobId: string, error: string, durationMs?: number): SubAgentDraft | null {
        const draft = this.drafts.get(jobId);
        if (!draft) return null;

        const now = Date.now();
        draft.status = 'failed';
        draft.error = error || 'Sub-agent execution failed';
        draft.completedAt = now;
        draft.updatedAt = now;
        draft.durationMs = durationMs ?? (now - draft.createdAt);
        this.emitUpdate(draft);
        return draft;
    }

    cancelDraft(jobId: string, durationMs?: number): SubAgentDraft | null {
        const draft = this.drafts.get(jobId);
        if (!draft) return null;

        const now = Date.now();
        draft.status = 'cancelled';
        draft.completedAt = now;
        draft.updatedAt = now;
        draft.durationMs = durationMs ?? (now - draft.createdAt);
        this.emitUpdate(draft);
        return draft;
    }

    getDraft(jobId: string): SubAgentDraft | undefined {
        return this.drafts.get(jobId);
    }

    resolveDraft(jobIdOrSpecialist?: string): SubAgentDraft | undefined {
        const key = (jobIdOrSpecialist || '').trim();
        if (!key) {
            // Return most recently updated running draft, else most recent draft overall
            const all = Array.from(this.drafts.values());
            const running = all.filter((d) => d.status === 'running').sort((a, b) => b.updatedAt - a.updatedAt);
            if (running.length > 0) return running[0];
            return all.sort((a, b) => b.updatedAt - a.updatedAt)[0];
        }

        if (this.invocationToJobId.has(key)) {
            const mappedJobId = this.invocationToJobId.get(key);
            if (mappedJobId && this.drafts.has(mappedJobId)) {
                return this.drafts.get(mappedJobId);
            }
        }

        if (this.drafts.has(key)) {
            return this.drafts.get(key);
        }

        const upper = normalizeDraftSpecialist(key);
        if (KNOWN_SPECIALISTS.has(upper) || this.latestJobBySpecialist.has(upper)) {
            const latestId = this.latestJobBySpecialist.get(upper);
            if (latestId && this.drafts.has(latestId)) {
                return this.drafts.get(latestId);
            }
        }
        return undefined;
    }

    getCursor(jobId: string, consumerId: string = 'MAIN_AGENT'): number {
        return this.consumerCursors.get(`${jobId}::${consumerId}`) ?? 0;
    }

    /**
     * Returns ONLY unseen tool call deltas since the consumer's last check,
     * plus task header (full on first poll, compact preview afterwards) and
     * full final response if completed.
     */
    getDeltaStatus(
        jobIdOrSpecialist?: string,
        consumerId: string = 'MAIN_AGENT'
    ): SubAgentDeltaStatus {
        const draft = this.resolveDraft(jobIdOrSpecialist);
        if (!draft) {
            const ref = (jobIdOrSpecialist || 'unspecified').trim();
            const normalizedRef = normalizeDraftSpecialist(ref);
            return {
                found: false,
                job_id: ref,
                specialist: KNOWN_SPECIALISTS.has(normalizedRef) ? normalizedRef : 'UNKNOWN',
                status: 'not_found',
                is_first_poll: true,
                task_prompt: '',
                delta_from_step: 0,
                delta_to_step: 0,
                total_steps_so_far: 0,
                new_tool_steps: [],
                formatted_report: `[SUB-AGENT STATUS: NOT FOUND]\nNo active or recent job found for "${ref}".`,
            };
        }

        const cursorKey = `${draft.jobId}::${consumerId}`;
        const prevCursor = this.consumerCursors.get(cursorKey) ?? -1;
        const isFirstPoll = prevCursor === -1;
        const startIdx = isFirstPoll ? 0 : prevCursor;
        const total = draft.toolSteps.length;
        const newSteps = draft.toolSteps.slice(startIdx);
        this.consumerCursors.set(cursorKey, total);

        const deltaFrom = newSteps.length > 0 ? startIdx + 1 : total;
        const deltaTo = total;

        const lines: string[] = [];
        lines.push(`[SUB-AGENT STATUS: ${draft.specialist} | JOB: ${draft.jobId} | STATE: ${draft.status.toUpperCase()}]`);

        if (isFirstPoll) {
            lines.push(`[TASK GIVEN TO ${draft.specialist}]:\n${draft.prompt}`);
        } else {
            const preview = draft.prompt.length > 100 ? draft.prompt.slice(0, 97) + '...' : draft.prompt;
            lines.push(`[TASK]: ${preview}`);
        }

        if (newSteps.length > 0) {
            lines.push(`[NEW TOOL PROGRESS (Steps ${deltaFrom}–${deltaTo} of ${total})]:`);
            for (const step of newSteps) {
                lines.push(`  ${step.index}. ${step.toolName} — ${step.description}`);
            }
        } else if (draft.status === 'running') {
            lines.push(`[PROGRESS]: No new tool calls since step ${total}; sub-agent is still working.`);
        } else {
            lines.push(`[PROGRESS]: Total tool calls executed: ${total} (no unseen steps).`);
        }

        if (draft.status === 'completed') {
            lines.push(`[FINAL RESPONSE FROM ${draft.specialist}]:\n${draft.finalResponse || '(empty response)'}`);
        } else if (draft.status === 'failed') {
            lines.push(`[ERROR]: ${draft.error || 'Sub-agent failed'}`);
        } else if (draft.status === 'cancelled') {
            lines.push(`[CANCELLED]: Task was cancelled.`);
        }

        return {
            found: true,
            job_id: draft.jobId,
            specialist: draft.specialist,
            status: draft.status,
            is_first_poll: isFirstPoll,
            task_prompt: isFirstPoll
                ? draft.prompt
                : (draft.prompt.length > 100 ? draft.prompt.slice(0, 97) + '...' : draft.prompt),
            delta_from_step: deltaFrom,
            delta_to_step: deltaTo,
            total_steps_so_far: total,
            new_tool_steps: newSteps,
            final_response: draft.status === 'completed' ? draft.finalResponse : undefined,
            error: draft.status === 'failed' ? draft.error : undefined,
            duration_ms: draft.durationMs,
            formatted_report: lines.join('\n\n'),
        };
    }

    resetForTests(): void {
        this.drafts.clear();
        this.latestJobBySpecialist.clear();
        this.consumerCursors.clear();
    }

    private pruneOldDrafts(): void {
        if (this.drafts.size <= this.maxDrafts) return;
        const completed = Array.from(this.drafts.values())
            .filter((d) => d.status !== 'running')
            .sort((a, b) => a.updatedAt - b.updatedAt);

        while (this.drafts.size > this.maxDrafts && completed.length > 0) {
            const oldest = completed.shift();
            if (!oldest) break;
            this.drafts.delete(oldest.jobId);
            for (const key of Array.from(this.consumerCursors.keys())) {
                if (key.startsWith(`${oldest.jobId}::`)) {
                    this.consumerCursors.delete(key);
                }
            }
        }
    }
}

export const subAgentDraftManager = new SubAgentDraftManager();
