import React, { useState, useRef } from 'react';
import { createPortal } from 'react-dom';

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
  cardEl: HTMLElement | HTMLCanvasElement;
  label?: string;
  backgroundColor?: string;
  pageNum?: number;
}

export interface ActiveCropDrag {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  cardEl: HTMLElement | HTMLCanvasElement;
}

export interface CropAnnotation {
  id: string;
  type: 'rect' | 'text';
  x: number;
  y: number;
  w?: number;
  h?: number;
  text?: string;
  color: string;
}

export interface SnippetCropOverlayProps {
  crop: CropRect;
  onUpdateCrop: (updated: CropRect) => void;
  onTagSnippet: (annotations?: CropAnnotation[], customLabel?: string) => void;
  onCopySnippet: (annotations?: CropAnnotation[]) => void;
  onClose: () => void;
  tagButtonLabel?: string;
}

function getElementRect(el: HTMLElement | HTMLCanvasElement): DOMRect {
  if (typeof el.getBoundingClientRect === 'function') {
    return el.getBoundingClientRect();
  }
  return {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: 800,
    height: 600,
    right: 800,
    bottom: 600,
    toJSON: () => ({}),
  } as DOMRect;
}

function drawSvgOrDomFallback(
  el: HTMLElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  bg: string
): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const rect = getElementRect(el);
      const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1;
      const scale = Math.max(2.5, Math.min(4, dpr * 2));
      const fullW = Math.max(1, Math.round(rect.width || 800));
      const fullH = Math.max(1, Math.round(rect.height || 600));
      const clone = el.cloneNode(true) as HTMLElement;
      clone.style.margin = '0';
      const serialized = new XMLSerializer().serializeToString(clone);
      const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${fullW * scale}" height="${fullH * scale}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${fullW}px;height:${fullH}px;transform:scale(${scale});transform-origin:0 0;background:${bg};color:#ffffff;font-family:sans-serif;">${serialized}</div></foreignObject></svg>`;
      const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        try {
          const out = document.createElement('canvas');
          out.width = Math.max(1, Math.round(sw * scale));
          out.height = Math.max(1, Math.round(sh * scale));
          const ctx = out.getContext('2d');
          if (!ctx) {
            URL.revokeObjectURL(url);
            resolve(null);
            return;
          }
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, out.width, out.height);
          ctx.drawImage(img, sx * scale, sy * scale, sw * scale, sh * scale, 0, 0, out.width, out.height);
          URL.revokeObjectURL(url);
          resolve(out.toDataURL('image/png'));
        } catch {
          URL.revokeObjectURL(url);
          resolve(null);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    } catch {
      resolve(null);
    }
  });
}

/**
 * Draws user markup annotations (bounding boxes, text tags) directly onto canvas before export/copy.
 */
export function drawAnnotationsOnCanvas(
  ctx: CanvasRenderingContext2D,
  annotations: CropAnnotation[],
  scaleX: number,
  scaleY: number
) {
  for (const ann of annotations) {
    ctx.save();
    if (ann.type === 'rect') {
      const rx = (ann.x || 0) * scaleX;
      const ry = (ann.y || 0) * scaleY;
      const rw = Math.max(10, (ann.w || 50) * scaleX);
      const rh = Math.max(10, (ann.h || 40) * scaleY);
      ctx.strokeStyle = ann.color || '#EF4444';
      ctx.lineWidth = Math.max(2, 2.5 * scaleX);
      ctx.fillStyle = `${ann.color || '#EF4444'}20`;
      ctx.beginPath();
      ctx.roundRect(rx, ry, rw, rh, 4 * scaleX);
      ctx.fill();
      ctx.stroke();
    } else if (ann.type === 'text' && ann.text) {
      const tx = (ann.x || 0) * scaleX;
      const ty = (ann.y || 0) * scaleY;
      const fontSize = Math.max(12, 13 * scaleX);
      ctx.font = `600 ${fontSize}px Inter, -apple-system, sans-serif`;
      const textMetrics = ctx.measureText(ann.text);
      const textW = textMetrics.width;
      const padX = 8 * scaleX;
      const padY = 4 * scaleY;
      const badgeH = fontSize + padY * 2;

      ctx.fillStyle = '#0B0F17';
      ctx.beginPath();
      ctx.roundRect(tx, ty, textW + padX * 2, badgeH, 4 * scaleX);
      ctx.fill();

      ctx.strokeStyle = ann.color || '#38BDF8';
      ctx.lineWidth = 1.5 * scaleX;
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.textBaseline = 'middle';
      ctx.fillText(ann.text, tx + padX, ty + badgeH / 2);
    }
    ctx.restore();
  }
}

/**
 * Captures and crops an image from a `<canvas>` or general DOM element container.
 * Uses direct GPU/2D canvas blitting when targeting canvases, or `html-to-image` + SVG fallback for HTML panes.
 */
export async function captureCropImage(
  crop: CropRect,
  annotations?: CropAnnotation[]
): Promise<string | null> {
  const { cardEl, x, y, w, h, backgroundColor = '#12151D' } = crop;
  if (!cardEl || w <= 0 || h <= 0) return null;

  const rect = getElementRect(cardEl);
  if (rect.width <= 0 || rect.height <= 0) return null;

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ecad-prepare-capture'));
  }

  const applyAnnotations = (outCanvas: HTMLCanvasElement, sX: number, sY: number) => {
    if (!annotations || annotations.length === 0) return;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return;
    drawAnnotationsOnCanvas(ctx, annotations, sX, sY);
  };

  // 1. Direct HTMLCanvasElement path (zero DOM rasterization overhead)
  if (typeof HTMLCanvasElement !== 'undefined' && cardEl instanceof HTMLCanvasElement) {
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1;
    const baseScaleX = cardEl.width > 0 ? cardEl.width / rect.width : 1;
    const baseScaleY = cardEl.height > 0 ? cardEl.height / rect.height : 1;
    const targetScale = Math.max(2, dpr);
    const upscaleFactor = baseScaleX < targetScale ? targetScale / baseScaleX : 1;

    const sx = Math.max(0, Math.min(Math.max(0, cardEl.width - 1), Math.round(x * baseScaleX)));
    const sy = Math.max(0, Math.min(Math.max(0, cardEl.height - 1), Math.round(y * baseScaleY)));
    const sw = Math.max(1, Math.min(Math.max(1, cardEl.width - sx), Math.round(w * baseScaleX)));
    const sh = Math.max(1, Math.min(Math.max(1, cardEl.height - sy), Math.round(h * baseScaleY)));

    const out = document.createElement('canvas');
    out.width = Math.round(sw * upscaleFactor);
    out.height = Math.round(sh * upscaleFactor);
    const ctx = out.getContext('2d');
    if (!ctx) return null;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, out.width, out.height);
    try {
      ctx.drawImage(cardEl, sx, sy, sw, sh, 0, 0, out.width, out.height);
      applyAnnotations(out, baseScaleX * upscaleFactor, baseScaleY * upscaleFactor);
      return out.toDataURL('image/png');
    } catch {
      return null;
    }
  }

  // 2. Check if container is hosting a full-bleed canvas (e.g. ECAD or Chart pane)
  const embeddedCanvases = Array.from(cardEl.querySelectorAll('canvas')).filter((c) => {
    const cr = getElementRect(c);
    return cr.width > rect.width * 0.65 && cr.height > rect.height * 0.65 && c.width > 0 && c.height > 0 && !c.closest('.hidden');
  });
  if (embeddedCanvases.length === 1) {
    const c = embeddedCanvases[0]!;
    const cr = getElementRect(c);
    const relX = x - (cr.left - rect.left);
    const relY = y - (cr.top - rect.top);
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1;
    const baseScaleX = c.width / Math.max(1, cr.width);
    const baseScaleY = c.height / Math.max(1, cr.height);
    const targetScale = Math.max(2, dpr);
    const upscaleFactor = baseScaleX < targetScale ? targetScale / baseScaleX : 1;

    const sx = Math.max(0, Math.min(Math.max(0, c.width - 1), Math.round(relX * baseScaleX)));
    const sy = Math.max(0, Math.min(Math.max(0, c.height - 1), Math.round(relY * baseScaleY)));
    const sw = Math.max(1, Math.min(Math.max(1, c.width - sx), Math.round(w * baseScaleX)));
    const sh = Math.max(1, Math.min(Math.max(1, c.height - sy), Math.round(h * baseScaleY)));
    const out = document.createElement('canvas');
    out.width = Math.round(sw * upscaleFactor);
    out.height = Math.round(sh * upscaleFactor);
    const ctx = out.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = backgroundColor;
      ctx.fillRect(0, 0, out.width, out.height);
      try {
        ctx.drawImage(c, sx, sy, sw, sh, 0, 0, out.width, out.height);
        applyAnnotations(out, baseScaleX * upscaleFactor, baseScaleY * upscaleFactor);
        return out.toDataURL('image/png');
      } catch {}
    }
  }

  // 3. Full HTML/DOM pane capture via html-to-image (Retina-grade supersampling)
  try {
    const htmlToImage = await import('html-to-image');
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1;
    // Guarantee crisp, ultra-high-definition capture (at least 2.5x to 4x supersampling)
    const targetPixelRatio = Math.max(2.5, Math.min(4, dpr * 2));
    const sourceCanvas = await htmlToImage.toCanvas(cardEl as HTMLElement, {
      backgroundColor,
      pixelRatio: targetPixelRatio,
      cacheBust: false,
    });
    if (sourceCanvas && sourceCanvas.width > 0 && sourceCanvas.height > 0) {
      const scaleX = sourceCanvas.width / rect.width;
      const scaleY = sourceCanvas.height / rect.height;
      const sx = Math.max(0, Math.min(sourceCanvas.width - 1, Math.round(x * scaleX)));
      const sy = Math.max(0, Math.min(sourceCanvas.height - 1, Math.round(y * scaleY)));
      const sw = Math.max(1, Math.min(sourceCanvas.width - sx, Math.round(w * scaleX)));
      const sh = Math.max(1, Math.min(sourceCanvas.height - sy, Math.round(h * scaleY)));
      const out = document.createElement('canvas');
      out.width = sw;
      out.height = sh;
      const ctx = out.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = backgroundColor;
        ctx.fillRect(0, 0, sw, sh);
        ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
        applyAnnotations(out, scaleX, scaleY);
        return out.toDataURL('image/png');
      }
    }
  } catch {
    // Fall through to foreignObject fallback
  }

  return await drawSvgOrDomFallback(cardEl as HTMLElement, x, y, w, h, backgroundColor);
}

/**
 * Dispatches user-captured snippet image directly into Chat input bar and exits pane fullscreen.
 */
export function dispatchSnippetToChat(params: {
  dataUrl: string;
  label?: string;
  source?: string;
  metadata?: Record<string, any>;
}): void {
  if (typeof window === 'undefined' || !params?.dataUrl) return;
  window.dispatchEvent(new CustomEvent('arc-open-chat'));
  setTimeout(() => {
    window.dispatchEvent(
      new CustomEvent('mention-to-ai', {
        detail: {
          type: 'image',
          content: params.dataUrl,
          label: params.label || 'Captured Snippet',
          metadata: {
            mimeType: 'image/png',
            source: params.source || 'pane-snippet',
            ...(params.metadata || {}),
          },
        },
      })
    );
  }, 10);
}

export const ActiveCropMarquee: React.FC<{ activeCrop: ActiveCropDrag }> = ({ activeCrop }) => {
  if (typeof document === 'undefined') return null;
  const rect = getElementRect(activeCrop.cardEl);
  const left = rect.left + Math.min(activeCrop.startX, activeCrop.currentX);
  const top = rect.top + Math.min(activeCrop.startY, activeCrop.currentY);
  const width = Math.abs(activeCrop.currentX - activeCrop.startX);
  const height = Math.abs(activeCrop.currentY - activeCrop.startY);

  return createPortal(
    <div
      className="fixed z-[99999] pointer-events-none rounded-xl bg-[#2563EB]/15"
      style={{
        left,
        top,
        width,
        height,
        border: '2px solid #38BDF8',
        boxShadow: '0 0 16px rgba(56, 189, 248, 0.45), 0 8px 24px rgba(0, 0, 0, 0.45)',
        boxSizing: 'border-box',
      }}
    />,
    document.body
  );
};

export const SnippetCropOverlay: React.FC<SnippetCropOverlayProps> = ({
  crop,
  onUpdateCrop,
  onTagSnippet,
  onCopySnippet,
  onClose,
  tagButtonLabel = 'Add to AI',
}) => {
  const [copied, setCopied] = useState(false);
  const [annotations, setAnnotations] = useState<CropAnnotation[]>([]);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);

  const dragModeRef = useRef<'move' | 'se' | null>(null);
  const dragOriginRef = useRef<{ mx: number; my: number; crop: CropRect } | null>(null);
  const dragAnnRef = useRef<{ id: string; startMx: number; startMy: number; origX: number; origY: number } | null>(null);

  // Keyboard shortcut: Escape cancels snip mode directly
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  if (typeof document === 'undefined') return null;
  const cardRect = getElementRect(crop.cardEl);
  const absLeft = cardRect.left + crop.x;
  const absTop = cardRect.top + crop.y;

  const startAdjust = (mode: 'move' | 'se', e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragModeRef.current = mode;
    dragOriginRef.current = { mx: e.clientX, my: e.clientY, crop: { ...crop } };

    const onMove = (mv: MouseEvent) => {
      if (!dragOriginRef.current || !dragModeRef.current) return;
      const dx = mv.clientX - dragOriginRef.current.mx;
      const dy = mv.clientY - dragOriginRef.current.my;
      const orig = dragOriginRef.current.crop;
      if (dragModeRef.current === 'move') {
        const nx = Math.max(0, Math.min(Math.max(0, cardRect.width - orig.w), orig.x + dx));
        const ny = Math.max(0, Math.min(Math.max(0, cardRect.height - orig.h), orig.y + dy));
        onUpdateCrop({ ...orig, x: nx, y: ny });
      } else {
        const nw = Math.max(24, Math.min(cardRect.width - orig.x, orig.w + dx));
        const nh = Math.max(24, Math.min(cardRect.height - orig.y, orig.h + dy));
        onUpdateCrop({ ...orig, w: nw, h: nh });
      }
    };

    const onUp = () => {
      dragModeRef.current = null;
      dragOriginRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startDragAnnotation = (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const ann = annotations.find((a) => a.id === id);
    if (!ann) return;
    dragAnnRef.current = {
      id,
      startMx: e.clientX,
      startMy: e.clientY,
      origX: ann.x,
      origY: ann.y,
    };

    const onMoveAnn = (mv: MouseEvent) => {
      if (!dragAnnRef.current) return;
      const dx = mv.clientX - dragAnnRef.current.startMx;
      const dy = mv.clientY - dragAnnRef.current.startMy;
      const curId = dragAnnRef.current.id;
      const nx = Math.max(0, Math.min(crop.w - 20, dragAnnRef.current.origX + dx));
      const ny = Math.max(0, Math.min(crop.h - 15, dragAnnRef.current.origY + dy));
      setAnnotations((prev) =>
        prev.map((a) => (a.id === curId ? { ...a, x: nx, y: ny } : a))
      );
    };

    const onUpAnn = () => {
      dragAnnRef.current = null;
      window.removeEventListener('mousemove', onMoveAnn);
      window.removeEventListener('mouseup', onUpAnn);
    };

    window.addEventListener('mousemove', onMoveAnn);
    window.addEventListener('mouseup', onUpAnn);
  };

  const handleAddBox = () => {
    const boxW = Math.max(36, Math.min(140, crop.w * 0.45));
    const boxH = Math.max(24, Math.min(90, crop.h * 0.45));
    const newAnn: CropAnnotation = {
      id: `ann-rect-${Date.now()}`,
      type: 'rect',
      x: Math.max(4, Math.round((crop.w - boxW) / 2)),
      y: Math.max(4, Math.round((crop.h - boxH) / 2)),
      w: boxW,
      h: boxH,
      color: '#EF4444',
    };
    setAnnotations((prev) => [...prev, newAnn]);
  };

  const handleAddText = () => {
    const id = `ann-text-${Date.now()}`;
    const newAnn: CropAnnotation = {
      id,
      type: 'text',
      x: Math.max(8, Math.round(crop.w * 0.1)),
      y: Math.max(8, Math.round(crop.h * 0.1)),
      text: 'Tag',
      color: '#38BDF8',
    };
    setAnnotations((prev) => [...prev, newAnn]);
    setEditingTextId(id);
  };

  const handleTag = () => {
    const primaryTag = annotations.find((a) => a.type === 'text')?.text;
    onTagSnippet(annotations, primaryTag);
  };

  const handleCopy = () => {
    onCopySnippet(annotations);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return createPortal(
    <div className="fixed inset-0 z-[99999] pointer-events-none select-none">
      {/* Outer Dark Scrim Backdrop dimming the outside area */}
      <div
        className="fixed bg-black/55 pointer-events-auto"
        style={{ left: 0, top: 0, width: '100%', height: Math.max(0, absTop) }}
        onClick={onClose}
      />
      <div
        className="fixed bg-black/55 pointer-events-auto"
        style={{ left: 0, top: absTop + crop.h, width: '100%', height: `calc(100vh - ${absTop + crop.h}px)` }}
        onClick={onClose}
      />
      <div
        className="fixed bg-black/55 pointer-events-auto"
        style={{ left: 0, top: absTop, width: Math.max(0, absLeft), height: crop.h }}
        onClick={onClose}
      />
      <div
        className="fixed bg-black/55 pointer-events-auto"
        style={{ left: absLeft + crop.w, top: absTop, width: `calc(100vw - ${absLeft + crop.w}px)`, height: crop.h }}
        onClick={onClose}
      />

      {/* Snipped Area: 100% crystal-clear inside with crisp visible cyan/blue border */}
      <div
        onMouseDown={(e) => startAdjust('move', e)}
        className="fixed pointer-events-auto cursor-move rounded-xl"
        style={{
          left: absLeft,
          top: absTop,
          width: crop.w,
          height: crop.h,
          backgroundColor: 'transparent',
          border: '2px solid #38BDF8',
          boxShadow: '0 0 16px rgba(56, 189, 248, 0.45), 0 16px 40px rgba(0, 0, 0, 0.7)',
          boxSizing: 'border-box',
          zIndex: 99999,
        }}
      >
        {/* Single resize ball handle on bottom-right */}
        <div
          onMouseDown={(e) => startAdjust('se', e)}
          className="absolute -right-1.5 -bottom-1.5 w-4 h-4 rounded-full bg-[#38BDF8] cursor-nwse-resize shadow-md flex items-center justify-center pointer-events-auto"
          title="Drag to resize crop"
        >
          <div className="w-1.5 h-1.5 rounded-full bg-white" />
        </div>

        {/* Drawn Annotations (Rectangles & Text Tags) */}
        {annotations.map((ann) => {
          if (ann.type === 'rect') {
            return (
              <div
                key={ann.id}
                onMouseDown={(e) => startDragAnnotation(ann.id, e)}
                className="absolute rounded group cursor-move select-none"
                style={{
                  left: ann.x,
                  top: ann.y,
                  width: ann.w,
                  height: ann.h,
                  border: `2px solid ${ann.color}`,
                  backgroundColor: `${ann.color}22`,
                }}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setAnnotations((prev) => prev.filter((a) => a.id !== ann.id));
                  }}
                  className="absolute -top-2.5 -right-2.5 w-4 h-4 rounded-full bg-[#EF4444] text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity border-0 cursor-pointer shadow-sm text-[11px] leading-none"
                  title="Remove box"
                >
                  ×
                </button>
              </div>
            );
          }
          if (ann.type === 'text') {
            return (
              <div
                key={ann.id}
                onMouseDown={(e) => startDragAnnotation(ann.id, e)}
                className="absolute group cursor-move select-none flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#0B0F17] shadow-lg"
                style={{
                  left: ann.x,
                  top: ann.y,
                  border: `1.5px solid ${ann.color}`,
                }}
              >
                {editingTextId === ann.id ? (
                  <input
                    type="text"
                    autoFocus
                    defaultValue={ann.text}
                    onBlur={(e) => {
                      const val = e.target.value.trim();
                      if (val) {
                        setAnnotations((prev) =>
                          prev.map((a) => (a.id === ann.id ? { ...a, text: val } : a))
                        );
                      } else {
                        setAnnotations((prev) => prev.filter((a) => a.id !== ann.id));
                      }
                      setEditingTextId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      } else if (e.key === 'Escape') {
                        setEditingTextId(null);
                      }
                    }}
                    className="bg-transparent text-white text-[11px] font-semibold outline-none w-24 border-0 p-0"
                  />
                ) : (
                  <span
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setEditingTextId(ann.id);
                    }}
                    className="text-white text-[11px] font-semibold cursor-text"
                    title="Double click to edit tag"
                  >
                    {ann.text}
                  </span>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setAnnotations((prev) => prev.filter((a) => a.id !== ann.id));
                  }}
                  className="w-3.5 h-3.5 rounded-full text-[#94A3B8] hover:text-white flex items-center justify-center border-0 cursor-pointer text-[11px] leading-none"
                  title="Remove tag"
                >
                  ×
                </button>
              </div>
            );
          }
          return null;
        })}
      </div>

      {/* Floating Borderless Action Bar: Minimal text, icons, useful tools */}
      <div
        className="fixed pointer-events-auto flex items-center gap-1.5 px-2 py-1.5 rounded-xl bg-[#12151D] shadow-[0_12px_36px_rgba(0,0,0,0.85)] border-0"
        style={{
          left: Math.max(12, Math.min(window.innerWidth - 300, absLeft)),
          top: Math.min(window.innerHeight - 56, absTop + crop.h + 10),
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Add to AI button */}
        <button
          type="button"
          onClick={handleTag}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[12px] font-semibold transition-colors cursor-pointer border-0"
        >
          <span className="material-symbols-outlined text-[15px]">auto_awesome</span>
          <span>{tagButtonLabel}</span>
        </button>

        <div className="w-[1px] h-4 bg-white/10 mx-0.5" />

        {/* Add Box Highlight tool (icon only) */}
        <button
          type="button"
          onClick={handleAddBox}
          title="Highlight box"
          className="w-7 h-7 flex items-center justify-center rounded-lg bg-[#1E2430] hover:bg-[#2A3446] text-[#E2E8F0] transition-colors cursor-pointer border-0"
        >
          <span className="material-symbols-outlined text-[16px]">crop_square</span>
        </button>

        {/* Add Text Tag tool (icon only) */}
        <button
          type="button"
          onClick={handleAddText}
          title="Text note"
          className="w-7 h-7 flex items-center justify-center rounded-lg bg-[#1E2430] hover:bg-[#2A3446] text-[#E2E8F0] transition-colors cursor-pointer border-0"
        >
          <span className="material-symbols-outlined text-[16px]">title</span>
        </button>

        <div className="w-[1px] h-4 bg-white/10 mx-0.5" />

        {/* Minimal Icon-Only Copy Button */}
        <button
          type="button"
          onClick={handleCopy}
          title={copied ? 'Copied image' : 'Copy image'}
          className={`w-7 h-7 flex items-center justify-center rounded-lg transition-colors cursor-pointer border-0 ${
            copied
              ? 'bg-emerald-600/30 text-emerald-400'
              : 'bg-[#1E2430] hover:bg-[#2A3446] text-[#E2E8F0]'
          }`}
        >
          <span className="material-symbols-outlined text-[15px]">
            {copied ? 'check' : 'content_copy'}
          </span>
        </button>

        {/* Direct Cancel Button */}
        <button
          type="button"
          onClick={onClose}
          title="Cancel snip"
          className="w-7 h-7 flex items-center justify-center rounded-lg bg-[#1E2430] hover:bg-[#EF4444] text-[#94A3B8] hover:text-white transition-colors cursor-pointer border-0"
        >
          <span className="material-symbols-outlined text-[16px]">close</span>
        </button>
      </div>
    </div>,
    document.body
  );
};
