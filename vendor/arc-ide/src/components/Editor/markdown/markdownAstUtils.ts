/**
 * markdownAstUtils.ts
 * AST traversal, alert tag extraction, section scoping, and raw content extraction for MarkdownPreview.
 */

import React from 'react';
import { unwrapMarkdownCodeWrappedDirectives } from '../../../utils/generativeUiTokenizer';

export const ALERT_TAG_REGEX = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|BOX)\]\s*/i;

/**
 * Recursively extracts plain text from React nodes or AST children.
 */
export const extractText = (node: any): string => {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (node?.props?.children) return extractText(node.props.children);
  return '';
};

/**
 * Strips [!NOTE], [!TIP] etc. tag prefixes from the first child text block.
 */
export const cleanAlertChildren = (node: any): any => {
  if (node == null || typeof node === 'boolean') return node;
  if (typeof node === 'string') return node.replace(ALERT_TAG_REGEX, '');
  if (typeof node === 'number') return node;

  if (Array.isArray(node)) {
    if (node.length === 0) return node;
    let stripped = false;
    return node.map((item) => {
      if (stripped) return item;
      const itemText = extractText(item);
      if (ALERT_TAG_REGEX.test(itemText)) {
        stripped = true;
        return cleanAlertChildren(item);
      }
      return item;
    });
  }

  if (React.isValidElement(node) && (node.props as any)?.children !== undefined) {
    const childContent = (node.props as any).children;
    return React.cloneElement(node, {
      ...(node.props as any),
      children: cleanAlertChildren(childContent),
    } as any);
  }

  return node;
};

/**
 * Extracts the full line range and text scope of a section (heading to next heading of same/higher level).
 */
export const getSectionScope = (node: any, content: string): { text: string; lineStart: number; lineEnd: number } => {
  if (!node?.position || !content) return { text: '', lineStart: 0, lineEnd: 0 };

  const { start } = node.position;
  const startLine = start.line; // 1-indexed

  // Determine heading level from tagName (e.g., 'h1' -> 1)
  const levelMatch = node.tagName?.match(/^h(\d)$/i);
  const level = levelMatch ? parseInt(levelMatch[1], 10) : 1;

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let endLine = lines.length;
  let inCodeBlock = false;

  for (let i = startLine; i < lines.length; i++) {
    const line = lines[i];

    if (line.trim().startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      continue;
    }

    if (inCodeBlock) continue;

    // Check for ATX headings
    const headingMatch = line.match(/^( {0,3})(#{1,6})(\s+|$)/);
    if (headingMatch) {
      const currentLevel = headingMatch[2].length;
      if (currentLevel <= level) {
        endLine = i;
        break;
      }
    }

    // Check for Setext headings (underline)
    if (i > startLine && (line.match(/^={3,}\s*$/) || line.match(/^-{3,}\s*$/))) {
      const setextLevel = line.startsWith('=') ? 1 : 2;
      if (setextLevel <= level) {
        if (lines[i - 1].trim().length > 0) {
          endLine = i - 1;
          break;
        }
      }
    }
  }

  const sectionLines = lines.slice(startLine - 1, endLine);
  return {
    text: sectionLines.join('\n'),
    lineStart: startLine,
    lineEnd: endLine,
  };
};

/**
 * Extracts raw source content from markdown text using AST position coordinates.
 */
export const getRawContent = (node: any, content: string): string => {
  if (!node?.position || !content) return '';
  const { start, end } = node.position;
  if (start.offset !== undefined && end.offset !== undefined) {
    return content.slice(start.offset, end.offset);
  }

  // Fallback: calculate offset if line/column are available
  if (start.line !== undefined && start.column !== undefined && end.line !== undefined) {
    const lines = content.split('\n');
    let startOffset = 0;
    for (let i = 0; i < start.line - 1; i++) {
      startOffset += lines[i].length + 1;
    }
    startOffset += start.column - 1;

    let endOffset = 0;
    for (let i = 0; i < end.line - 1; i++) {
      endOffset += lines[i].length + 1;
    }
    endOffset += end.column - 1;

    return content.slice(startOffset, endOffset);
  }

  return '';
};

/**
 * Preprocesses raw markdown string: unescapes line breaks, unwraps AI envelope JSON,
 * unrolls directives and handles token mentions.
 */
export const preprocessMarkdown = (raw: string): string => {
  if (!raw) return '';
  let text = raw;

  // Auto-unpack JSON envelopes (e.g. { "role": "system", "content": "..." })
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed.content === 'string') {
        text = parsed.content;
      } else if (typeof parsed.text === 'string') {
        text = parsed.text;
      }
    } catch {}
  }

  // Auto-unescape literal escaped line breaks (\r\n or \n) if no real double-newlines exist
  if (text.includes('\\n') && !text.includes('\n\n')) {
    text = text.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
  }

  const unwrapped = unwrapMarkdownCodeWrappedDirectives(text);
  return unwrapped
    .replace(/\[\[ITEM:([\s\S]*?)\]\]/g, '[MENTION:$1](mention:$1)')
    .replace(/\[\[UCP_PRODUCT:([\s\S]*?)\]\]/g, '[PRODUCT:$1](product:$1)')
    .replace(/\[\[BASKET:([\s\S]*?)\]\]/g, '[BASKET:$1](basket_link:$1)');
};
