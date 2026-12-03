import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { InlineTooltip } from '../Common/InlineTooltip';
import type { CameraPreset } from './Mcad3DViewer';
import { createViewCubeEngine, ViewCubeEngineHandle } from './mcadViewCubeEngine';

export interface McadViewCubeProps {
  cubeSyncRef: React.MutableRefObject<((camera: THREE.Camera) => void) | null>;
  onSelectPreset: (preset: CameraPreset, direction?: [number, number, number]) => void;
  onOrbitByDelta?: (dxPx: number, dyPx: number) => void;
}

const CANVAS_SIZE_PX = 86;

/**
 * Floating True-3D WebGL Orientation ViewCube.
 * Synchronizes directly via Three.js camera.quaternion (zero Euler gimbal lock, zero CSS Y-flip issues).
 * Supports clicking all 26 faces/edges/corners and drag-to-orbit directly on the cube.
 */
export const McadViewCube: React.FC<McadViewCubeProps> = ({
  cubeSyncRef,
  onSelectPreset,
  onOrbitByDelta,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<ViewCubeEngineHandle | null>(null);
  const callbacksRef = useRef({ onSelectPreset, onOrbitByDelta });
  callbacksRef.current = { onSelectPreset, onOrbitByDelta };

  const [hoverLabel, setHoverLabel] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragStateRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
  } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = createViewCubeEngine(canvas, CANVAS_SIZE_PX);
    engineRef.current = engine;
    if (engine) {
      cubeSyncRef.current = engine.syncCamera;
    }

    return () => {
      cubeSyncRef.current = null;
      engine?.dispose();
      engineRef.current = null;
    };
  }, [cubeSyncRef]);

  const toNdc = (clientX: number, clientY: number): [number, number] | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    return [ndcX, ndcY];
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    dragStateRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (drag && drag.active) {
      const dx = e.clientX - drag.lastX;
      const dy = e.clientY - drag.lastY;
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {
        drag.moved = true;
        setIsDragging(true);
        setHoverLabel(null);
        engineRef.current?.updateHover(null, null);
      }
      if (drag.moved) {
        callbacksRef.current.onOrbitByDelta?.(dx, dy);
      }
      return;
    }

    const ndc = toNdc(e.clientX, e.clientY);
    if (!ndc || !engineRef.current) return;
    const hit = engineRef.current.updateHover(ndc[0], ndc[1]);
    setHoverLabel(hit?.label || null);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    dragStateRef.current = null;
    setIsDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}

    if (!drag || drag.moved) return;

    const ndc = toNdc(e.clientX, e.clientY);
    if (!ndc || !engineRef.current) return;
    const hit = engineRef.current.pickAt(ndc[0], ndc[1]);
    if (hit) {
      callbacksRef.current.onSelectPreset(hit.preset || 'iso', hit.direction);
    }
  };

  const handlePointerLeave = () => {
    if (!dragStateRef.current?.active) {
      engineRef.current?.updateHover(null, null);
      setHoverLabel(null);
    }
  };

  return (
    <div
      className="absolute top-3 right-3 z-20 flex flex-col items-end gap-1 pointer-events-auto select-none"
      aria-label="3D Orientation ViewCube"
    >
      {/* Top Row: Compact Home ISO Reset */}
      <div className="flex items-center gap-1.5">
        {hoverLabel && !isDragging && (
          <span
            className="px-2 py-0.5 rounded-md bg-card text-[10px] font-semibold tracking-wider text-text-primary pointer-events-none"
            style={{ boxShadow: '0 4px 12px rgba(0, 0, 0, 0.45)' }}
          >
            {hoverLabel}
          </span>
        )}
        <InlineTooltip label="Reset Isometric View" side="left">
          <button
            type="button"
            onClick={() => onSelectPreset('iso', [0.65, 0.72, 0.65])}
            className="w-6.5 h-6.5 rounded-lg bg-elevated hover:bg-[#2563EB] text-[#94A3B8] hover:text-white flex items-center justify-center transition-colors cursor-pointer shadow-md border-0"
          >
            <span className="material-symbols-outlined text-[14px]">home</span>
          </button>
        </InlineTooltip>
      </div>

      {/* Cardless Floating WebGL ViewCube */}
      <canvas
        ref={canvasRef}
        width={CANVAS_SIZE_PX}
        height={CANVAS_SIZE_PX}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerLeave}
        onPointerLeave={handlePointerLeave}
        style={{
          width: `${CANVAS_SIZE_PX}px`,
          height: `${CANVAS_SIZE_PX}px`,
          cursor: isDragging ? 'grabbing' : hoverLabel ? 'pointer' : 'grab',
          touchAction: 'none',
        }}
      />
    </div>
  );
};
