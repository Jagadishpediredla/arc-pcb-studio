/**
 * Client-side DOM sanitizer for untrusted supplier HTML and rendered SVGs.
 * Uses native DOMParser with an explicit tag/attribute/protocol allowlist.
 */

const BLOCKED_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'meta',
  'base',
  'link',
  'form',
  'input',
  'textarea',
  'button',
  'select',
  'option',
  'noscript',
]);

const SAFE_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);

function isSafeAttributeUrl(value: string, allowDataImage: boolean): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('#') || trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  const normalized = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (
    normalized.startsWith('javascript:') ||
    normalized.startsWith('vbscript:') ||
    normalized.startsWith('data:text/html')
  ) {
    return false;
  }
  if (normalized.startsWith('data:')) {
    return (
      allowDataImage &&
      /^data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml);base64,/i.test(normalized)
    );
  }
  try {
    const parsed = new URL(trimmed, 'https://arc-ide.invalid');
    return SAFE_URL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

function sanitizeStyleText(cssText: string): string {
  return cssText
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/vbscript\s*:/gi, '');
}

function scrubElementTree(root: ParentNode, allowStyleTag: boolean): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  const toRemove: Element[] = [];

  let node = walker.nextNode() as Element | null;
  while (node) {
    const tag = node.tagName.toLowerCase();
    if (BLOCKED_TAGS.has(tag) || (!allowStyleTag && tag === 'style')) {
      toRemove.push(node);
      node = walker.nextNode() as Element | null;
      continue;
    }

    if (tag === 'style' && node.textContent) {
      node.textContent = sanitizeStyleText(node.textContent);
    }

    const attrs = Array.from(node.attributes);
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      const val = attr.value;

      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') {
        node.removeAttribute(attr.name);
        continue;
      }

      if (name === 'style') {
        const cleanedStyle = sanitizeStyleText(val);
        if (/url\s*\(\s*['"]?\s*(?:javascript|vbscript|data:text)/i.test(cleanedStyle)) {
          node.removeAttribute(attr.name);
        } else {
          node.setAttribute(attr.name, cleanedStyle);
        }
        continue;
      }

      if (name === 'href' || name === 'xlink:href' || name === 'src' || name === 'action') {
        const allowImgData = tag === 'img' || tag === 'image';
        if (!isSafeAttributeUrl(val, allowImgData)) {
          node.removeAttribute(attr.name);
          continue;
        }
      }
    }

    if (tag === 'a' && node.getAttribute('target') === '_blank') {
      node.setAttribute('rel', 'noopener noreferrer');
    }

    node = walker.nextNode() as Element | null;
  }

  for (const el of toRemove) {
    el.remove();
  }
}

export function sanitizeHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  if (typeof DOMParser === 'undefined') {
    return rawHtml
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s(?:href|src|action)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*'|\s*javascript:[^\s>]+)/gi, '')
      .replace(/<a\b([^>]*target="_blank"[^>]*)>/gi, (match, attrs) => {
        if (/rel\s*=\s*['"]?[^'"]*noopener/i.test(attrs)) return match;
        return `<a${attrs} rel="noopener noreferrer">`;
      });
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');
  scrubElementTree(doc.body, false);
  return doc.body.innerHTML;
}

export function sanitizeSvg(rawSvg: string): string {
  if (!rawSvg) return '';
  if (typeof DOMParser === 'undefined') {
    return rawSvg
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawSvg, 'image/svg+xml');
  if (doc.querySelector('parsererror')) {
    return sanitizeHtml(rawSvg);
  }
  scrubElementTree(doc.documentElement, true);
  return doc.documentElement.outerHTML;
}
