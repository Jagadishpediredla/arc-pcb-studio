import { requireArg, parseIntegerArg } from './toolExecutorContext';

export type NormalizedEdit = {
  old_str: string;
  new_str: string;
  replace_all?: boolean;
  regex?: boolean;
  start_line?: number;
  end_line?: number;
};

export type PreparedEdit = NormalizedEdit & {
  matched_old_str: string;
  match_mode: 'exact' | 'whitespace_drift' | 'line_target' | 'regex';
};

export function levenshteinDistance(s1: string, s2: string): number {
  const m = s1.length;
  const n = s2.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array(n + 1);
  let curr = new Array(n + 1);

  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const c1 = s1.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      if (c1 === s2.charCodeAt(j - 1)) {
        curr[j] = prev[j - 1];
      } else {
        curr[j] = 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
      }
    }
    const temp = prev;
    prev = curr;
    curr = temp;
  }
  return prev[n];
}

export function findClosestSnippet(content: string, needle: string): { startLine: number; endLine: number; snippet: string } | null {
  const lines = content.split(/\r?\n/);
  const needleLines = needle.split(/\r?\n/).filter(Boolean);
  if (lines.length === 0 || needleLines.length === 0) return null;

  const windowSize = needleLines.length;
  let bestDist = Infinity;
  let bestStart = -1;

  for (let i = 0; i <= lines.length - windowSize; i++) {
    const window = lines.slice(i, i + windowSize).join('\n');
    const dist = levenshteinDistance(needle, window);
    if (dist < bestDist) {
      bestDist = dist;
      bestStart = i;
    }
  }

  if (bestStart === -1 || bestDist > needle.length * 0.7) {
    return null;
  }

  const startLine = bestStart + 1;
  const endLine = bestStart + windowSize;
  const snippet = lines.slice(bestStart, bestStart + windowSize).map((l, idx) => `${startLine + idx}: ${l}`).join('\n');

  return { startLine, endLine, snippet };
}

export function normalizeEditInput(args: any): { edits: NormalizedEdit[]; error?: string } {
  let rawEdits = args?.edits;
  if (rawEdits && !Array.isArray(rawEdits) && typeof rawEdits === 'object') {
    rawEdits = [rawEdits];
  }

  if (Array.isArray(rawEdits) && rawEdits.length > 0) {
    const edits = rawEdits.map((edit: any) => ({
      old_str: typeof edit?.old_str === 'string'
        ? edit.old_str
        : typeof edit?.old_string === 'string'
          ? edit.old_string
          : typeof edit?.TargetContent === 'string'
            ? edit.TargetContent
            : typeof edit?.targetContent === 'string'
              ? edit.targetContent
              : typeof edit?.find === 'string'
                ? edit.find
                : '',
      new_str: typeof edit?.new_str === 'string'
        ? edit.new_str
        : typeof edit?.new_string === 'string'
          ? edit.new_string
          : typeof edit?.ReplacementContent === 'string'
            ? edit.ReplacementContent
            : typeof edit?.replacementContent === 'string'
              ? edit.replacementContent
              : typeof edit?.replace === 'string'
                ? edit.replace
                : '',
      replace_all: Boolean(edit?.replace_all ?? edit?.replaceAll ?? edit?.AllowMultiple ?? edit?.allowMultiple),
      regex: Boolean(edit?.regex ?? edit?.use_regex),
      start_line: parseIntegerArg(edit, 'start_line', 'startLine', 'StartLine') ?? undefined,
      end_line: parseIntegerArg(edit, 'end_line', 'endLine', 'EndLine') ?? undefined,
    }));
    return { edits };
  }

  const oldStr = requireArg(args, 'old_str', 'old_string', 'TargetContent', 'targetContent', 'find');
  const newStr = typeof args?.new_str === 'string'
    ? args.new_str
    : typeof args?.new_string === 'string'
      ? args.new_string
      : typeof args?.ReplacementContent === 'string'
        ? args.ReplacementContent
        : typeof args?.replacementContent === 'string'
          ? args.replacementContent
          : typeof args?.replace === 'string'
            ? args.replace
            : null;

  if (oldStr !== null && newStr !== null) {
    return {
      edits: [{
        old_str: oldStr,
        new_str: newStr,
        replace_all: Boolean(args?.replace_all ?? args?.replaceAll ?? args?.AllowMultiple ?? args?.allowMultiple),
        regex: Boolean(args?.regex ?? args?.use_regex),
        start_line: parseIntegerArg(args, 'start_line', 'startLine', 'StartLine') ?? undefined,
        end_line: parseIntegerArg(args, 'end_line', 'endLine', 'EndLine') ?? undefined,
      }],
    };
  }

  return {
    edits: [],
    error: "Error: edit_file requires either an 'edits' array [{old_str, new_str}] or single-edit fields ('old_str'/'old_string' and 'new_str'/'new_string').",
  };
}

export function previewEditSnippet(value: string, maxChars = 220): string {
  const normalized = String(value || '').replace(/\r\n/g, '\n').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}...`;
}

export function collapseWhitespace(value: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function buildNearbySnippet(content: string, needle: string): string {
  const lines = String(content || '').split(/\r?\n/);
  const needleLines = String(needle || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (needleLines.length === 0) return '';

  let bestIndex = -1;
  let bestScore = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let score = 0;
    for (const needleLine of needleLines) {
      if (!needleLine) continue;
      if (line.includes(needleLine) || line.trim() === needleLine) {
        score = Math.max(score, needleLine.length);
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  if (bestIndex < 0) return '';
  const start = Math.max(0, bestIndex - 2);
  const end = Math.min(lines.length, bestIndex + 3);
  return lines.slice(start, end).map((line, offset) => `${start + offset + 1} | ${line}`).join('\n');
}

export function buildEditRetryMessage(edit: NormalizedEdit, index: number, displayPath: string, currentContent: string, reason: string): string {
  const normalizedMatch = collapseWhitespace(currentContent).includes(collapseWhitespace(edit.old_str));
  const closest = findClosestSnippet(currentContent, edit.old_str);

  let suggestion = "";
  if (normalizedMatch) {
    suggestion = "[SUGGESTION: WHITESPACE DRIFT]: The target code exists but indentation or line breaks differ. Read the exact lines and retry with matching indentation.";
  } else if (closest) {
    suggestion = `[SUGGESTION: TARGETED READ]: Closest match found around lines ${closest.startLine}-${closest.endLine}:\n${closest.snippet}\n\nUse read_file with 'start_line: ${Math.max(1, closest.startLine - 3)}' and 'end_line: ${closest.endLine + 3}' to inspect the exact current code before editing.`;
  } else {
    suggestion = `[SUGGESTION]: Target string was not found. Use read_file(path: '${displayPath}') to inspect the current file content before retrying.`;
  }

  const sections = [
    `Error: edit_file edit[${index + 1}] ${reason} in '${displayPath}'.`,
    `Attempted old_str preview:\n${previewEditSnippet(edit.old_str)}`,
    `Attempted new_str preview:\n${previewEditSnippet(edit.new_str)}`,
    suggestion,
  ];

  return sections.join('\n\n');
}

export function findWhitespaceDriftMatch(content: string, needle: string): string | null {
  const normalizedNeedle = collapseWhitespace(needle);
  if (!normalizedNeedle) return null;

  const contentLines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  const needleLines = String(needle || '').replace(/\r\n/g, '\n').split('\n');
  const windowSize = Math.max(1, needleLines.length);
  const matches: string[] = [];

  for (let index = 0; index <= contentLines.length - windowSize; index += 1) {
    const candidate = contentLines.slice(index, index + windowSize).join('\n');
    if (candidate === needle) continue;
    if (collapseWhitespace(candidate) === normalizedNeedle) {
      matches.push(candidate);
      if (matches.length > 1) {
        return null;
      }
    }
  }

  return matches.length === 1 ? matches[0] : null;
}

export function findRegexWhitespaceDriftMatch(content: string, needle: string): string | null {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const words = escaped.split(/(\s+)/);
  const parts: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const token = words[i];
    if (/\s+/.test(token)) {
      const prev = words[i - 1] || '';
      const next = words[i + 1] || '';
      const isBetweenWords = /^\w+$/.test(prev) && /^\w+$/.test(next);
      parts.push(isBetweenWords ? '\\s+' : '\\s*');
    } else {
      parts.push(token);
    }
  }
  try {
    const regex = new RegExp(parts.join(''), 'g');
    const matches = content.match(regex);
    if (matches && matches.length === 1) {
      return matches[0];
    }
  } catch {}
  return null;
}

export function prepareEditEntries(edits: any[], currentContent: string, displayPath: string): { preparedEdits: any[]; nextContent: string; error?: string } {
  const preparedEdits: any[] = [];
  let evolvingContent = currentContent;

  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index];
    const useRegex = Boolean(edit.regex);
    const startLine = edit.start_line !== undefined ? Number(edit.start_line) : undefined;
    const endLine = edit.end_line !== undefined ? Number(edit.end_line) : undefined;

    if (startLine !== undefined || endLine !== undefined) {
      const lines = evolvingContent.split('\n');
      const startIdx = startLine !== undefined ? Math.max(0, startLine - 1) : 0;
      const endIdx = endLine !== undefined ? Math.min(lines.length - 1, endLine - 1) : lines.length - 1;

      if (startIdx >= lines.length || endIdx < 0 || startIdx > endIdx) {
        return {
          preparedEdits: [],
          nextContent: evolvingContent,
          error: `Error: Invalid line range ${startLine ?? 1}-${endLine ?? lines.length} for file of ${lines.length} lines.`,
        };
      }

      const targetLinesContent = lines.slice(startIdx, endIdx + 1).join('\n');
      let replacedTargetContent: string;

      if (useRegex) {
        try {
          const flags = edit.replace_all ? 'g' : '';
          const regexObj = new RegExp(edit.old_str, flags);
          replacedTargetContent = targetLinesContent.replace(regexObj, edit.new_str);
        } catch (e) {
          return {
            preparedEdits: [],
            nextContent: evolvingContent,
            error: `Error: Invalid regular expression '${edit.old_str}': ${e}`,
          };
        }
      } else {
        const exactOccurrences = targetLinesContent.split(edit.old_str).length - 1;
        if (exactOccurrences === 0) {
          const whitespaceMatch = findWhitespaceDriftMatch(targetLinesContent, edit.old_str);
          if (whitespaceMatch) {
            replacedTargetContent = targetLinesContent.replace(whitespaceMatch, edit.new_str);
          } else {
            return {
              preparedEdits: [],
              nextContent: evolvingContent,
              error: `Error: Target string '${edit.old_str}' not found in specified line range ${startLine ?? 1}-${endLine ?? lines.length}.`,
            };
          }
        } else {
          if (exactOccurrences > 1 && !edit.replace_all) {
            return {
              preparedEdits: [],
              nextContent: evolvingContent,
              error: `Error: Target string '${edit.old_str}' matches multiple times in line range. Set 'replace_all: true' or specify a narrower range.`,
            };
          }
          replacedTargetContent = edit.replace_all
            ? targetLinesContent.split(edit.old_str).join(edit.new_str)
            : targetLinesContent.replace(edit.old_str, edit.new_str);
        }
      }

      evolvingContent = [
        ...lines.slice(0, startIdx),
        replacedTargetContent,
        ...lines.slice(endIdx + 1)
      ].join('\n');

      preparedEdits.push({
        ...edit,
        matched_old_str: edit.old_str,
        match_mode: 'line_target',
      });
      continue;
    }

    if (useRegex) {
      try {
        const flags = edit.replace_all ? 'g' : '';
        const regexObj = new RegExp(edit.old_str, flags);
        if (!regexObj.test(evolvingContent)) {
          return {
            preparedEdits: [],
            nextContent: evolvingContent,
            error: buildEditRetryMessage(edit, index, displayPath, evolvingContent, `regex pattern '${edit.old_str}' did not match anything`),
          };
        }
        evolvingContent = evolvingContent.replace(regexObj, edit.new_str);
        preparedEdits.push({
          ...edit,
          matched_old_str: edit.old_str,
          match_mode: 'regex',
        });
      } catch (e) {
        return {
          preparedEdits: [],
          nextContent: evolvingContent,
          error: `Error: Invalid regular expression '${edit.old_str}': ${e}`,
        };
      }
      continue;
    }

    const exactOccurrences = evolvingContent.split(edit.old_str).length - 1;
    if (exactOccurrences > 0) {
      if (exactOccurrences > 1 && !edit.replace_all) {
        return {
          preparedEdits: [],
          nextContent: evolvingContent,
          error: `${buildEditRetryMessage(edit, index, displayPath, evolvingContent, `old_str matched ${exactOccurrences} locations`)}\n\nAdd more surrounding context or set replace_all=true.`,
        };
      }

      preparedEdits.push({
        ...edit,
        matched_old_str: edit.old_str,
        match_mode: 'exact',
      });
      evolvingContent = edit.replace_all
        ? evolvingContent.split(edit.old_str).join(edit.new_str)
        : evolvingContent.replace(edit.old_str, edit.new_str);
      continue;
    }

    const whitespaceMatch = findWhitespaceDriftMatch(evolvingContent, edit.old_str) || findRegexWhitespaceDriftMatch(evolvingContent, edit.old_str);
    if (whitespaceMatch) {
      preparedEdits.push({
        ...edit,
        matched_old_str: whitespaceMatch,
        match_mode: 'whitespace_drift',
      });
      evolvingContent = evolvingContent.replace(whitespaceMatch, edit.new_str);
      continue;
    }

    return {
      preparedEdits: [],
      nextContent: evolvingContent,
      error: buildEditRetryMessage(edit, index, displayPath, evolvingContent, 'old_str was not found'),
    };
  }

  return { preparedEdits, nextContent: evolvingContent };
}

export function validateEditEntries(edits: NormalizedEdit[]): string | null {
  if (!edits || edits.length === 0) {
    return 'Error: edit_file requires at least one edit operation.';
  }

  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index];
    if (typeof edit.old_str !== 'string' || edit.old_str.length === 0) {
      return `Error: edit_file edit[${index + 1}] old_str cannot be empty. [SUGGESTION]: Provide the exact target string to replace or specify a start_line/end_line range.`;
    }
    if (edit.old_str === edit.new_str) {
      return `Error: edit_file edit[${index + 1}] old_str and new_str are identical. [SUGGESTION]: Specify the new content that should replace old_str.`;
    }
  }

  return null;
}
