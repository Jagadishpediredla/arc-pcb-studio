import {
    AgentProgressEvent,
    ISpecialistAgent,
    ModelMessage,
    SpecialistTurnResult,
} from '../types';
import { subAgentDraftManager } from './SubAgentDraftManager';
import { normalizeSpecialistKey, subAgentSessionBridge } from './SubAgentSessionBridge';
import { mergePriorAndCallerHistory } from './subAgentSessionPersistence';

export interface SyncedSpecialistTurnParams {
    agent: ISpecialistAgent;
    normalizedSpecialist: string;
    normalizedIntent: string;
    message: string;
    guidedMessage: string;
    history: ModelMessage[];
    images?: string[];
    runWithStackFrame: (fn: () => Promise<SpecialistTurnResult>) => Promise<SpecialistTurnResult>;
    getDelegationMetadata: () => { depth: number; parent: string };
    onProgress?: (event: AgentProgressEvent) => void;
    signal?: AbortSignal;
}

export const DEFAULT_SUBAGENT_RETURN_MAX_CHARS = 24000;

export function capSubagentReturnResponse(
    response: string,
    specialist: string,
    sessionId?: string,
    maxChars: number = DEFAULT_SUBAGENT_RETURN_MAX_CHARS
): string {
    const text = String(response || '');
    if (text.length <= maxChars || maxChars < 200) {
        return text;
    }
    const headLen = Math.floor(maxChars * 0.42);
    const tailLen = Math.floor(maxChars * 0.48);
    const ref = sessionId || 'subagent-draft';
    const note = `\n\n...[Sub-agent ${specialist} output compacted for Lead Agent context (${text.length} chars -> ${maxChars} char budget). Full transcript persisted in session '${ref}'.]...\n\n`;
    return text.slice(0, headLen) + note + text.slice(text.length - tailLen);
}

export async function executeSyncedSpecialistTurn(
    params: SyncedSpecialistTurnParams
): Promise<string> {
    const {
        agent,
        normalizedSpecialist,
        normalizedIntent,
        message,
        guidedMessage,
        history,
        images,
        runWithStackFrame,
        getDelegationMetadata,
        onProgress,
        signal,
    } = params;

    const jobId = `sub_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const startMs = Date.now();

    subAgentDraftManager.initDraft({
        jobId,
        specialist: normalizedSpecialist,
        intent: normalizedIntent,
        prompt: message,
    });

    const canonicalKey = normalizeSpecialistKey(normalizedSpecialist);
    const forwardProgress = (event: AgentProgressEvent) => {
        if (onProgress) {
            const metaInfo = getDelegationMetadata();
            onProgress({
                ...event,
                metadata: {
                    ...event.metadata,
                    is_specialist: true,
                    delegation_depth: metaInfo.depth,
                    specialist_parent: metaInfo.parent,
                },
            });
        }
    };

    let turnResult: SpecialistTurnResult;
    let resolvedSessionId: string | undefined;

    if (signal?.aborted) {
        const err = new Error(`Specialist '${normalizedSpecialist}' aborted by user`);
        err.name = 'AbortError';
        subAgentDraftManager.cancelDraft(jobId, Date.now() - startMs);
        throw err;
    }
    try {
        if (canonicalKey) {
            turnResult = await subAgentSessionBridge.enqueueTurn(canonicalKey, async () => {
            if (signal?.aborted) {
                const err = new Error(`Specialist '${normalizedSpecialist}' aborted by user`);
                err.name = 'AbortError';
                throw err;
            }
            const { meta, priorModelHistory, streamingMsgId, attachments } =
                await subAgentSessionBridge.beginDelegationTurn({
                    specialist: canonicalKey,
                    jobId,
                    intent: normalizedIntent,
                    rawMessage: message,
                    guidedMessage,
                    images,
                });
            resolvedSessionId = meta.sessionId;

            const effectiveHistory = mergePriorAndCallerHistory(priorModelHistory, history);

            const progressHandler = (event: AgentProgressEvent) => {
                if (event.type === 'tool_call' && event.toolName) {
                    subAgentDraftManager.recordToolStep(jobId, event.toolName, event.toolArgs);
                }
                subAgentSessionBridge.recordProgressEvent(meta, streamingMsgId, event);
                forwardProgress(event);
            };

            try {
                const res = await runWithStackFrame(() =>
                    agent.runTurn(
                        guidedMessage,
                        effectiveHistory,
                        progressHandler,
                        attachments.length > 0 ? attachments : undefined,
                        signal ? { signal } : undefined
                    )
                );
                const wasAborted = Boolean(signal?.aborted);
                await subAgentSessionBridge.finishDelegationTurn(meta, streamingMsgId, {
                    finalText: res.response,
                    isError: wasAborted || res.status === 'error',
                    error: wasAborted ? 'Cancelled by user' : res.error,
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
        const attachments = subAgentSessionBridge.buildImageAttachments(images, message);
        const progressHandler = (event: AgentProgressEvent) => {
            if (event.type === 'tool_call' && event.toolName) {
                subAgentDraftManager.recordToolStep(jobId, event.toolName, event.toolArgs);
            }
            forwardProgress(event);
        };
        turnResult = await runWithStackFrame(() =>
            agent.runTurn(
                guidedMessage,
                history,
                progressHandler,
                attachments.length > 0 ? attachments : undefined,
                signal ? { signal } : undefined
            )
        );
    }
    } catch (execErr: any) {
        const errDurationMs = Date.now() - startMs;
        if (signal?.aborted || execErr?.name === 'AbortError') {
            subAgentDraftManager.cancelDraft(jobId, errDurationMs);
        } else {
            subAgentDraftManager.failDraft(jobId, execErr?.message || String(execErr), errDurationMs);
        }
        throw execErr;
    }

    const durationMs = Date.now() - startMs;
    if (signal?.aborted) {
        subAgentDraftManager.cancelDraft(jobId, durationMs);
        const abortErr = new Error(`Specialist '${normalizedSpecialist}' aborted by user`);
        abortErr.name = 'AbortError';
        throw abortErr;
    }
    if (turnResult.status === 'error') {
        const errText = turnResult.error || turnResult.response || 'execution failed';
        subAgentDraftManager.failDraft(jobId, errText, durationMs);
        throw new Error(`Specialist '${normalizedSpecialist}' encountered an error: ${errText}`);
    }

    subAgentDraftManager.completeDraft(jobId, turnResult.response, durationMs);
    return capSubagentReturnResponse(turnResult.response, normalizedSpecialist, resolvedSessionId);
}
