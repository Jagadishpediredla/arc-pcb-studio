import {
  IToolExecutor,
  ModelToolCall,
  ModelMessage,
  ToolDefinition,
  ToolExecutionOutcome,
} from '../types';
import { TurnDiffTracker } from './TurnDiffTracker';
import { MemoryManager } from './MemoryManager';
import { ProgrammaticSandbox, RUN_SCRIPT_TOOL } from '../orchestration/ProgrammaticSandbox';
import { harnessSelfImprover } from './HarnessSelfImprover';
import { resolveToolName, normalizeAndCoerceToolArgs } from './ToolHarnessGuard';
import { validateToolArgs } from './ToolSchemaValidator';
import { safeGetStorageItem } from './safeStorage';
import { isToolCallParallelSafe, MAX_TOOL_OUTPUT_CHARS } from './AgentRuntimeConstants';
import { repairAndParseJson } from './AgentJsonHealer';
import { truncateToolOutputIfNeeded, normalizeToolExecutionOutcome } from './AgentToolOutcomeNormalizer';
import { syncPlanToTaskArtifact } from '../../taskPlanSync';
import { localADK } from '../../local_adk';
import { getReadState } from '../../tools/executor/fileToolHelpers';
import { resolveWorkspacePath } from '../../tools/executor/toolExecutorContext';

export interface ToolExecutionContext {
  toolExecutor: IToolExecutor;
  turnDiffTracker: TurnDiffTracker;
  memoryManager: MemoryManager;
  toolSchemaMap: Map<string, ToolDefinition>;
  availableToolNames: string[];
  sessionNamespace: string;
  maxOutputChars?: number;
  afterToolCallback?: (ctx: any) => Promise<ToolExecutionOutcome | void>;
  signal?: AbortSignal;
  emitProgress: (event: any) => void;
  attempt: number;
}

export async function executeSingleToolCall(
  call: ModelToolCall,
  originalIndex: number,
  ctx: ToolExecutionContext
): Promise<{ toolMsg: ModelMessage; outcome: ToolExecutionOutcome }> {
  const repairResult = repairAndParseJson(call.function.arguments);
  const schema = ctx.toolSchemaMap.get(call.function.name);
  let parsedArgs = normalizeAndCoerceToolArgs(call.function.name, repairResult.data, schema);

  ctx.emitProgress({
    type: 'tool_call',
    toolName: call.function.name,
    toolArgs: parsedArgs,
    metadata: { callId: call.id },
    message: `Executing ${call.function.name}`
  });

  let rawResult: any;
  const tToolStart = performance.now();

  // Pre-flight Guardrail Check
  const guardrailCheck = harnessSelfImprover.validateToolCall(call);
  if (!guardrailCheck.passed) {
    rawResult = {
      success: false,
      error: guardrailCheck.errorMessage || 'Blocked by safety guardrail',
      error_code: 'guardrail_violation'
    };
  } else {
    if (guardrailCheck.modifiedArgs) {
      parsedArgs = normalizeAndCoerceToolArgs(call.function.name, guardrailCheck.modifiedArgs, schema);
    }

    if (call.function.name === 'update_plan') {
      const planItems = Array.isArray(parsedArgs?.plan) ? parsedArgs.plan : [];
      // Synchronize plan checkpoints directly into task.md in the background without blocking execution
      void syncPlanToTaskArtifact(parsedArgs).catch(err => {
        console.warn('[AgentToolInvocationEngine] Background syncPlanToTaskArtifact error:', err);
      });

      ctx.emitProgress({
        type: 'plan_update',
        toolName: 'update_plan',
        toolArgs: parsedArgs,
        message: parsedArgs?.explanation || 'Updated execution plan checklist',
        metadata: {
          explanation: parsedArgs?.explanation,
          plan: planItems
        }
      });
      rawResult = {
        success: true,
        status: 'success',
        message: 'Plan updated and synced to Tasks tab',
        explanation: parsedArgs?.explanation || '',
        plan: planItems
      };
    } else if (call.function.name === 'run_script') {
      if (ctx.toolExecutor.hasTool('run_script')) {
        try {
          rawResult = await ctx.toolExecutor.executeTool(call.function.name, parsedArgs, ctx.signal ? { signal: ctx.signal } : undefined);
        } catch (err: any) {
          rawResult = { success: false, error: err?.message || String(err) };
        }
      } else {
        try {
          const sandbox = new ProgrammaticSandbox({ executor: ctx.toolExecutor });
          const scriptOutput = await sandbox.executeToolCall({
            script: parsedArgs?.script || '',
            language: parsedArgs?.language,
            timeout_seconds: parsedArgs?.timeout_seconds,
            signal: ctx.signal
          });
          try {
            rawResult = JSON.parse(scriptOutput);
          } catch {
            rawResult = { success: true, result: scriptOutput };
          }
        } catch (err: any) {
          rawResult = {
            success: false,
            error: err?.message || String(err)
          };
        }
      }
    } else if (!repairResult.success) {
      rawResult = {
        success: false,
        error: `Invalid JSON in tool arguments: ${repairResult.error}. Raw arguments were: ${String(call.function.arguments).slice(0, 300)}. Please provide strictly valid JSON matching the tool schema.`,
        error_code: 'invalid_arguments'
      };
    } else if (!ctx.toolExecutor.hasTool(call.function.name)) {
      const nameRes = resolveToolName(call.function.name, ctx.availableToolNames);
      const hint = nameRes.suggestions && nameRes.suggestions.length > 0
        ? ` Did you mean: ${nameRes.suggestions.map(s => `'${s}'`).join(', ')}?`
        : '';
      rawResult = {
        success: false,
        error: `Tool '${call.function.name}' is not registered on this platform.${hint}`,
        error_code: 'tool_not_implemented_client'
      };
    } else {
      const schemaValidation = validateToolArgs(call.function.name, parsedArgs, schema?.parameters);
      if (!schemaValidation.valid) {
        rawResult = {
          success: false,
          error: schemaValidation.error || `Invalid arguments for tool '${call.function.name}'`,
          error_code: 'invalid_arguments',
          retryable: false
        };
      } else {
        parsedArgs = schemaValidation.data;
        const isMutatingFileOp = ['write_file', 'edit_file', 'patch_file', 'apply_patch', 'delete_file'].includes(call.function.name);
      const rawTargetFilePath = isMutatingFileOp
        ? String(parsedArgs?.path || parsedArgs?.file_path || '').trim()
        : '';
      const targetFilePath = rawTargetFilePath
        ? ((await resolveWorkspacePath(rawTargetFilePath, { checkVaultFallback: false }).catch(() => rawTargetFilePath)) || rawTargetFilePath)
        : '';

      if (isMutatingFileOp && targetFilePath) {
        let preContent: string | null = null;
        try {
          const state = getReadState(targetFilePath) || getReadState(rawTargetFilePath);
          if (state?.content !== undefined) {
            preContent = state.content;
          } else {
            const meta = await localADK.readFileSmart(targetFilePath).catch(() => null);
            preContent = meta?.content || null;
          }
        } catch {}
        ctx.turnDiffTracker.recordPreOperation(targetFilePath, preContent);
      }

      const invokeWithTimeout = async () => {
        if (ctx.signal?.aborted) {
          const abortErr = new Error(`Tool '${call.function.name}' aborted by user`);
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const isLongOrchestrationTool = [
          'call_specialist_agent',
          'manage_subagents',
          'spawn_subagent_job',
          'deep_web_search',
          'run_script',
        ].includes(call.function.name);
        const timeoutMs = Number(parsedArgs?.timeout_ms) > 0
          ? Math.min(600000, Number(parsedArgs.timeout_ms) + 15000)
          : (isLongOrchestrationTool ? 600000 : 120000);
        let timer: any;
        let onAbort: (() => void) | null = null;
        try {
          const abortPromise = new Promise<never>((_, reject) => {
            if (!ctx.signal) return;
            onAbort = () => {
              const abortErr = new Error(`Tool '${call.function.name}' aborted by user`);
              abortErr.name = 'AbortError';
              reject(abortErr);
            };
            ctx.signal.addEventListener('abort', onAbort, { once: true });
          });
          return await Promise.race([
            ctx.toolExecutor.executeTool(call.function.name, parsedArgs, ctx.signal ? { signal: ctx.signal } : undefined),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error(`Tool '${call.function.name}' timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
            }),
            ...(ctx.signal ? [abortPromise] : [])
          ]);
        } finally {
          if (timer) clearTimeout(timer);
          if (ctx.signal && onAbort) {
            ctx.signal.removeEventListener('abort', onAbort);
          }
        }
      };

      let permissionGranted = true;
      try {
        const approvalMode = safeGetStorageItem('arc_tool_approval_mode') || 'auto';
        if (approvalMode === 'selected') {
          const storedAllowed = safeGetStorageItem('arc_allowed_tools');
          const allowedSet = storedAllowed ? new Set<string>(JSON.parse(storedAllowed)) : null;
          if (allowedSet && !allowedSet.has(call.function.name) && typeof window !== 'undefined') {
            if (ctx.signal?.aborted) {
              permissionGranted = false;
            } else {
              ctx.emitProgress({
                type: 'progress',
                toolName: call.function.name,
                toolArgs: parsedArgs,
                metadata: { callId: call.id, phase: 'approval' },
                message: `Waiting for user approval to execute '${call.function.name}'...`
              });
              permissionGranted = await new Promise<boolean>((resolve) => {
                const reqId = `tool_req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                let settled = false;
                let timeoutId: ReturnType<typeof setTimeout> | null = null;
                const cleanup = () => {
                  window.removeEventListener('app-tool-approval-response', handler);
                  if (ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
                  if (timeoutId !== null) clearTimeout(timeoutId);
                };
                const finish = (granted: boolean) => {
                  if (settled) return;
                  settled = true;
                  cleanup();
                  resolve(granted);
                };
                const handler = (e: any) => {
                  if (e.detail?.id === reqId) {
                    finish(Boolean(e.detail?.approved));
                  }
                };
                const onAbort = () => finish(false);
                window.addEventListener('app-tool-approval-response', handler);
                if (ctx.signal) {
                  ctx.signal.addEventListener('abort', onAbort, { once: true });
                }
                timeoutId = setTimeout(() => finish(false), 300000);
                window.dispatchEvent(new CustomEvent('app-tool-approval-request', {
                  detail: { id: reqId, toolName: call.function.name, args: parsedArgs }
                }));
              });
            }
          }
        }
      } catch {}

      if (!permissionGranted) {
        rawResult = {
          success: false,
          error: `Tool execution '${call.function.name}' was declined by user.`,
          error_code: 'permission_denied'
        };
      } else {
        try {
          rawResult = await invokeWithTimeout();
        } catch (err: any) {
          rawResult = {
            success: false,
            error: err?.message || String(err)
          };
        }
      }

      // 1x in-harness retry for transient errors
      const firstCheck = normalizeToolExecutionOutcome(call.function.name, rawResult);
      if (!firstCheck.success && firstCheck.retryable && !ctx.signal?.aborted && permissionGranted) {
        await new Promise(r => setTimeout(r, 350));
        try {
          rawResult = await invokeWithTimeout();
        } catch (retryErr: any) {
          rawResult = {
            success: false,
            error: retryErr?.message || String(retryErr)
          };
        }
      }

      if (isMutatingFileOp && targetFilePath) {
        let postContent: string | null = null;
        if (call.function.name === 'delete_file') {
          postContent = null;
        } else if (call.function.name === 'write_file' && typeof parsedArgs?.content === 'string') {
          postContent = parsedArgs.content;
        } else {
          try {
            const state = getReadState(targetFilePath);
            if (state?.content !== undefined) {
              postContent = state.content;
            } else {
              const meta = await localADK.readFileSmart(targetFilePath).catch(() => null);
              postContent = meta?.content || null;
            }
          } catch {
            postContent = null;
          }
        }
        ctx.turnDiffTracker.recordPostOperation(targetFilePath, postContent);
      }
      }
    }
  }

  const toolDurationMs = typeof tToolStart === 'number' ? Math.round(performance.now() - tToolStart) : 0;
  let outcome = normalizeToolExecutionOutcome(call.function.name, rawResult);
  harnessSelfImprover.recordToolOutcome(call, outcome, ctx.sessionNamespace);

  if (ctx.afterToolCallback) {
    const modified = await ctx.afterToolCallback({
      toolName: call.function.name,
      args: parsedArgs,
      rawResult,
      outcome,
      turnIndex: ctx.attempt,
      callIndex: originalIndex
    });
    if (modified) outcome = modified;
  }

  ctx.emitProgress({
    type: 'tool_result',
    toolName: call.function.name,
    toolResult: outcome.success
      ? (outcome.data && Object.keys(outcome.data).length ? outcome.data : outcome.message)
      : { ...outcome.data, success: false, error: outcome.message, error_code: outcome.errorCode },
    metadata: { callId: call.id, success: outcome.success, durationMs: toolDurationMs },
    message: outcome.success ? `Tool ${call.function.name} succeeded` : `Tool ${call.function.name} failed: ${outcome.message}`
  });

  const resultPayload = outcome.data && Object.keys(outcome.data).length > 0
    ? outcome.data
    : { message: outcome.message, success: outcome.success };

  const persistedPayload = await ctx.memoryManager.maybePersistLargeResult(call.function.name, resultPayload);

  let toolContent = typeof rawResult === 'string' && !rawResult.startsWith('{') && (!persistedPayload?.persisted)
    ? rawResult
    : JSON.stringify(persistedPayload);
  const isDeepResearchTool = call.function.name === 'deep_web_search' || call.function.name === 'web_research';
  const effectiveMaxChars = isDeepResearchTool
    ? Math.max(ctx.maxOutputChars || MAX_TOOL_OUTPUT_CHARS, 64000)
    : (ctx.maxOutputChars || MAX_TOOL_OUTPUT_CHARS);
  const effectiveMaxLines = isDeepResearchTool ? 3000 : undefined;
  const truncatedContent = truncateToolOutputIfNeeded(toolContent, effectiveMaxChars, effectiveMaxLines);
  if (truncatedContent.truncated) {
    toolContent = truncatedContent.text;
  }

  const toolMsg: ModelMessage = {
    role: 'tool',
    tool_call_id: call.id,
    name: call.function.name,
    content: toolContent
  };

  return { toolMsg, outcome };
}

export async function executeToolCallsBatch(
  toolCalls: ModelToolCall[],
  ctx: ToolExecutionContext
): Promise<{
  toolResultsByIndex: Map<number, ModelMessage>;
  toolOutcomesByIndex: Map<number, ToolExecutionOutcome>;
  totalToolCallsAdded: number;
  lastToolFailed: boolean;
  lastOutcome: ToolExecutionOutcome | null;
}> {
  const toolResultsByIndex = new Map<number, ModelMessage>();
  const toolOutcomesByIndex = new Map<number, ToolExecutionOutcome>();
  let lastToolFailed = false;
  let lastOutcome: ToolExecutionOutcome | null = null;
  let totalToolCallsAdded = 0;

  const parallelCalls: Array<{ call: ModelToolCall; originalIndex: number }> = [];
  const mutatingCalls: Array<{ call: ModelToolCall; originalIndex: number }> = [];

  for (let idx = 0; idx < toolCalls.length; idx++) {
    const call = toolCalls[idx];
    if (isToolCallParallelSafe(call)) {
      parallelCalls.push({ call, originalIndex: idx });
    } else {
      mutatingCalls.push({ call, originalIndex: idx });
    }
  }

  // Parallel safe calls
  if (parallelCalls.length > 0) {
    await Promise.all(
      parallelCalls.map(async ({ call, originalIndex }) => {
        totalToolCallsAdded++;
        const res = await executeSingleToolCall(call, originalIndex, ctx);
        toolResultsByIndex.set(originalIndex, res.toolMsg);
        toolOutcomesByIndex.set(originalIndex, res.outcome);
        if (!res.outcome.success) {
          lastToolFailed = true;
          lastOutcome = res.outcome;
        }
      })
    );
  }

  // Mutating sequential calls
  for (const { call, originalIndex } of mutatingCalls) {
    if (ctx.signal?.aborted) {
      const abortOutcome: ToolExecutionOutcome = {
        success: false,
        message: 'Execution aborted by user',
        errorCode: 'aborted',
        retryable: false
      };
      toolResultsByIndex.set(originalIndex, {
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: JSON.stringify({ success: false, error: 'Execution aborted by user', error_code: 'aborted' })
      });
      toolOutcomesByIndex.set(originalIndex, abortOutcome);
      lastToolFailed = true;
      lastOutcome = abortOutcome;
      continue;
    }
    totalToolCallsAdded++;
    const res = await executeSingleToolCall(call, originalIndex, ctx);
    toolResultsByIndex.set(originalIndex, res.toolMsg);
    toolOutcomesByIndex.set(originalIndex, res.outcome);
    if (!res.outcome.success) {
      lastToolFailed = true;
      lastOutcome = res.outcome;
    }
  }

  return {
    toolResultsByIndex,
    toolOutcomesByIndex,
    totalToolCallsAdded,
    lastToolFailed,
    lastOutcome
  };
}
