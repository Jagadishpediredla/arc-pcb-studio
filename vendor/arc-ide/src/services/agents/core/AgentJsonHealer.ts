export interface JsonRepairResult {
  success: boolean;
  data: Record<string, any>;
  error?: string;
  repaired: boolean;
}

/**
 * Robust JSON healing & repair pipeline matching OpenAI Codex standards.
 * Automatically resolves markdown code fences, trailing commas, unquoted keys,
 * single-quoted values, raw control characters (unescaped newlines/tabs inside quotes),
 * and truncated/unclosed JSON objects and arrays.
 */
export function repairAndParseJson(input: any): JsonRepairResult {
  if (input === null || input === undefined) {
    return { success: true, data: {}, repaired: false };
  }
  if (typeof input === 'object') {
    return { success: true, data: input, repaired: false };
  }
  if (typeof input !== 'string') {
    return { success: false, data: {}, error: 'Input is not a string or object', repaired: false };
  }

  const text = input.trim();
  if (!text) {
    return { success: true, data: {}, repaired: false };
  }

  // 1. Direct standard parse attempt
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null) {
      return { success: true, data: parsed, repaired: false };
    }
  } catch {
    // Fall through to repair pipeline
  }

  let candidate = text;

  // 2. Unstrip markdown code blocks (e.g. ```json ... ``` or ``` ...)
  const codeBlockMatch = candidate.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (codeBlockMatch) {
    candidate = codeBlockMatch[1].trim();
  } else {
    // Look for outermost JSON object or array substring if there is surrounding chatter
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      candidate = candidate.slice(firstBrace, lastBrace + 1);
    }
  }

  try {
    const parsed = JSON.parse(candidate);
    if (typeof parsed === 'object' && parsed !== null) {
      return { success: true, data: parsed, repaired: true };
    }
  } catch {
    // Continue healing
  }

  // 3. Remove trailing commas before closing braces/brackets (e.g. `{"a": 1,}`)
  candidate = candidate.replace(/,\s*([}\]])/g, '$1');

  // 4. Quote unquoted keys (e.g. `{ key: "val" }` or `{ key: 123 }`)
  candidate = candidate.replace(/([{,]\s*)([a-zA-Z0-9_$]+)\s*:/g, '$1"$2":');

  // 5. Replace single-quoted string values/keys with double quotes, respecting escaped single quotes
  candidate = candidate.replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_match, content) => {
    const unescapedSingle = content.replace(/\\'/g, "'");
    const escapedDouble = unescapedSingle.replace(/"/g, '\\"');
    return `"${escapedDouble}"`;
  });

  // 6. Fix unescaped raw newlines/tabs inside double-quoted strings
  candidate = candidate.replace(/"([^"\\]*(?:\\[\s\S][^"\\]*)*)"/g, (match) => {
    return match
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
  });

  try {
    const parsed = JSON.parse(candidate);
    if (typeof parsed === 'object' && parsed !== null) {
      return { success: true, data: parsed, repaired: true };
    }
  } catch {
    // Continue to structural repair
  }

  // 7. Auto-close truncated JSON (unbalanced curly braces and brackets)
  const tokenStack: ('{' | '[')[] = [];
  let inString = false;
  let isEscaped = false;

  for (let i = 0; i < candidate.length; i++) {
    const ch = candidate[i];
    if (isEscaped) {
      isEscaped = false;
      continue;
    }
    if (ch === '\\') {
      isEscaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '{' || ch === '[') {
        tokenStack.push(ch);
      } else if (ch === '}') {
        if (tokenStack.length > 0 && tokenStack[tokenStack.length - 1] === '{') {
          tokenStack.pop();
        }
      } else if (ch === ']') {
        if (tokenStack.length > 0 && tokenStack[tokenStack.length - 1] === '[') {
          tokenStack.pop();
        }
      }
    }
  }

  if (inString) {
    candidate += '"';
  }

  candidate = candidate.replace(/,\s*$/g, '');
  candidate = candidate.replace(/:\s*$/g, ': null');

  while (tokenStack.length > 0) {
    const last = tokenStack.pop();
    if (last === '{') {
      candidate += '}';
    } else if (last === '[') {
      candidate += ']';
    }
  }

  try {
    const parsed = JSON.parse(candidate);
    if (typeof parsed === 'object' && parsed !== null) {
      return { success: true, data: parsed, repaired: true };
    }
  } catch (finalErr: any) {
    return {
      success: false,
      data: {},
      error: finalErr?.message || 'Failed to parse JSON even after repair pipeline',
      repaired: false
    };
  }

  return { success: false, data: {}, error: 'Unknown JSON parsing failure', repaired: false };
}
