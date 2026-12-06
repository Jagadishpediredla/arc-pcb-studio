/**
 * Prevents remark-math single-dollar inline math ($...$) from misinterpreting
 * shell/PowerShell expressions ($(...), ${...}, $var), currency ($10, $0.0035),
 * file paths, or code fragments as LaTeX math (which turns text into oversized
 * KaTeX italic serif with _ turned into subscripts).
 *
 * Preserves:
 * - Fenced code blocks (``` / ~~~)
 * - Inline code spans (`...`)
 * - Display math blocks ($$...$$)
 * - Genuine inline math ($V = IR$, $R_1$, $f_c = \frac{1}{2\pi RC}$)
 */

function isLikelyInlineMath(inner: string): boolean {
  if (!inner || inner.length > 200) return false;
  // Leading or trailing whitespace disqualifies inline $...$ (Pandoc / GitHub rule)
  if (/^\s|\s$/.test(inner)) return false;
  // Multi-line spans are never inline math
  if (/[\r\n]/.test(inner)) return false;
  // Shell/PowerShell/code punctuation that never belongs in inline math
  if (/[;'"`]/.test(inner)) return false;
  // File paths, URLs, Windows drive paths, PowerShell cmdlets/flags
  if (/:\/|:\\|\b[a-zA-Z]:\/|\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+/.test(inner)) return false;
  // PowerShell / bash subexpressions like $(-not ...) or ${foo}
  if (/^\s*[({]/.test(inner) && !/^\{[^}]*\}$/.test(inner)) {
    // Allow simple math parenthesized expressions like $(a + b)$ only if they look mathematical
    if (/\b(not|and|or|eq|ne|gt|lt|Test-Path|Get-Item|Get-ChildItem|Remove-Item)\b/i.test(inner)) {
      return false;
    }
    if (/\(/.test(inner) && !/[=+*^\\]|\d/.test(inner)) {
      return false;
    }
  }
  // If it starts with a currency-like amount followed by English words (e.g. "$5 to $10")
  if (/^\d[\d,.]*\s+[a-zA-Z]{2,}/.test(inner)) return false;
  // Plain English prose with 3+ multi-letter words and no LaTeX commands/operators
  const words = inner.match(/[a-zA-Z]{3,}/g) || [];
  const hasMathSyntax = /[\\^_{}=<>±×÷∑∫√∞α-ωΑ-Ω]/.test(inner);
  if (words.length >= 3 && !hasMathSyntax) return false;
  // Long snake_case identifiers without LaTeX commands (e.g. s3_telemetry_lab, source_bytes)
  if (/[a-zA-Z0-9]{2,}_[a-zA-Z0-9]{2,}_[a-zA-Z0-9]{2,}/.test(inner) && !inner.includes('\\')) return false;
  return true;
}

function sanitizePlainSegment(segment: string): string {
  if (!segment.includes('$')) return segment;

  let out = '';
  let i = 0;
  const len = segment.length;

  while (i < len) {
    const ch = segment[i];

    // Preserve escaped dollar \$
    if (ch === '\\' && i + 1 < len && segment[i + 1] === '$') {
      out += '\\$';
      i += 2;
      continue;
    }

    if (ch !== '$') {
      out += ch;
      i++;
      continue;
    }

    // Preserve display math $$...$$
    if (segment[i + 1] === '$') {
      const closeIdx = segment.indexOf('$$', i + 2);
      if (closeIdx !== -1) {
        out += segment.slice(i, closeIdx + 2);
        i = closeIdx + 2;
        continue;
      }
      out += '$$';
      i += 2;
      continue;
    }

    // Immediately escape shell/PowerShell subexpressions: $( or ${ or $_
    const next = segment[i + 1] || '';
    if (next === '(' || next === '{' || next === '_') {
      out += '\\$';
      i++;
      continue;
    }

    // Find matching closing single '$' on the same line
    let closeIdx = -1;
    let j = i + 1;
    while (j < len) {
      if (segment[j] === '\n' || segment[j] === '\r') break;
      if (segment[j] === '\\') {
        j += 2;
        continue;
      }
      if (segment[j] === '$') {
        if (segment[j + 1] === '$') {
          // Hit display math delimiter before closing inline $
          break;
        }
        closeIdx = j;
        break;
      }
      j++;
    }

    if (closeIdx !== -1) {
      const inner = segment.slice(i + 1, closeIdx);
      const afterClose = segment[closeIdx + 1] || '';
      // Closing $ followed directly by a digit (e.g., "$5 and $10") is currency, not math
      if (!/^\d/.test(afterClose) && isLikelyInlineMath(inner)) {
        out += segment.slice(i, closeIdx + 1);
        i = closeIdx + 1;
        continue;
      }
    }

    // Escape non-math dollar sign so remark-math treats it as literal '$'
    out += '\\$';
    i++;
  }

  return out;
}

export function sanitizeNonMathDollars(markdown: string): string {
  if (!markdown || !markdown.includes('$')) return markdown;

  // Split around fenced code blocks (triple backticks / tildes) and inline code spans
  const tokenRe = /(^[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*(?:`{3,}|~{3,})[ \t]*$|(`+)[^\n]*?\2)/gm;
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(markdown)) !== null) {
    if (match.index > lastIndex) {
      result += sanitizePlainSegment(markdown.slice(lastIndex, match.index));
    }
    result += match[0];
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < markdown.length) {
    result += sanitizePlainSegment(markdown.slice(lastIndex));
  }

  return result;
}
