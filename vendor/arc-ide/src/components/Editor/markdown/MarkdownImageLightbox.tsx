/**
 * MarkdownImageLightbox.tsx
 * Fullscreen high-performance image preview lightbox with zoom & pan controls.
 * Strictly compliant with Universal UI Standards: 100% solid opaque dark surfaces,
 * borderless cards, sleek elevation, zero text clutter.
 */

import React, { useEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { copyToClipboard } from '../../../utils/clipboard';
import { arcToast } from '../../../utils/toast';

interface MarkdownImageLightboxProps {
  src: string;
  alt: string;
  onClose: () => void;
}

export const MarkdownImageLightbox: React.FC<MarkdownImageLightboxProps> = ({
  src,
  alt,
  onClose,
}) => {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });

  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  useEffect(() => {
    zoomRef.current = zoom;
    panRef.current = pan;
  }, [zoom, pan]);

  // Reset zoom on src change
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [src]);

  // Escape key listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const backdropRef = useRef<HTMLDivElement>(null);

  // Native non-passive wheel zoom/pan handler (React onWheel is passive and forbids preventDefault)
  useEffect(() => {
    const el = backdropRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      if (e.ctrlKey) {
        const currentZoom = zoomRef.current;
        const factor = Math.exp(-e.deltaY * 0.01);
        const nextZoom = Math.max(0.2, Math.min(10, currentZoom * factor));
        setZoom(nextZoom);
      } else {
        setPan((prev) => ({
          x: prev.x - e.deltaX,
          y: prev.y - e.deltaY,
        }));
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    setIsDragging(true);
    setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging) return;
    setPan({
      x: e.clientX - dragStart.x,
      y: e.clientY - dragStart.y,
    });
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleReset = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      if (src.startsWith('data:image/')) {
        const res = await fetch(src);
        const blob = await res.blob();
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      } else {
        await copyToClipboard(src);
      }
      arcToast.success('Copied image');
    } catch {
      await copyToClipboard(src);
      arcToast.success('Copied path');
    }
  };

  const handleDownload = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      let fileName = 'image.png';
      try {
        const urlObj = new URL(src);
        const seg = urlObj.pathname.split('/').filter(Boolean).pop();
        if (seg) fileName = decodeURIComponent(seg);
      } catch {
        fileName = `image_${Date.now()}.png`;
      }
      if (!fileName.includes('.')) fileName += '.png';

      const res = await fetch(src);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      arcToast.success('Downloaded image');
    } catch {
      arcToast.error('Download failed');
    }
  };

  return createPortal(
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[99999] flex flex-col items-center justify-center bg-app/95 backdrop-blur-md select-none animate-in fade-in duration-200"
      onClick={onClose}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
    >
      {/* Top Header Bar */}
      <div
        className="absolute top-4 left-6 right-6 flex items-center justify-between z-30 pointer-events-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="text-[13px] font-medium tracking-tight text-text-secondary truncate max-w-md font-sans">
          {alt || 'Image Preview'}
        </span>
        <button
          onClick={onClose}
          className="w-8 h-8 rounded-xl flex items-center justify-center bg-card hover:bg-elevated text-text-secondary hover:text-text-primary transition-all border-0 shadow-lg cursor-pointer"
          title="Close (Esc)"
        >
          <span className="material-symbols-outlined text-[18px]">close</span>
        </button>
      </div>

      {/* Main Interactive Image Stage */}
      <div
        className="flex-1 w-full h-full flex items-center justify-center overflow-hidden cursor-grab active:cursor-grabbing"
        onMouseDown={handleMouseDown}
        onDoubleClick={handleReset}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transition: isDragging ? 'none' : 'transform 0.1s ease-out',
          }}
          className="max-w-[90vw] max-h-[85vh] object-contain shadow-panel-floating rounded-xl"
        />
      </div>

      {/* Floating Bottom Toolbar */}
      <div
        className="absolute bottom-6 flex items-center gap-2 px-3 py-1.5 rounded-xl bg-card shadow-popup z-30 pointer-events-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={() => setZoom((z) => Math.max(0.2, z - 0.25))}
          className="w-7 h-7 rounded-lg flex items-center justify-center text-icon-secondary hover:text-text-primary hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
          title="Zoom Out"
        >
          <span className="material-symbols-outlined text-[16px]">remove</span>
        </button>
        <span className="text-[11px] font-sans font-semibold text-text-primary min-w-[42px] text-center select-none">
          {Math.round(zoom * 100)}%
        </span>
        <button
          onClick={() => setZoom((z) => Math.min(10, z + 0.25))}
          className="w-7 h-7 rounded-lg flex items-center justify-center text-icon-secondary hover:text-text-primary hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
          title="Zoom In"
        >
          <span className="material-symbols-outlined text-[16px]">add</span>
        </button>
        <div className="w-[1px] h-3.5 bg-border-dim mx-0.5" />
        <button
          onClick={handleReset}
          className="px-2 h-7 rounded-lg text-[11px] font-sans font-medium text-icon-secondary hover:text-text-primary hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
          title="Reset View"
        >
          Reset
        </button>
        <button
          onClick={handleCopy}
          className="w-7 h-7 rounded-lg flex items-center justify-center text-icon-secondary hover:text-text-primary hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
          title="Copy"
        >
          <span className="material-symbols-outlined text-[15px]">content_copy</span>
        </button>
        <button
          onClick={handleDownload}
          className="w-7 h-7 rounded-lg flex items-center justify-center text-icon-secondary hover:text-text-primary hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
          title="Download Image"
        >
          <span className="material-symbols-outlined text-[15px]">download</span>
        </button>
      </div>
    </div>,
    document.body
  );
};

