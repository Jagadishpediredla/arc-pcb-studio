/**
 * uiNavHighlight.ts — Visual Locator Spotlight & Floating Breadcrumb Badge
 *
 * Smoothly scrolls any discovered control into view and renders a borderless,
 * non-blocking spotlight highlight ring + location pill above the target control.
 */

const RING_ID = 'arc-ui-nav-spotlight-ring';
const BADGE_ID = 'arc-ui-nav-spotlight-badge';
let activeTimer: ReturnType<typeof setTimeout> | null = null;
let dismissAttached = false;

export function clearUiHighlight(): void {
  if (activeTimer) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
  if (typeof document === 'undefined') return;
  document.getElementById(RING_ID)?.remove();
  document.getElementById(BADGE_ID)?.remove();
}

function getViewportRect(el: HTMLElement): DOMRect | null {
  try {
    const rect = el.getBoundingClientRect();
    let offsetLeft = 0;
    let offsetTop = 0;
    let doc = el.ownerDocument;
    while (doc && doc !== document) {
      const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
      if (!frameEl) break;
      const frameRect = frameEl.getBoundingClientRect();
      offsetLeft += frameRect.left;
      offsetTop += frameRect.top;
      doc = frameEl.ownerDocument;
    }
    return {
      left: rect.left + offsetLeft,
      top: rect.top + offsetTop,
      right: rect.right + offsetLeft,
      bottom: rect.bottom + offsetTop,
      width: rect.width,
      height: rect.height,
      x: rect.left + offsetLeft,
      y: rect.top + offsetTop,
      toJSON: () => ({}),
    } as DOMRect;
  } catch {
    return null;
  }
}

export function highlightUiElement(
  el: HTMLElement,
  options: { location?: string; label?: string; durationMs?: number } = {}
): void {
  if (typeof document === 'undefined' || !el) return;

  try {
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    }
  } catch {}

  try {
    el.focus?.({ preventScroll: true } as FocusOptions);
  } catch {
    try {
      el.focus?.();
    } catch {}
  }

  clearUiHighlight();

  const rect = getViewportRect(el);
  if (!rect || (rect.width === 0 && rect.height === 0)) return;

  const pad = 4;
  const ring = document.createElement('div');
  ring.id = RING_ID;
  ring.setAttribute('data-arc-ui-spotlight', 'true');
  Object.assign(ring.style, {
    position: 'fixed',
    left: `${Math.max(2, Math.round(rect.left - pad))}px`,
    top: `${Math.max(2, Math.round(rect.top - pad))}px`,
    width: `${Math.max(12, Math.round(rect.width + pad * 2))}px`,
    height: `${Math.max(12, Math.round(rect.height + pad * 2))}px`,
    borderRadius: '10px',
    pointerEvents: 'none',
    zIndex: '2147483645',
    boxSizing: 'border-box',
    outline: '2px solid #2563EB',
    boxShadow: '0 0 0 4px rgba(37, 99, 235, 0.25), 0 8px 24px rgba(0, 0, 0, 0.45)',
    transition: 'all 180ms ease-out',
  });
  document.body.appendChild(ring);

  const badgeText = [options.location, options.label].filter(Boolean).join(' · ');
  if (badgeText) {
    const badge = document.createElement('div');
    badge.id = BADGE_ID;
    badge.setAttribute('data-arc-ui-spotlight', 'true');
    badge.textContent = badgeText.slice(0, 96);
    const placeBelow = rect.top < 38;
    Object.assign(badge.style, {
      position: 'fixed',
      left: `${Math.max(8, Math.min(window.innerWidth - 260, Math.round(rect.left)))}px`,
      top: placeBelow ? `${Math.round(rect.bottom + 8)}px` : `${Math.max(6, Math.round(rect.top - 30))}px`,
      padding: '4px 10px',
      borderRadius: '8px',
      backgroundColor: 'var(--bg-elevated, #161B24)',
      color: 'var(--text-main, #E2E8F0)',
      fontSize: '11px',
      fontWeight: '600',
      fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      letterSpacing: '0.01em',
      pointerEvents: 'none',
      zIndex: '2147483646',
      boxShadow: 'var(--shadow-popup, 0 6px 20px rgba(0, 0, 0, 0.35))',
      whiteSpace: 'nowrap',
      maxWidth: '320px',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    });
    document.body.appendChild(badge);
  }

  if (!dismissAttached && typeof window !== 'undefined') {
    dismissAttached = true;
    window.addEventListener('pointerdown', clearUiHighlight, { passive: true });
    window.addEventListener('keydown', clearUiHighlight, { passive: true });
  }

  const durationMs = Math.max(800, options.durationMs ?? 3200);
  activeTimer = setTimeout(clearUiHighlight, durationMs);
}
