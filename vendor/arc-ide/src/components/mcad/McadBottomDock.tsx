import React, { useState, useRef, useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { GlidingDock, GlidingDockButton } from '../Common/GlidingDock';
import { NO_BOUNCE_TRANSITION, ZeroBouncePopover } from '../Common/SotaMotion';
import { WorkspaceBottomDock } from '../Common/WorkspaceBottomDock';
import { TaperedVolumeSlider } from '../ui/TaperedVolumeSlider';
import type { ClippingPlaneAxis, McadProjectionMode } from './Mcad3DViewer';
import type { McadDisplayMode } from './mcadMeshBatcher';
import type { Cad3dNavMode } from '../../utils/cad3dNavigation';

export interface McadBottomDockProps {
  navMode?: Cad3dNavMode;
  displayMode: McadDisplayMode;
  projectionMode?: McadProjectionMode;
  turntableActive?: boolean;
  showStage?: boolean;
  clippingAxis: ClippingPlaneAxis;
  clippingOffset: number;
  clippingInverted: boolean;
  clippingRange: { min: number; max: number };
  measureActive: boolean;
  hasMeasureResult: boolean;
  explodedPercent: number;
  explodeGuidesEnabled?: boolean;
  onChangeNavMode?: (mode: Cad3dNavMode) => void;
  onFitView?: () => void;
  onSnapToAgent?: () => void;
  onRunDrc?: () => void;
  drcLoading?: boolean;
  hasDrcErrors?: boolean;
  onChangeDisplayMode: (mode: McadDisplayMode) => void;
  onToggleProjection?: () => void;
  onToggleTurntable?: () => void;
  onToggleStage?: () => void;
  onChangeClippingAxis: (axis: ClippingPlaneAxis) => void;
  onChangeClippingOffset: (offset: number) => void;
  onToggleClippingInvert: () => void;
  onToggleMeasure: () => void;
  onClearMeasure: () => void;
  onChangeExploded: (pct: number) => void;
  onToggleExplodeGuides?: () => void;
  hasActiveViewOverrides?: boolean;
  onResetView?: () => void;
}

const DISPLAY_OPTIONS: Array<{ mode: McadDisplayMode; label: string; icon: string }> = [
  { mode: 'shaded-edges', label: 'Shaded Edges', icon: 'deployed_code' },
  { mode: 'shaded', label: 'Shaded', icon: 'circle' },
  { mode: 'translucent', label: 'Glass', icon: 'opacity' },
  { mode: 'xray', label: 'X‑Ray', icon: 'blur_on' },
  { mode: 'wireframe', label: 'Wireframe', icon: 'grid_4x4' },
];

export const McadBottomDock: React.FC<McadBottomDockProps> = ({
  navMode = 'rotate',
  displayMode,
  projectionMode = 'perspective',
  turntableActive = false,
  showStage = true,
  clippingAxis,
  clippingOffset,
  clippingInverted,
  clippingRange,
  measureActive,
  hasMeasureResult,
  explodedPercent,
  explodeGuidesEnabled = true,
  onChangeNavMode,
  onFitView,
  onSnapToAgent,
  onRunDrc,
  drcLoading = false,
  hasDrcErrors = false,
  onChangeDisplayMode,
  onToggleProjection,
  onToggleTurntable,
  onToggleStage,
  onChangeClippingAxis,
  onChangeClippingOffset,
  onToggleClippingInvert,
  onToggleMeasure,
  onClearMeasure,
  onChangeExploded,
  onToggleExplodeGuides,
  hasActiveViewOverrides = false,
  onResetView,
}) => {
  const [openPopover, setOpenPopover] = useState<'display' | 'section' | 'explode' | null>(null);
  const dockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: Event) => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setOpenPopover(null);
      }
    };
    document.addEventListener('pointerdown', handleOutside, true);
    document.addEventListener('mousedown', handleOutside, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true);
      document.removeEventListener('mousedown', handleOutside, true);
    };
  }, []);

  const currentDisplay = DISPLAY_OPTIONS.find((d) => d.mode === displayMode) || DISPLAY_OPTIONS[0]!;

  return (
    <WorkspaceBottomDock
      ref={dockRef}
      className="flex-col"
    >
      <AnimatePresence>
        {/* Style & Projection Popover */}
        {openPopover === 'display' && (
          <ZeroBouncePopover
            key="mcad-popover-display"
            direction="up"
            data-mcad-style-popover="true"
            className="bg-card rounded-xl p-1.5 flex flex-nowrap items-center gap-1 shadow-[0_14px_36px_rgba(0,0,0,0.55)] border-0 whitespace-nowrap min-w-max mb-0.5 select-none"
          >
            {DISPLAY_OPTIONS.map((opt) => {
              const active = displayMode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => {
                    onChangeDisplayMode(opt.mode);
                  }}
                  className={`relative h-8 px-3 rounded-lg inline-flex flex-nowrap items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer border-0 [word-break:keep-all] ${
                    active
                      ? 'text-white'
                      : 'text-text-secondary hover:text-text-primary hover:bg-elevated'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="mcad-display-pill"
                      transition={NO_BOUNCE_TRANSITION}
                      className="absolute inset-0 rounded-lg bg-[#2563EB] shadow-sm"
                    />
                  )}
                  <span className="relative z-10 material-symbols-outlined text-[15px] shrink-0 leading-none">{opt.icon}</span>
                  <span className="relative z-10 whitespace-nowrap shrink-0 leading-none [word-break:keep-all]">{opt.label}</span>
                </button>
              );
            })}

            {onToggleProjection && (
              <>
                <div className="h-4 w-px bg-white/[0.08] mx-0.5 shrink-0" />
                <button
                  type="button"
                  onClick={onToggleProjection}
                  title="Switch between Perspective (3D depth) and Orthographic (parallel CAD) camera projection (P)"
                  className={`h-8 px-2.5 rounded-lg inline-flex flex-nowrap items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer border-0 ${
                    projectionMode === 'orthographic'
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-text-secondary hover:text-text-primary hover:bg-elevated'
                  }`}
                >
                  <span className="material-symbols-outlined text-[15px] shrink-0 leading-none">architecture</span>
                  <span className="leading-none">{projectionMode === 'orthographic' ? 'Orthographic' : 'Perspective'}</span>
                </button>
              </>
            )}

            {onToggleTurntable && (
              <button
                type="button"
                onClick={onToggleTurntable}
                title="Toggle continuous 360° turntable rotation"
                className={`h-8 px-2.5 rounded-lg inline-flex flex-nowrap items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer border-0 ${
                  turntableActive
                    ? 'bg-[#2563EB] text-white shadow-sm'
                    : 'text-text-secondary hover:text-text-primary hover:bg-elevated'
                }`}
              >
                <span className="material-symbols-outlined text-[15px] shrink-0 leading-none">360</span>
                <span className="leading-none">Spin</span>
              </button>
            )}

            {onToggleStage && (
              <button
                type="button"
                onClick={onToggleStage}
                title={showStage ? 'Hide reference floor grid' : 'Show reference floor grid'}
                className={`h-8 px-2.5 rounded-lg inline-flex flex-nowrap items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer border-0 [word-break:keep-all] ${
                  showStage
                    ? 'bg-[#2563EB] text-white shadow-sm'
                    : 'text-text-secondary hover:text-text-primary hover:bg-elevated'
                }`}
              >
                <span className="material-symbols-outlined text-[15px] shrink-0 leading-none">
                  {showStage ? 'grid_on' : 'grid_off'}
                </span>
                <span className="leading-none">Grid</span>
              </button>
            )}
          </ZeroBouncePopover>
        )}

        {/* Section Cut Popover */}
        {openPopover === 'section' && (
          <ZeroBouncePopover
            key="mcad-popover-section"
            direction="up"
            className="bg-card rounded-xl p-1.5 px-3 flex items-center gap-2.5 text-xs shadow-[0_14px_36px_rgba(0,0,0,0.55)] border-0 mb-0.5"
          >
            <span className="text-text-secondary font-medium text-[11px]">Cut Plane</span>
            {(['none', 'x', 'y', 'z'] as ClippingPlaneAxis[]).map((axis) => {
              const active = clippingAxis === axis;
              return (
                <button
                  key={axis}
                  type="button"
                  onClick={() => onChangeClippingAxis(axis)}
                  className={`relative h-7 px-2 rounded-lg uppercase font-mono text-[11px] font-semibold transition-colors cursor-pointer border-0 ${
                    active
                      ? 'text-white'
                      : 'text-text-secondary hover:text-text-primary hover:bg-elevated'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="mcad-clip-axis-pill"
                      transition={NO_BOUNCE_TRANSITION}
                      className="absolute inset-0 rounded-lg bg-[#2563EB] shadow-sm"
                    />
                  )}
                  <span className="relative z-10">{axis === 'none' ? 'Off' : axis}</span>
                </button>
              );
            })}

            {clippingAxis !== 'none' && (
              <>
                <TaperedVolumeSlider
                  compact
                  showTicks={false}
                  showValuePill={false}
                  min={clippingRange.min}
                  max={clippingRange.max}
                  step={0.5}
                  value={clippingOffset}
                  onChange={onChangeClippingOffset}
                  formatValue={(v) => `${v.toFixed(1)}`}
                  ariaLabel="Cut Plane Offset"
                  className="w-28 mx-1"
                />
                <span className="text-[11px] font-mono text-white w-14 text-right tabular-nums">
                  {clippingOffset.toFixed(1)}mm
                </span>
                <button
                  type="button"
                  onClick={onToggleClippingInvert}
                  className={`h-7 px-2 rounded-lg text-xs font-medium transition-colors cursor-pointer border-0 ${
                    clippingInverted ? 'bg-amber-600 text-white' : 'text-[#94A3B8] hover:text-white hover:bg-elevated'
                  }`}
                >
                  Flip
                </button>
              </>
            )}
          </ZeroBouncePopover>
        )}

        {/* Explode Popover */}
        {openPopover === 'explode' && (
          <ZeroBouncePopover
            key="mcad-popover-explode"
            direction="up"
            className="bg-card rounded-xl p-1.5 px-3 flex items-center gap-2.5 text-xs shadow-[0_14px_36px_rgba(0,0,0,0.55)] border-0 mb-0.5"
          >
            <span className="text-text-secondary font-medium text-[11px]">Explode</span>
            <TaperedVolumeSlider
              compact
              showTicks={false}
              showValuePill={false}
              min={0}
              max={100}
              step={1}
              value={explodedPercent}
              onChange={onChangeExploded}
              formatValue={(v) => `${v}%`}
              ariaLabel="Explode Assembly Percentage"
              className="w-32"
            />
            <span className="text-[11px] font-mono text-white w-10 text-right tabular-nums">{explodedPercent}%</span>
            {onToggleExplodeGuides && (
              <button
                type="button"
                onClick={onToggleExplodeGuides}
                className={`h-7 px-2 rounded-lg text-xs font-medium cursor-pointer border-0 ${
                  explodeGuidesEnabled
                    ? 'bg-[#2563EB] text-white'
                    : 'text-text-secondary hover:text-text-primary hover:bg-elevated'
                }`}
              >
                Traces
              </button>
            )}
            {explodedPercent > 0 && (
              <button
                type="button"
                onClick={() => onChangeExploded(0)}
                className="h-7 px-2 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated text-xs cursor-pointer border-0"
              >
                Reset
              </button>
            )}
          </ZeroBouncePopover>
        )}
      </AnimatePresence>

      {/* Primary Floating Dock */}
      <GlidingDock
        dockId="mcad-bottom-dock"
        tooltipSide="top"
        className="text-xs text-[#E2E8F0]"
      >
        {onChangeNavMode && (
          <>
            <GlidingDockButton
              itemId="nav-mode"
              tooltip={
                navMode === 'pan'
                  ? 'Move Mode (Click to switch to Rotate)'
                  : 'Rotate Mode (Click to switch to Move)'
              }
              active={navMode === 'pan'}
              activeTone="blue"
              data-nav-mode-toggle={navMode}
              aria-label={navMode === 'pan' ? 'Move mode (click for Rotate)' : 'Rotate mode (click for Move)'}
              onClick={() => onChangeNavMode(navMode === 'rotate' ? 'pan' : 'rotate')}
              className={`h-8 px-2.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                navMode !== 'pan' ? 'bg-elevated text-text-primary' : ''
              }`}
            >
              <span className="material-symbols-outlined text-[16px] shrink-0">
                {navMode === 'pan' ? 'open_with' : '3d_rotation'}
              </span>
              <span className="whitespace-nowrap shrink-0 leading-none">
                {navMode === 'pan' ? 'Move' : 'Rotate'}
              </span>
            </GlidingDockButton>
            <div className="h-4 w-px bg-white/[0.08] mx-0.5 shrink-0" />
          </>
        )}

        {onFitView && (
          <GlidingDockButton
            itemId="fit-view"
            tooltip="Fit Isometric View (F)"
            onClick={onFitView}
            className="w-8 h-8"
          >
            <span className="material-symbols-outlined text-[16px]">center_focus_strong</span>
          </GlidingDockButton>
        )}

        <GlidingDockButton
          itemId="style"
          tooltip="Display Style"
          active={openPopover === 'display' || displayMode !== 'shaded-edges'}
          activeTone="blue"
          onClick={() => setOpenPopover(openPopover === 'display' ? null : 'display')}
          className="h-8 px-2.5 text-xs font-medium whitespace-nowrap shrink-0"
        >
          <span className="material-symbols-outlined text-[16px] shrink-0">{currentDisplay.icon}</span>
          <span className="whitespace-nowrap shrink-0 leading-none [word-break:keep-all]">
            {displayMode === 'translucent' ? 'Glass' : displayMode === 'xray'
              ? 'X\u2011Ray'
              : displayMode === 'wireframe'
                ? 'Wireframe'
                : 'Style'}
          </span>
        </GlidingDockButton>

        <GlidingDockButton
          itemId="section"
          tooltip="Section Plane Cut"
          active={clippingAxis !== 'none' || openPopover === 'section'}
          activeTone="blue"
          onClick={() => setOpenPopover(openPopover === 'section' ? null : 'section')}
          className={clippingAxis === 'none' ? 'w-8 h-8' : 'h-8 px-2.5 text-xs font-medium'}
        >
          <span className="material-symbols-outlined text-[16px]">content_cut</span>
          {clippingAxis !== 'none' && <span>Cut {clippingAxis.toUpperCase()}</span>}
        </GlidingDockButton>

        <GlidingDockButton
          itemId="measure"
          tooltip={measureActive ? 'Exit Measure (M)' : '3D Measure (M)'}
          active={measureActive}
          activeTone="cyan"
          onClick={onToggleMeasure}
          className="w-8 h-8"
        >
          <span className="material-symbols-outlined text-[16px]">straighten</span>
        </GlidingDockButton>

        {measureActive && hasMeasureResult && (
          <GlidingDockButton
            itemId="clear-measure"
            tooltip="Clear Measure"
            onClick={onClearMeasure}
            className="w-7 h-8"
          >
            <span className="material-symbols-outlined text-[15px]">backspace</span>
          </GlidingDockButton>
        )}

        <GlidingDockButton
          itemId="explode"
          tooltip="Exploded View"
          active={explodedPercent > 0 || openPopover === 'explode'}
          activeTone="blue"
          onClick={() => setOpenPopover(openPopover === 'explode' ? null : 'explode')}
          className={explodedPercent === 0 ? 'w-8 h-8' : 'h-8 px-2.5 text-xs font-medium'}
        >
          <span className="material-symbols-outlined text-[16px]">unfold_more</span>
          {explodedPercent > 0 && <span className="font-mono">{explodedPercent}%</span>}
        </GlidingDockButton>

        {onRunDrc && (
          <GlidingDockButton
            itemId="drc-check"
            tooltip="Run Engineering DRC (D)"
            active={Boolean(hasDrcErrors)}
            activeTone="rose"
            disabled={drcLoading}
            onClick={onRunDrc}
            className="w-8 h-8"
          >
            <span className={`material-symbols-outlined text-[16px] ${drcLoading ? 'animate-spin' : ''}`}>
              {drcLoading ? 'progress_activity' : 'verified'}
            </span>
          </GlidingDockButton>
        )}

        {onSnapToAgent && (
          <>
            <div className="h-4 w-px bg-white/[0.08] mx-0.5 shrink-0" />
            <GlidingDockButton
              itemId="snap-agent"
              tooltip="Send View to Agent Chat"
              onClick={onSnapToAgent}
              className="w-8 h-8 text-[#38BDF8] hover:text-white"
            >
              <span className="material-symbols-outlined text-[16px]">add_a_photo</span>
            </GlidingDockButton>
          </>
        )}

        {hasActiveViewOverrides && onResetView && (
          <>
            <div className="h-4 w-px bg-white/[0.08] mx-0.5 shrink-0" />
            <GlidingDockButton
              itemId="reset-view"
              tooltip="Reset View (Show All, Uncut, Unexplode)"
              onClick={() => {
                setOpenPopover(null);
                onResetView();
              }}
              className="h-8 px-2 text-xs font-medium text-[#CBD5E1] hover:text-white whitespace-nowrap shrink-0"
            >
              <span className="material-symbols-outlined text-[16px] shrink-0">restart_alt</span>
              <span className="whitespace-nowrap shrink-0 leading-none">Reset</span>
            </GlidingDockButton>
          </>
        )}
      </GlidingDock>
    </WorkspaceBottomDock>
  );
};
