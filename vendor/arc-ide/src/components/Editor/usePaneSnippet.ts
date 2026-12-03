import React, { useState, useCallback, useEffect } from 'react';
import { OVERLAY_PRIORITY, useDismissibleOverlay } from '../../services/ui/overlayRegistry';
import {
  ActiveCropDrag,
  CropRect,
  CropAnnotation,
  captureCropImage,
  dispatchSnippetToChat,
} from '../Common/SnippetCropOverlay';

export function usePaneSnippet(
  contentAreaRef: React.RefObject<HTMLDivElement | null>,
  tileLabel: string,
  paneId = 'default'
) {
  const [isSnipMode, setIsSnipMode] = useState(false);
  const [activeCrop, setActiveCrop] = useState<ActiveCropDrag | null>(null);
  const [persistedCrop, setPersistedCrop] = useState<CropRect | null>(null);

  useEffect(() => {
    if (!isSnipMode) {
      setActiveCrop(null);
      setPersistedCrop(null);
    }
  }, [isSnipMode]);

  useDismissibleOverlay(
    `pane-snip-${paneId}`,
    isSnipMode,
    () => {
      setIsSnipMode(false);
      setActiveCrop(null);
      setPersistedCrop(null);
    },
    OVERLAY_PRIORITY.POPOVER_MENU
  );

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (!isSnipMode || persistedCrop) return;
      const el = contentAreaRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const startX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const startY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));

      let currentDrag: ActiveCropDrag = {
        startX,
        startY,
        currentX: startX,
        currentY: startY,
        cardEl: el,
      };
      setActiveCrop(currentDrag);

      const onMove = (mv: MouseEvent) => {
        const cx = Math.max(0, Math.min(rect.width, mv.clientX - rect.left));
        const cy = Math.max(0, Math.min(rect.height, mv.clientY - rect.top));
        currentDrag = { ...currentDrag, currentX: cx, currentY: cy };
        setActiveCrop(currentDrag);
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        const x = Math.min(currentDrag.startX, currentDrag.currentX);
        const y = Math.min(currentDrag.startY, currentDrag.currentY);
        const w = Math.abs(currentDrag.currentX - currentDrag.startX);
        const h = Math.abs(currentDrag.currentY - currentDrag.startY);
        setActiveCrop(null);
        if (w >= 12 && h >= 12) {
          setPersistedCrop({ x, y, w, h, cardEl: el, label: tileLabel });
        }
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [isSnipMode, persistedCrop, contentAreaRef, tileLabel]
  );

  const handleCancelSnip = useCallback(() => {
    setPersistedCrop(null);
    setActiveCrop(null);
    setIsSnipMode(false);
  }, []);

  const handleTagSnippet = useCallback(
    async (annotations?: CropAnnotation[], customLabel?: string) => {
      if (!persistedCrop) return;
      const dataUrl = await captureCropImage(persistedCrop, annotations);
      if (dataUrl) {
        dispatchSnippetToChat({
          dataUrl,
          label: customLabel ? `${tileLabel} • ${customLabel}` : `${tileLabel} Snippet`,
          source: 'command-panel',
        });
      }
      setPersistedCrop(null);
      setActiveCrop(null);
      setIsSnipMode(false);
    },
    [persistedCrop, tileLabel]
  );

  const handleCopySnippet = useCallback(
    async (annotations?: CropAnnotation[]) => {
      if (!persistedCrop) return;
      const dataUrl = await captureCropImage(persistedCrop, annotations);
      if (!dataUrl || typeof navigator === 'undefined') return;
      try {
        if (navigator.clipboard && typeof (window as any).ClipboardItem !== 'undefined') {
          const blob = await (await fetch(dataUrl)).blob();
          await navigator.clipboard.write([new (window as any).ClipboardItem({ [blob.type]: blob })]);
        } else {
          await navigator.clipboard?.writeText(dataUrl);
        }
      } catch {}
    },
    [persistedCrop]
  );

  return {
    isSnipMode,
    setIsSnipMode,
    activeCrop,
    persistedCrop,
    setPersistedCrop,
    handleMouseDown,
    handleCancelSnip,
    handleTagSnippet,
    handleCopySnippet,
  };
}
