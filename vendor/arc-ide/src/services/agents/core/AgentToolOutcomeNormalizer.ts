import { ToolErrorCode, ToolExecutionOutcome } from '../types';
import { MAX_TOOL_OUTPUT_CHARS, MAX_TOOL_OUTPUT_LINES } from './AgentRuntimeConstants';
import { repairAndParseJson } from './AgentJsonHealer';
import { isExplicitToolErrorText } from './ExecutionPolicyGuard';

export function truncateToolOutputIfNeeded(
  raw: string,
  maxChars = MAX_TOOL_OUTPUT_CHARS,
  maxLines = MAX_TOOL_OUTPUT_LINES
): { text: string; truncated: boolean } {
  if (!raw) {
    return { text: '', truncated: false };
  }
  const lines = raw.split(/\r?\n/);
  if (lines.length <= maxLines && raw.length <= maxChars) {
    return { text: raw, truncated: false };
  }

  // Codex CLI Head (40%) + Middle Omission Marker + Tail (60%) smart split
  if (lines.length > maxLines) {
    const headCount = Math.max(1, Math.floor(maxLines * 0.4));
    const tailCount = Math.max(1, maxLines - headCount);
    const omittedLines = Math.max(0, lines.length - headCount - tailCount);
    const headText = lines.slice(0, headCount).join('\n');
    const tailText = lines.slice(lines.length - tailCount).join('\n');
    const marker = `\n\n... [${omittedLines} middle lines omitted (${lines.length} total lines, ${raw.length} chars) — Head + Tail preserved] ...\n\n`;
    let combined = headText + marker + tailText;
    if (combined.length > maxChars) {
      const headChars = Math.floor(maxChars * 0.4);
      const tailChars = Math.max(0, maxChars - headChars - marker.length);
      combined = raw.slice(0, headChars) + marker + raw.slice(raw.length - tailChars);
    }
    return { text: combined, truncated: true };
  }

  const headChars = Math.floor(maxChars * 0.4);
  const tailChars = Math.floor(maxChars * 0.55);
  const omittedChars = Math.max(0, raw.length - headChars - tailChars);
  const marker = `\n\n... [${omittedChars} middle chars omitted (${raw.length} total chars) — Head + Tail preserved] ...\n\n`;
  return {
    text: raw.slice(0, headChars) + marker + raw.slice(raw.length - tailChars),
    truncated: true
  };
}

export function inferToolErrorCode(_toolName: string, message: string): ToolErrorCode {
  const lower = message.toLowerCase();
  if (
    lower.includes('not implemented') ||
    lower.includes('unknown ipc') ||
    lower.includes('unknown command') ||
    lower.includes('tool not found')
  ) {
    return 'tool_not_implemented_client';
  }
  if (
    lower.includes('no such file') ||
    lower.includes('cannot find path') ||
    lower.includes('not exist') ||
    lower.includes('file not found')
  ) {
    return 'file_not_found';
  }
  if (lower.includes('timeout') || lower.includes('timed out')) {
    return 'timeout';
  }
  if (
    lower.includes('permission') ||
    lower.includes('access is denied') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden')
  ) {
    return 'permission_denied';
  }
  if (
    lower.includes('schema') ||
    lower.includes('required') ||
    lower.includes('unexpected additional properties') ||
    lower.includes('validating root') ||
    lower.includes('invalid arguments') ||
    lower.includes('invalid argument')
  ) {
    return 'invalid_arguments';
  }
  return 'tool_error';
}

export function isRetryableToolError(errorCode: string, message: string): boolean {
  switch (errorCode) {
    case 'timeout':
      return true;
    case 'tool_not_implemented_client':
    case 'file_not_found':
    case 'permission_denied':
    case 'invalid_arguments':
      return false;
  }
  const lower = message.toLowerCase();
  return lower.includes('temporary') || lower.includes('timeout') || lower.includes('network');
}

export function inferNextActionHint(toolName: string, errorCode: string): string {
  switch (errorCode) {
    case 'tool_not_implemented_client':
      return `Tool '${toolName}' is not supported in this environment. Pivot to an alternative standard tool or synthesize using existing workspace context.`;
    case 'file_not_found':
      return 'The path does not exist. Auto-heal by discovering the path with list_dir or searching files.';
    case 'invalid_arguments':
      return 'Arguments failed validation. Auto-heal by checking the tool schema and providing correctly typed parameters.';
    case 'permission_denied':
      return 'Access denied. Choose a readable or writable path within the active workspace root.';
    case 'timeout':
      return 'The operation timed out. Auto-heal by reducing scope or running a smaller, simpler command.';
    default:
      return 'Auto-heal by adjusting your parameters, using an alternative tool, or diagnosing the root cause. Do NOT blindly repeat identical arguments.';
  }
}

/**
 * Normalizes any raw tool execution output (string, object, error) into a structured ToolExecutionOutcome
 */
export function normalizeToolExecutionOutcome(
  toolName: string,
  rawResponse: any
): ToolExecutionOutcome {
  const outcome: ToolExecutionOutcome = {
    success: true,
    retryable: false,
    message: 'tool completed successfully',
    data: {},
    rawResult: rawResponse
  };

  if (rawResponse === null || rawResponse === undefined) {
    return outcome;
  }

  let parsed: any = rawResponse;
  if (typeof rawResponse === 'string') {
    const rawTrimmed = rawResponse.trim();
    let jsonParsedSuccessfully = false;
    if ((rawTrimmed.startsWith('{') && rawTrimmed.endsWith('}')) || (rawTrimmed.startsWith('[') && rawTrimmed.endsWith(']'))) {
      const repairResult = repairAndParseJson(rawTrimmed);
      if (repairResult.success) {
        parsed = repairResult.data;
        jsonParsedSuccessfully = true;
      }
    }

    if (jsonParsedSuccessfully && typeof parsed === 'object' && parsed !== null) {
      outcome.data = parsed;
      if (parsed.type === 'image' && parsed.data_url) {
        outcome.message = parsed.description || `[Image '${parsed.display_path || parsed.path || 'image'}' (${parsed.size_bytes || 0} bytes) loaded into context]`;
      } else {
        outcome.message = typeof rawResponse === 'string' && rawResponse.length <= 4000 ? rawResponse : JSON.stringify(parsed);
      }
    } else {
      const truncatedCheck = truncateToolOutputIfNeeded(rawResponse);
      const processedStr = truncatedCheck.text;
      const trimmed = processedStr.trim();

      const lower = trimmed.toLowerCase();
      if (
        isExplicitToolErrorText(trimmed) ||
        lower.includes('syntaxerror')
      ) {
        outcome.success = false;
        outcome.message = trimmed;
        outcome.errorCode = lower.includes('syntax') || lower.includes('invalid') ? 'invalid_arguments' : inferToolErrorCode(toolName, trimmed);
        outcome.retryable = isRetryableToolError(outcome.errorCode, trimmed);
        outcome.nextActionHint = inferNextActionHint(toolName, outcome.errorCode);
      } else {
        outcome.message = trimmed;
        outcome.data = { text: trimmed };
      }
    }
  }

  if (parsed instanceof Error) {
    outcome.success = false;
    outcome.message = parsed.message;
    outcome.errorCode = inferToolErrorCode(toolName, parsed.message);
    outcome.retryable = isRetryableToolError(outcome.errorCode, parsed.message);
    outcome.nextActionHint = inferNextActionHint(toolName, outcome.errorCode);
    return outcome;
  }

  if (typeof parsed === 'object' && parsed !== null) {
    if (typeof parsed.success === 'boolean') {
      outcome.success = parsed.success;
    }
    if (typeof parsed.retryable === 'boolean') {
      outcome.retryable = parsed.retryable;
    }
    if (typeof parsed.error_code === 'string') {
      outcome.errorCode = parsed.error_code;
    }
    if (typeof parsed.message === 'string' && parsed.message.trim() !== '') {
      outcome.message = parsed.message;
    }
    if (typeof parsed.next_action_hint === 'string') {
      outcome.nextActionHint = parsed.next_action_hint;
    }
    if (parsed.yield === true || parsed.shouldYield === true) {
      outcome.shouldYield = true;
    }

    if (parsed.error !== undefined && parsed.error !== null) {
      outcome.success = false;
      outcome.message = typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error);
    }
    if (typeof parsed.status === 'string' && parsed.status.toLowerCase() === 'error') {
      outcome.success = false;
    }

    if (typeof parsed.result === 'string') {
      const lower = parsed.result.toLowerCase().trim();
      if (lower.startsWith('error:') || lower.startsWith('failed:')) {
        outcome.success = false;
        outcome.message = parsed.result;
      }
    }

    outcome.data = parsed;
  }

  if (!outcome.success) {
    if (!outcome.errorCode) {
      outcome.errorCode = inferToolErrorCode(toolName, outcome.message);
    }
    if (outcome.retryable === undefined || outcome.retryable === false) {
      outcome.retryable = isRetryableToolError(outcome.errorCode, outcome.message);
    }
    if (!outcome.nextActionHint) {
      outcome.nextActionHint = inferNextActionHint(toolName, outcome.errorCode);
    }
  }

  return outcome;
}
