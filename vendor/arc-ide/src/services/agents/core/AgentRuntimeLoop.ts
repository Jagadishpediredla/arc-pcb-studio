/**
 * AgentRuntimeLoop — Industrial 0ms Local Tool Execution Loop
 * 
 * Strict portability: Pure TypeScript with standard Web APIs.
 * Zero Node/Electron native dependencies — directly runnable in arc-ide and arc-mobile.
 * 
 * Modularized into:
 *  - AgentRuntimeConstants.ts: Limits, signatures, parallel-safety checks, system prompts
 *  - AgentJsonHealer.ts: Robust JSON healing & repair pipeline
 *  - AgentToolOutcomeNormalizer.ts: Output truncation & error inference normalizer
 *  - AgentToolInvocationEngine.ts: Tool execution with lifecycle hooks, diff tracking, timeout & retries
 */

import {
  IToolExecutor,
  IBYOKProviderClient,
  ModelMessage,
  ModelToolCall,
  ToolDefinition,
  ToolExecutionOutcome,
  ToolErrorCode,
  AgentRuntimeLoopOptions,
  SpecialistTurnResult,
  AgentProgressEvent,
  TokenUsage,
  MessageContentPart
} from '../types';
import {
  MemoryManager,
  DEFAULT_TOKEN_COMPACT_THRESHOLD,
  DEFAULT_SOFT_TOKEN_COMPACT_THRESHOLD,
  COMPACT_RECENT_TOKEN_BUDGET,
  isContextLengthExceededError
} from './MemoryManager';
import { TurnDiffTracker } from './TurnDiffTracker';
import { formatMidTurnUserMessage, hasMidTurnProtocolInHistory } from './midTurnContextFormatter';
import { ToolSuggest } from './ToolSuggest';
import { UPDATE_PLAN_TOOL } from '../orchestration/SubAgentDispatcher';
import { RUN_SCRIPT_TOOL } from '../orchestration/ProgrammaticSandbox';
import { withRequiredToolTitleParameters } from '../../tools/toolTitleSchema';
import { harnessSelfImprover } from './HarnessSelfImprover';
import { adaptiveSteeringManager } from './AdaptiveSteeringManager';
import { resolveImageAsBase64, extractImagePathsFromText } from '../../../utils/imageResolver';
import { yieldToMainThread } from '../../../utils/scheduler';
import {
  resolveToolName,
  normalizeAndCoerceToolArgs,
  extractEmbeddedToolCalls,
  LoopCycleDetector
} from './ToolHarnessGuard';
import {
  ORC_MAX_LOOPS,
  ORC_MAX_TOOL_CALLS,
  ORC_REPEAT_WARN_AT,
  ORC_MAX_REPEATED_CALLS,
  MAX_OUTPUT_TOKENS_RECOVERY_COUNT,
  MAX_TOOL_OUTPUT_CHARS,
  MAX_TOOL_OUTPUT_LINES,
  PARALLEL_SAFE_TOOL_NAMES,
  DEFAULT_ARC_AGENT_SYSTEM_PROMPT,
  isToolCallParallelSafe,
  generateUUID,
  canonicalizeJSONValue,
  toolCallSignature
} from './AgentRuntimeConstants';
import { JsonRepairResult, repairAndParseJson } from './AgentJsonHealer';
import {
  truncateToolOutputIfNeeded,
  inferToolErrorCode,
  isRetryableToolError,
  inferNextActionHint,
  normalizeToolExecutionOutcome
} from './AgentToolOutcomeNormalizer';
import { executeToolCallsBatch } from './AgentToolInvocationEngine';

// ── RE-EXPORTS FOR COMPLETE BACKWARD COMPATIBILITY ──────────────────────────
export {
  ORC_MAX_LOOPS,
  ORC_MAX_TOOL_CALLS,
  ORC_REPEAT_WARN_AT,
  ORC_MAX_REPEATED_CALLS,
  MAX_OUTPUT_TOKENS_RECOVERY_COUNT,
  MAX_TOOL_OUTPUT_CHARS,
  MAX_TOOL_OUTPUT_LINES,
  PARALLEL_SAFE_TOOL_NAMES,
  DEFAULT_ARC_AGENT_SYSTEM_PROMPT,
  isToolCallParallelSafe,
  generateUUID,
  canonicalizeJSONValue,
  toolCallSignature
};

export type { JsonRepairResult };
export { repairAndParseJson };

export {
  truncateToolOutputIfNeeded,
  inferToolErrorCode,
  isRetryableToolError,
  inferNextActionHint,
  normalizeToolExecutionOutcome
};

// ============================================================================
// AgentRuntimeLoop Engine
// ============================================================================

export class AgentRuntimeLoop {
  private client: IBYOKProviderClient;
  private toolExecutor: IToolExecutor;
  public readonly memoryManager: MemoryManager;
  public readonly turnDiffTracker: TurnDiffTracker = new TurnDiffTracker();
  private options: Required<Omit<AgentRuntimeLoopOptions, 'beforeModelCallback' | 'afterToolCallback' | 'postCompletionHook' | 'onProgress' | 'onToken' | 'onThought' | 'signal' | 'stopHooks' | 'reasoningEffort'>> &
    Pick<AgentRuntimeLoopOptions, 'beforeModelCallback' | 'afterToolCallback' | 'postCompletionHook' | 'onProgress' | 'onToken' | 'onThought' | 'signal' | 'stopHooks' | 'reasoningEffort'>;

  constructor(
    client: IBYOKProviderClient,
    toolExecutor: IToolExecutor,
    options: AgentRuntimeLoopOptions = {}
  ) {
    this.client = client;
    this.toolExecutor = toolExecutor;
    this.options = {
      agentName: options.agentName || 'arc-agent',
      sessionNamespace: options.sessionNamespace || 'arc-default',
      projectRoot: options.projectRoot,
      projectId: options.projectId,
      systemPrompt: options.systemPrompt || DEFAULT_ARC_AGENT_SYSTEM_PROMPT,
      model: options.model || 'default',
      maxLoops: options.maxLoops ?? ORC_MAX_LOOPS,
      maxToolCalls: options.maxToolCalls ?? ORC_MAX_TOOL_CALLS,
      repeatWarnAt: options.repeatWarnAt ?? ORC_REPEAT_WARN_AT,
      maxRepeatedCalls: options.maxRepeatedCalls ?? ORC_MAX_REPEATED_CALLS,
      maxOutputTokensRecoveryCount: options.maxOutputTokensRecoveryCount ?? MAX_OUTPUT_TOKENS_RECOVERY_COUNT,
      tokenPruneThreshold: options.tokenPruneThreshold ?? 32000,
      tokenCompactThreshold: options.tokenCompactThreshold ?? DEFAULT_TOKEN_COMPACT_THRESHOLD,
      softTokenCompactThreshold: options.softTokenCompactThreshold ?? DEFAULT_SOFT_TOKEN_COMPACT_THRESHOLD,
      compactRecentTokenBudget: options.compactRecentTokenBudget ?? COMPACT_RECENT_TOKEN_BUDGET,
      autoCompactionEnabled: options.autoCompactionEnabled ?? true,
      maxOutputChars: options.maxOutputChars ?? MAX_TOOL_OUTPUT_CHARS,
      reasoningEffort: options.reasoningEffort,
      beforeModelCallback: options.beforeModelCallback,
      afterToolCallback: options.afterToolCallback,
      postCompletionHook: options.postCompletionHook,
      stopHooks: options.stopHooks || [],
      onProgress: options.onProgress,
      onToken: options.onToken,
      onThought: options.onThought,
      signal: options.signal
    };
    this.memoryManager = new MemoryManager({
      tokenPruneThreshold: this.options.tokenPruneThreshold,
      tokenCompactThreshold: this.options.tokenCompactThreshold,
      softTokenCompactThreshold: this.options.softTokenCompactThreshold,
      recentTokenBudget: this.options.compactRecentTokenBudget,
      sessionNamespace: this.options.sessionNamespace,
      model: this.options.model,
      projectRoot: this.options.projectRoot,
      projectId: this.options.projectId
    });
  }

  /**
   * Executes an autonomous multi-turn tool calling turn.
   * Operates completely in-process (0ms local tool execution latency).
   */
  async executeTurn(
    userMessage: string,
    history: ModelMessage[] = [],
    tools: ToolDefinition[] = [],
    attachments: any[] = []
  ): Promise<SpecialistTurnResult> {
    const {
      agentName,
      systemPrompt,
      model,
      maxLoops,
      maxToolCalls,
      repeatWarnAt,
      maxRepeatedCalls,
      maxOutputTokensRecoveryCount,
      beforeModelCallback,
      afterToolCallback,
      postCompletionHook,
      onProgress,
      onToken,
      onThought,
      signal
    } = this.options;

    const emitProgress = (event: Omit<AgentProgressEvent, 'agentName' | 'timestamp'>) => {
      if (onProgress) {
        onProgress({
          ...event,
          agentName,
          timestamp: Date.now()
        });
      }
    };

    emitProgress({ type: 'agent_start', message: `Agent '${agentName}' starting execution turn` });
    this.turnDiffTracker.startTurn();

    // Ensure update_plan and run_script are available for multi-step tasks and automations
    const workingTools = [...tools];
    if (!workingTools.some(t => t.name === 'update_plan')) {
      workingTools.push(UPDATE_PLAN_TOOL);
    }
    if ((agentName || '').trim().toLowerCase() !== 'pico' && !workingTools.some(t => t.name === 'run_script')) {
      workingTools.push(RUN_SCRIPT_TOOL);
    }

    // JIT Tool Suggestion & Intent Auto-Detection (Main Orchestrator only so sub-agents stay strictly scoped)
    const normalizedAgentName = (agentName || '').trim().toLowerCase();
    const isMainOrchestrator = !normalizedAgentName || ['arc-agent', 'arc_agent', 'main'].includes(normalizedAgentName);
    const { enrichedTools, injectedToolNames } = isMainOrchestrator
      ? ToolSuggest.enrichToolsWithSuggestions(workingTools, userMessage)
      : { enrichedTools: workingTools, injectedToolNames: [] };
    const resolvedTools = withRequiredToolTitleParameters(enrichedTools).sort((a, b) => a.name.localeCompare(b.name));
    if (injectedToolNames.length > 0) {
      emitProgress({
        type: 'progress',
        message: `JIT Tool Discovery: Auto-detected intent [${injectedToolNames.join(', ')}]`
      });
    }

    // Working conversation history: System Prompt + provided history + user turn
    const messages: ModelMessage[] = [];
    if (systemPrompt && !history.some(m => m.role === 'system')) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    messages.push(...history);
    const imageAttachments = Array.isArray(attachments)
      ? [...attachments.filter((a: any) => a && (a.type === 'image' || a.mimeType?.startsWith('image/') || (typeof a.content === 'string' && a.content.startsWith('data:image/'))))]
      : [];

    // Auto-detect image paths directly mentioned in the user prompt (e.g. "C:\Users\...\photo.png")
    const extractedPaths = extractImagePathsFromText(userMessage);
    for (const p of extractedPaths) {
      if (!imageAttachments.some(a => a.path === p || a.content === p)) {
        imageAttachments.push({ type: 'image', path: p, content: p, name: p.split(/[/\\]/).pop() || 'Image' });
      }
    }

    if (userMessage.trim() || imageAttachments.length > 0) {
      const initialSteering = adaptiveSteeringManager.getInitialTurnGuidance(
        userMessage,
        injectedToolNames,
        this.options.sessionNamespace
      );
      const userContent = initialSteering
        ? `${userMessage}\n\n${initialSteering}`
        : userMessage;

      if (imageAttachments.length > 0) {
        const parts: MessageContentPart[] = [];
        if (userContent.trim()) {
          parts.push({ type: 'text', text: userContent });
        }
        for (const img of imageAttachments) {
          const url = await resolveImageAsBase64(img);
          if (url) {
            parts.push({
              type: 'image_url',
              image_url: {
                url,
                detail: 'auto'
              }
            });
          }
        }
        messages.push({ role: 'user', content: parts.length > 0 ? parts : userContent });
      } else {
        messages.push({ role: 'user', content: userContent });
      }
    }

    let didCompactInTurn = false;
    let lastCompactionMeta: SpecialistTurnResult['compactionMeta'] | undefined;
    const compactOpts = {
      model,
      projectRoot: this.options.projectRoot,
      projectId: this.options.projectId,
    };

    // Cache-safe deterministic tool result pruning & Auto-Compaction Gate at start of turn
    if (this.options.autoCompactionEnabled) {
      const pruned = this.memoryManager.pruneToolResults(messages, true);
      if (pruned.prunedCount > 0) {
        messages.length = 0;
        messages.push(...pruned.messages);
      }
      if (this.memoryManager.shouldCompact(messages)) {
        emitProgress({ type: 'progress', message: 'Context window nearing limit. Archiving older span & compacting...' });
        const compRes = await this.memoryManager.compactHistory(messages, this.client, signal, compactOpts);
        if (compRes.didCompress && compRes.compressedHistory.length > 0) {
          messages.length = 0;
          messages.push(...compRes.compressedHistory);
          didCompactInTurn = true;
          lastCompactionMeta = {
            archivePath: compRes.archivePath,
            archivedMessageCount: compRes.archivedMessageCount,
            originalTokens: compRes.originalTokens,
            compressedTokens: compRes.compressedTokens,
            checkpointText: compRes.checkpointText,
          };
          emitProgress({
            type: 'progress',
            message: `Auto-compaction completed: reduced from ${compRes.originalTokens} to ${compRes.compressedTokens} tokens`
          });
        }
      }
    }

    const loopCycleDetector = new LoopCycleDetector();
    const toolSchemaMap = new Map<string, ToolDefinition>();
    for (const t of resolvedTools) {
      toolSchemaMap.set(t.name, t);
    }
    let attempt = 0;
    let totalToolCalls = 0;
    let consecutiveToolOnlyTurns = 0;
    let outputTokensRecoveryAttempts = 0;
    let overflowCompactionRetries = 0;
    let finalResponseText = '';
    const lastAttemptFailedTools = new Set<string>();
    let totalUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
    let lastLoopUsage: TokenUsage | null = null;
    const getReportedUsage = (): TokenUsage => ({
      promptTokens: lastLoopUsage?.promptTokens || totalUsage.promptTokens,
      completionTokens: totalUsage.completionTokens,
      totalTokens: (lastLoopUsage?.promptTokens || totalUsage.promptTokens) + totalUsage.completionTokens,
      cachedTokens: (lastLoopUsage?.cachedTokens && lastLoopUsage.cachedTokens > 0) ? lastLoopUsage.cachedTokens : (totalUsage.cachedTokens || 0),
      ...(lastLoopUsage?.promptTokens ? { lastResponsePromptTokens: lastLoopUsage.promptTokens } : {}),
      ...(totalUsage.promptTokens ? { accumulatedPromptTokens: totalUsage.promptTokens } : {})
    } as TokenUsage);
    const newDeltas: ModelMessage[] = [];
    let midTurnCommentsInTurn = 0;
    const appendMidFlightSteering = (guidanceList: string[], targetCurrentMessages?: ModelMessage[]): void => {
      for (const guidanceText of guidanceList) {
        midTurnCommentsInTurn += 1;
        const includeFullProtocol = !hasMidTurnProtocolInHistory(messages);
        const formattedContent = formatMidTurnUserMessage(guidanceText, {
          includeFullProtocol,
          commentIndex: midTurnCommentsInTurn,
        });
        if (!formattedContent) continue;
        const steeringMsg: ModelMessage = {
          role: 'user',
          content: formattedContent
        };
        messages.push(steeringMsg);
        if (targetCurrentMessages) {
          targetCurrentMessages.push(steeringMsg);
        }
        newDeltas.push(steeringMsg);
      }
    };

    // Main Orchestrator Loop
    while (attempt < maxLoops) {
      if (signal?.aborted) {
        const abortResult: SpecialistTurnResult = {
          response: finalResponseText,
          toolCallsExecuted: totalToolCalls,
          status: 'error',
          error: 'Execution cancelled by user or signal',
          turnHistory: messages,
          usage: getReportedUsage(),
          newDeltas
        };
        if (postCompletionHook) await postCompletionHook(abortResult);
        return abortResult;
      }

      attempt++;
      emitProgress({
        type: 'progress',
        attempt,
        message: `Loop attempt ${attempt}/${maxLoops}`
      });

      // 1. Lifecycle Hook: beforeModelCallback
      let currentMessages = [...messages];
      let currentTools = [...resolvedTools];
      let activeSchemaMap = toolSchemaMap;
      if (beforeModelCallback) {
        const hookResult = await beforeModelCallback({
          messages: currentMessages,
          tools: currentTools,
          turnIndex: attempt,
          attempt,
          sessionNamespace: this.options.sessionNamespace,
          isNewUserTurn: attempt === 1
        });
        if (hookResult) {
          if (hookResult.messages) currentMessages = hookResult.messages;
          if (hookResult.tools) {
            currentTools = withRequiredToolTitleParameters(hookResult.tools);
            activeSchemaMap = new Map<string, ToolDefinition>();
            for (const t of currentTools) {
              activeSchemaMap.set(t.name, t);
            }
          }
        }
      }

      // Harness² Adaptive Guidance — only inject when a tool actually failed on the previous step
      if (attempt > 1 && lastAttemptFailedTools.size > 0 && !adaptiveSteeringManager.hasInjected(this.options.sessionNamespace, 'HARNESS_SCENARIO_GUIDANCE')) {
        const harnessGuidance = harnessSelfImprover.getGuidanceForTools(currentTools, lastAttemptFailedTools);
        if (harnessGuidance) {
          adaptiveSteeringManager.markInjected(this.options.sessionNamespace, 'HARNESS_SCENARIO_GUIDANCE');
          const lastIdx = currentMessages.length - 1;
          if (lastIdx >= 0 && typeof currentMessages[lastIdx].content === 'string') {
            currentMessages[lastIdx] = {
              ...currentMessages[lastIdx],
              content: `${currentMessages[lastIdx].content}\n\n${harnessGuidance}`
            };
          }
        }
      }
      lastAttemptFailedTools.clear();

      // Drain any mid-flight user steering messages queued while tools were running
      const midFlightGuidance = adaptiveSteeringManager.consumeInjectedGuidance(this.options.sessionNamespace);
      if (midFlightGuidance.length > 0) {
        appendMidFlightSteering(midFlightGuidance, currentMessages);
      }

      emitProgress({
        type: 'progress',
        attempt,
        metadata: { phase: 'thinking' },
        message: `Thinking (step ${attempt})...`
      });

      // 2. Invoke BYOK Model Provider Client
      let response;
      const tReqStart = performance.now();
      console.log(`[Latency] [Loop ${attempt}] 🌐 Requesting inference from [${this.client.providerName}] (model: ${model})`);
      try {
        let stepRetry = 0;
        while (true) {
          let stepEmittedToken = false;
          try {
            let tokenHoldBuf = '';
            let suppressingEmbeddedToolXml = false;
            const embeddedToolStartRe = /<\s*(?:[｜|]\s*DSML\s*[｜|]|tool_call\b|function_calls\b)/i;
            const emitVisibleTok = (chunk: string) => {
              if (!chunk) return;
              stepEmittedToken = true;
              if (onToken) onToken(chunk);
              emitProgress({ type: 'token', message: chunk });
            };
            response = await this.client.chatCompletion({
              model,
              messages: currentMessages,
              tools: currentTools.length > 0 ? currentTools : undefined,
              signal,
              reasoningEffort: this.options.reasoningEffort,
              sessionNamespace: this.options.sessionNamespace,
              onToken: (tok: string) => {
                if (suppressingEmbeddedToolXml) return;
                tokenHoldBuf += tok;
                const startMatch = embeddedToolStartRe.exec(tokenHoldBuf);
                if (startMatch) {
                  const safePrefix = tokenHoldBuf.slice(0, startMatch.index);
                  tokenHoldBuf = '';
                  suppressingEmbeddedToolXml = true;
                  emitVisibleTok(safePrefix);
                  return;
                }
                const lastLt = tokenHoldBuf.lastIndexOf('<');
                if (lastLt !== -1 && tokenHoldBuf.length - lastLt <= 20) {
                  const tail = tokenHoldBuf.slice(lastLt);
                  if (/^<\s*(?:[｜|](?:\s*D(?:S(?:M(?:L(?:\s*[｜|]?)?)?)?)?)?|t(?:o(?:o(?:l(?:_(?:c(?:a(?:l(?:l)?)?)?)?)?)?)?)?|f(?:u(?:n(?:c(?:t(?:i(?:o(?:n(?:_(?:c(?:a(?:l(?:l(?:s)?)?)?)?)?)?)?)?)?)?)?)?)?)?$/i.test(tail)) {
                    const safePrefix = tokenHoldBuf.slice(0, lastLt);
                    tokenHoldBuf = tail;
                    emitVisibleTok(safePrefix);
                    return;
                  }
                }
                const toFlush = tokenHoldBuf;
                tokenHoldBuf = '';
                emitVisibleTok(toFlush);
              },
              onThought: (thought: string) => {
                if (onThought) onThought(thought);
              }
            });
            if (!suppressingEmbeddedToolXml && tokenHoldBuf) {
              emitVisibleTok(tokenHoldBuf);
              tokenHoldBuf = '';
            }
            break;
          } catch (innerErr: any) {
            const innerMsg = String(innerErr?.message || innerErr || '');
            const isTransientStreamTimeout = /i\/o timeout|dial tcp|connection reset|econnreset|etimedout|stream stalled|unexpected eof|socket hang up/i.test(innerMsg);
            if (!signal?.aborted && !stepEmittedToken && isTransientStreamTimeout && stepRetry < 2) {
              stepRetry++;
              const backoffMs = 1000 * stepRetry;
              console.warn(`[Latency] [Loop ${attempt}] ⚠️ Transient stream error (${innerMsg.slice(0, 120)}) — retrying step (${stepRetry}/2) in ${backoffMs}ms...`);
              emitProgress({
                type: 'progress',
                attempt,
                message: `Transient upstream stream timeout — retrying step ${attempt} (${stepRetry}/2)...`
              });
              await new Promise(r => setTimeout(r, backoffMs));
              continue;
            }
            throw innerErr;
          }
        }
        console.log(`[Latency] [Loop ${attempt}] ✅ Provider [${this.client.providerName}] finished in ${Math.round(performance.now() - tReqStart)}ms`);
      } catch (err: any) {
        // Codex reactive context-overflow recovery: compact & retry seamlessly instead of failing the turn
        if (
          this.options.autoCompactionEnabled &&
          isContextLengthExceededError(err) &&
          overflowCompactionRetries < 2 &&
          !signal?.aborted
        ) {
          overflowCompactionRetries++;
          emitProgress({
            type: 'progress',
            message: `Provider context limit reached — compacting & archiving older turns (retry ${overflowCompactionRetries}/2)...`
          });
          const emergency = await this.memoryManager.compactHistory(messages, this.client, signal, {
            ...compactOpts,
            force: true,
          });
          if (emergency.didCompress && emergency.compressedHistory.length > 0) {
            messages.length = 0;
            messages.push(...emergency.compressedHistory);
            didCompactInTurn = true;
            lastCompactionMeta = {
              archivePath: emergency.archivePath,
              archivedMessageCount: emergency.archivedMessageCount,
              originalTokens: emergency.originalTokens,
              compressedTokens: emergency.compressedTokens,
              checkpointText: emergency.checkpointText,
            };
            continue;
          }
        }
        const wasAborted = Boolean(signal?.aborted || err?.name === 'AbortError');
        console.warn(`[Latency] [Loop ${attempt}] ${wasAborted ? '⏹️ Aborted' : '❌ Failed'} [${this.client.providerName}] after ${Math.round(performance.now() - tReqStart)}ms:`, err?.message || err);
        const errorMsg = wasAborted ? 'Execution cancelled by user or signal' : (err?.message || String(err));
        emitProgress({ type: 'error', message: `LLM completion error: ${errorMsg}` });
        const errorResult: SpecialistTurnResult = {
          response: finalResponseText,
          toolCallsExecuted: totalToolCalls,
          status: 'error',
          error: errorMsg,
          turnHistory: messages,
          usage: getReportedUsage(),
          ...(didCompactInTurn ? { didCompact: true, compactionMeta: lastCompactionMeta } : {})
        };
        if (postCompletionHook) await postCompletionHook(errorResult);
        return errorResult;
      }

      // Accumulate token usage if returned and inform unified MemoryManager of actual prompt size
      this.memoryManager.recordModelTurn();
      if (response.usage) {
        lastLoopUsage = { ...response.usage };
        if (response.usage.promptTokens > 0) {
          this.memoryManager.observePromptTokens(response.usage.promptTokens);
        }
        totalUsage.promptTokens += response.usage.promptTokens || 0;
        totalUsage.completionTokens += response.usage.completionTokens || 0;
        totalUsage.totalTokens += response.usage.totalTokens || 0;
        totalUsage.cachedTokens = (totalUsage.cachedTokens || 0) + (response.usage.cachedTokens || 0);
      }

      const assistantMsg = response.message;

      // Recover text-embedded tool calls
      if ((!assistantMsg.tool_calls || assistantMsg.tool_calls.length === 0) && typeof assistantMsg.content === 'string') {
        const extracted = extractEmbeddedToolCalls(assistantMsg.content, generateUUID);
        if (extracted.extractedCalls.length > 0) {
          assistantMsg.tool_calls = extracted.extractedCalls;
          assistantMsg.content = extracted.cleanedContent || undefined;
        }
      }

      messages.push(assistantMsg);
      newDeltas.push(assistantMsg);
      await yieldToMainThread();

      const textContent = typeof assistantMsg.content === 'string' ? assistantMsg.content : '';
      const toolCalls = assistantMsg.tool_calls || [];

      if (textContent) {
        if (toolCalls.length === 0) {
          finalResponseText += (finalResponseText ? '\n' : '') + textContent;
        } else {
          // Text accompanying tool invocation was already streamed via onToken during generation.
          // Do NOT re-emit to onThought to prevent duplicate text in thinking and outside.
        }
      }

      // Case A: Model yielded text and NO tool calls
      if (toolCalls.length === 0) {
        if (response.finishReason === 'length' && outputTokensRecoveryAttempts < maxOutputTokensRecoveryCount) {
          outputTokensRecoveryAttempts++;
          emitProgress({
            type: 'warning',
            message: `Output token limit hit. Injecting recovery message (attempt ${outputTokensRecoveryAttempts}/${maxOutputTokensRecoveryCount})`
          });
          const recoveryMsg: ModelMessage = {
            role: 'user',
            content: '\n[SYSTEM]: Output token limit hit. Resume directly — no apology, no recap of what you were doing. Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.\n'
          };
          messages.push(recoveryMsg);
          newDeltas.push(recoveryMsg);
          continue;
        }

        // Check StopHooks
        const stopHooks = this.options.stopHooks || [];
        let stopHookTriggered = false;
        for (const hook of stopHooks) {
          try {
            const checkResult = await hook.check({
              sessionNamespace: this.options.sessionNamespace,
              conversationHistory: messages,
              lastResponse: finalResponseText,
              toolCallsExecuted: totalToolCalls
            });
            if (!checkResult.isDone && checkResult.nudgeMessage) {
              emitProgress({
                type: 'warning',
                message: `StopHook '${hook.name}' requested continuation: ${checkResult.nudgeMessage}`
              });
              const nudgeMsg: ModelMessage = {
                role: 'user',
                content: checkResult.nudgeMessage
              };
              messages.push(nudgeMsg);
              newDeltas.push(nudgeMsg);
              stopHookTriggered = true;
              break;
            }
          } catch (err: any) {
            console.warn(`[AgentRuntimeLoop] StopHook '${hook.name}' error:`, err);
          }
        }

        if (stopHookTriggered) {
          continue;
        }

        // Drain any mid-flight user steering messages that arrived while the model was streaming its response
        const lateMidFlightGuidance = adaptiveSteeringManager.consumeInjectedGuidance(this.options.sessionNamespace);
        if (lateMidFlightGuidance.length > 0 && !signal?.aborted) {
          appendMidFlightSteering(lateMidFlightGuidance);
          continue;
        }

        emitProgress({
          type: 'completed',
          message: `Turn completed successfully in ${attempt} loops`
        });
        const completedResult: SpecialistTurnResult = {
          response: finalResponseText,
          toolCallsExecuted: totalToolCalls,
          status: 'completed',
          turnHistory: messages,
          usage: getReportedUsage(),
          newDeltas,
          ...(didCompactInTurn ? { didCompact: true, compactionMeta: lastCompactionMeta } : {})
        };
        this.turnDiffTracker.commitTurn();
        if (postCompletionHook) await postCompletionHook(completedResult);
        return completedResult;
      }

      // Case B: Model requested tool calls
      if (totalToolCalls + toolCalls.length > maxToolCalls) {
        const limitErr = `Tool call limit exceeded (${maxToolCalls})`;
        emitProgress({ type: 'error', message: limitErr });
        const maxToolResult: SpecialistTurnResult = {
          response: finalResponseText,
          toolCallsExecuted: totalToolCalls,
          status: 'max_loops',
          error: limitErr,
          turnHistory: messages,
          usage: getReportedUsage(),
          newDeltas
        };
        if (postCompletionHook) await postCompletionHook(maxToolResult);
        return maxToolResult;
      }

      let loopWarnSig = '';
      let loopWarnTool = '';
      let terminalLoopDetected = false;

      const availableToolNames = Array.from(
        new Set([
          ...this.toolExecutor.getAvailableTools(),
          ...currentTools.map(t => t.name)
        ])
      );

      // Check Loop Guard & normalize tool names
      for (const call of toolCalls) {
        const nameRes = resolveToolName(
          call.function.name,
          availableToolNames,
          (name) => this.toolExecutor.hasTool(name)
        );
        if (nameRes.wasHealed) {
          call.function.name = nameRes.resolvedName;
        }

        const repairResult = repairAndParseJson(call.function.arguments);
        const schema = activeSchemaMap.get(call.function.name) ?? toolSchemaMap.get(call.function.name);
        const parsedArgs = normalizeAndCoerceToolArgs(call.function.name, repairResult.data, schema);

        const sig = toolCallSignature(call.function.name, parsedArgs);
        const cycleCheck = loopCycleDetector.recordToolCall(call.function.name, parsedArgs, sig);

        if (cycleCheck.count >= repeatWarnAt || cycleCheck.isPingPongCycle) {
          loopWarnSig = cycleCheck.cycleDescription ? `${cycleCheck.cycleDescription} (${sig})` : sig;
          loopWarnTool = call.function.name;
        }
        if (cycleCheck.count > maxRepeatedCalls) {
          terminalLoopDetected = true;
          break;
        }
      }

      if (terminalLoopDetected) {
        const repeatErr = `Repeated tool call detected (${maxRepeatedCalls} times): ${loopWarnSig}`;
        emitProgress({ type: 'error', message: repeatErr });
        const loopResult: SpecialistTurnResult = {
          response: finalResponseText,
          toolCallsExecuted: totalToolCalls,
          status: 'max_loops',
          error: repeatErr,
          turnHistory: messages,
          usage: getReportedUsage()
        };
        if (postCompletionHook) await postCompletionHook(loopResult);
        return loopResult;
      }

      // Execute tool calls batch (parallel-safe concurrent, mutating sequential)
      const batchResult = await executeToolCallsBatch(toolCalls, {
        toolExecutor: this.toolExecutor,
        turnDiffTracker: this.turnDiffTracker,
        memoryManager: this.memoryManager,
        toolSchemaMap: activeSchemaMap,
        availableToolNames,
        sessionNamespace: this.options.sessionNamespace,
        maxOutputChars: this.options.maxOutputChars,
        afterToolCallback,
        signal,
        emitProgress,
        attempt
      });

      if (signal?.aborted) {
        const abortResult: SpecialistTurnResult = {
          response: finalResponseText,
          toolCallsExecuted: totalToolCalls + batchResult.totalToolCallsAdded,
          status: 'error',
          error: 'Execution cancelled by user or signal',
          turnHistory: messages,
          usage: getReportedUsage(),
          newDeltas,
          ...(didCompactInTurn ? { didCompact: true, compactionMeta: lastCompactionMeta } : {})
        };
        if (postCompletionHook) await postCompletionHook(abortResult);
        return abortResult;
      }

      totalToolCalls += batchResult.totalToolCallsAdded;

      // Push tool results in exact original toolCalls order and track any failed tools for targeted recovery guidance
      for (let idx = 0; idx < toolCalls.length; idx++) {
        const outcome = batchResult.toolOutcomesByIndex.get(idx);
        if (outcome && !outcome.success) {
          lastAttemptFailedTools.add(toolCalls[idx].function.name);
        }
        const toolMsg = batchResult.toolResultsByIndex.get(idx);
        if (toolMsg) {
          messages.push(toolMsg);
          newDeltas.push(toolMsg);
        } else {
          const fallbackToolMsg: ModelMessage = {
            role: 'tool',
            tool_call_id: toolCalls[idx].id,
            name: toolCalls[idx].function.name,
            content: JSON.stringify({ success: false, error: 'Tool execution did not produce an output' })
          };
          messages.push(fallbackToolMsg);
          newDeltas.push(fallbackToolMsg);
        }
      }

      // Multimodal Vision Feedback
      for (let idx = 0; idx < toolCalls.length; idx++) {
        const outcome = batchResult.toolOutcomesByIndex.get(idx);
        const data = outcome?.data;
        const dataUrl = data?.data_url || (typeof data?.result === 'object' ? data?.result?.data_url : undefined);
        if (data?.type === 'image' && dataUrl) {
          const visualObservationMsg: ModelMessage = {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `[Visual content of ${data.display_path || data.path || 'image'}]`
              },
              {
                type: 'image_url',
                image_url: {
                  url: dataUrl,
                  detail: 'auto'
                }
              }
            ]
          };
          messages.push(visualObservationMsg);
          newDeltas.push(visualObservationMsg);
        }
      }

      // In-Loop Adaptive Steering
      const steeringGuidance = adaptiveSteeringManager.evaluateToolTurn({
        toolCalls,
        toolOutcomes: Array.from(batchResult.toolOutcomesByIndex.values()),
        sessionNamespace: this.options.sessionNamespace
      });
      if (steeringGuidance) {
        const steeringMsg: ModelMessage = {
          role: 'user',
          content: steeringGuidance
        };
        messages.push(steeringMsg);
        newDeltas.push(steeringMsg);
        emitProgress({
          type: 'progress',
          message: 'Adaptive Steering: Injected on-demand in-loop guidance'
        });
      }

      // Mid-Turn Auto-Compaction Gate
      if (this.options.autoCompactionEnabled && this.memoryManager.shouldCompact(messages)) {
        emitProgress({
          type: 'progress',
          message: `Context exceeded token threshold mid-turn. Archiving older turns & compacting...`
        });
        const compRes = await this.memoryManager.compactHistory(messages, this.client, signal, compactOpts);
        if (compRes.didCompress && compRes.compressedHistory.length > 0) {
          messages.length = 0;
          messages.push(...compRes.compressedHistory);
          didCompactInTurn = true;
          lastCompactionMeta = {
            archivePath: compRes.archivePath,
            archivedMessageCount: compRes.archivedMessageCount,
            originalTokens: compRes.originalTokens,
            compressedTokens: compRes.compressedTokens,
            checkpointText: compRes.checkpointText,
          };
          emitProgress({
            type: 'progress',
            message: `Mid-turn auto-compaction completed: reduced from ${compRes.originalTokens} to ${compRes.compressedTokens} tokens`
          });
        }
      }

      // Check if loop warning was triggered
      if (loopWarnSig && !batchResult.lastToolFailed) {
        emitProgress({
          type: 'warning',
          message: `System Loop Warning: Repeated call to ${loopWarnTool}. Nudging model.`
        });
        const warnMsg: ModelMessage = {
          role: 'user',
          content: `\nSYSTEM LOOP WARNING: You appear to be repeating the same tool call ('${loopWarnTool}') with the same arguments. Do NOT call the same tool again unless the arguments are materially different. If you cannot proceed, explain why.\n`
        };
        messages.push(warnMsg);
        newDeltas.push(warnMsg);
        continue;
      }

      // Check if tool execution failed
      if (batchResult.lastToolFailed && batchResult.lastOutcome) {
        const actionHint = batchResult.lastOutcome.retryable
          ? `Next action hint: ${batchResult.lastOutcome.nextActionHint || 'Adjust parameters.'}\nRetrying with a different approach.`
          : 'This error is non-retryable. You MUST change your approach: try different arguments, an alternative tool, or synthesize what you already know.';

        const failMsg: ModelMessage = {
          role: 'user',
          content: `\nSYSTEM TOOL FAILURE: The previous tool call failed.\nError code: ${batchResult.lastOutcome.errorCode}\nMessage: ${batchResult.lastOutcome.message}\nRetryable: ${batchResult.lastOutcome.retryable}\n${actionHint}\n`
        };
        messages.push(failMsg);
        newDeltas.push(failMsg);
        continue;
      }

      // Handle Tool-only turn
      if (!textContent.trim()) {
        consecutiveToolOnlyTurns++;
        emitProgress({
          type: 'progress',
          message: `Tool-only turn detected (consecutive=${consecutiveToolOnlyTurns}, attempt=${attempt})`
        });

        if (consecutiveToolOnlyTurns >= 10) {
          const hardStopMsg: ModelMessage = {
            role: 'user',
            content: '[SYSTEM HARD STOP]: You have called tools 10 times without replying to the user. STOP calling tools immediately. You MUST now write your final answer to the user using only what you already know. Do not call any tool. Reply directly now.'
          };
          messages.push(hardStopMsg);
          newDeltas.push(hardStopMsg);
        } else if (consecutiveToolOnlyTurns >= 8) {
          const finalWarnMsg: ModelMessage = {
            role: 'user',
            content: '[SYSTEM FEEDBACK — FINAL WARNING]: You have called tools many times without providing a user-facing response. STOP calling tools and reply to the user now with whatever you have gathered.'
          };
          messages.push(finalWarnMsg);
          newDeltas.push(finalWarnMsg);
        } else if (consecutiveToolOnlyTurns >= 5) {
          const nudgeMsg: ModelMessage = {
            role: 'user',
            content: '[SYSTEM FEEDBACK]: You completed tool execution but did not provide a final user-facing response. Summarize the result clearly for the user or continue the task with a materially different next step.'
          };
          messages.push(nudgeMsg);
          newDeltas.push(nudgeMsg);
        } else {
          const continueMsg: ModelMessage = {
            role: 'user',
            content: '[CONTINUE]'
          };
          messages.push(continueMsg);
          newDeltas.push(continueMsg);
        }
      } else {
        consecutiveToolOnlyTurns = 0;
      }
    }

    // Loop limit reached without natural completion — perform one tool-free synthesis pass so completed work is always summarized
    if (!signal?.aborted && (!finalResponseText || finalResponseText.trim().length < 120)) {
      try {
        const synthPrompt: ModelMessage = {
          role: 'user',
          content: '[SYSTEM: Maximum tool-loop budget reached. Do NOT call any tools. Provide a clear, complete final response summarizing all completed work, verification results (ERC/DRC), visual captures, and exported deliverables right now.]'
        };
        const synthResp = await this.client.chatCompletion({
          model,
          messages: [...messages, synthPrompt],
          tools: undefined,
          signal,
          reasoningEffort: this.options.reasoningEffort,
          sessionNamespace: this.options.sessionNamespace,
          onToken: (tok: string) => {
            if (onToken) onToken(tok);
            emitProgress({ type: 'token', message: tok });
          },
          onThought: (thought: string) => {
            if (onThought) onThought(thought);
          }
        });
        if (synthResp?.content && synthResp.content.trim().length > 0) {
          finalResponseText = synthResp.content.trim();
          const finalAssistantMsg: ModelMessage = { role: 'assistant', content: finalResponseText };
          messages.push(finalAssistantMsg);
          newDeltas.push(finalAssistantMsg);
        }
      } catch (synthErr: any) {
        console.warn('[AgentRuntimeLoop] Final tool-free synthesis fallback error:', synthErr?.message || synthErr);
      }
    }

    const maxLoopsResult: SpecialistTurnResult = {
      response: finalResponseText || 'Task exceeded maximum allowed operations.',
      toolCallsExecuted: totalToolCalls,
      status: finalResponseText ? 'completed' : 'max_loops',
      turnHistory: messages,
      usage: getReportedUsage(),
      newDeltas,
      ...(didCompactInTurn ? { didCompact: true, compactionMeta: lastCompactionMeta } : {})
    };
    if (postCompletionHook) await postCompletionHook(maxLoopsResult);
    return maxLoopsResult;
  }

  /**
   * Dynamically updates the auto-compaction limit
   */
  setCompactThreshold(limit: number): void {
    this.options.tokenCompactThreshold = limit;
    this.options.softTokenCompactThreshold = Math.floor(limit * 0.925);
    this.memoryManager.setCompactThreshold(limit);
  }

  /**
   * Dynamically updates the continuity token budget
   */
  setRecentTokenBudget(budget: number): void {
    this.options.compactRecentTokenBudget = budget;
    this.memoryManager.setRecentTokenBudget(budget);
  }
}
