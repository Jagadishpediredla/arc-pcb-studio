/**
 * SchematicCanvas.tsx — High-Performance Native SVG Schematic Renderer
 *
 * Implements the Circuit Drafter philosophy natively in React & SVG:
 * - Ultra-fast 0ms rendering from compact JSON specifications (CIR v1)
 * - Manhattan orthogonal wire routing with automatic junction dots
 * - Interactive Pan, Zoom, Component Selection, and Net Highlighting
 * - First-class Custom Circuit Blocks with configurable pins, anchors, and internal subcircuits
 * - Deterministic Schema Validation & Instant 1-Click "Ask AI to Fix" Auto-Healing
 * - 1-Click High-Res Image Download directly to the user's Downloads folder
 * - 1-Click Simulation Launch (CircuitJS1) & Professional KiCad (.kicad_sch) export
 * - 100% Solid Opaque Dark Theme (#12151D, #161B24) matching Universal UI Standards
 */

import React, { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { CompactCircuitIR, NormalizedComponent, SchematicModel } from './types';
import { parseCircuitIR } from './parser';
import { routeSchematicWires } from './router';
import { ComponentSymbol } from './symbols';
import { getCircuitJsLaunchUrl } from './circuitJsExporter';
import { exportToKiCadSchematic } from './kicadExporter';
import { arcToast } from '../../../utils/toast';
import { copyToClipboard } from '../../../utils/clipboard';
import { InlineTooltip } from '../../Common/InlineTooltip';

interface SchematicCanvasProps {
  spec: CompactCircuitIR | any;
  className?: string;
  height?: number | string;
  interactive?: boolean;
  allowFullscreen?: boolean;
  onTag?: () => void;
}

export const SchematicCanvas: React.FC<SchematicCanvasProps> = React.memo(({
  spec,
  className = '',
  height = 420,
  interactive = true,
  allowFullscreen = true,
  onTag,
}) => {
  // 1. Parse, Route and Validate Model
  const model: SchematicModel = useMemo(() => {
    const parsed = parseCircuitIR(spec);
    const { wires, junctions } = routeSchematicWires(parsed.nets);
    return {
      ...parsed,
      wires,
      junctions,
    };
  }, [spec]);

  // 2. Pan & Zoom State
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);

  // 3. Selection & Hover State
  const [selectedCompId, setSelectedCompId] = useState<string | null>(null);
  const [hoveredCompId, setHoveredCompId] = useState<string | null>(null);
  const [highlightedNetId, setHighlightedNetId] = useState<string | null>(null);
  const [showErcPanel, setShowErcPanel] = useState(false);
  const [subcircuitBlock, setSubcircuitBlock] = useState<NormalizedComponent | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasSurfaceRef = useRef<HTMLDivElement>(null);

  // Wheel Scroll & Zoom Handling:
  // - Non-passive wheel listener attached directly to the element allows e.preventDefault() cleanly
  // - Holding Ctrl / Meta allows pinch/wheel zoom
  // - Normal wheel scrolls the parent chat container smoothly without trapping the user
  useEffect(() => {
    const el = canvasSurfaceRef.current;
    if (!el || !interactive) return;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        const factor = e.deltaY < 0 ? 1.12 : 0.88;
        setZoom(z => Math.max(0.3, Math.min(6, z * factor)));
      } else {
        // Forward wheel scrolling to closest chat scroll container
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          const scrollContainer = el.closest('.chat-scroll-container, .overflow-y-auto') as HTMLElement | null;
          if (scrollContainer) {
            scrollContainer.scrollTop += e.deltaY;
          }
        }
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
    };
  }, [interactive]);

  // Mouse Drag to Pan
  const handleMouseDown = (e: React.MouseEvent) => {
    if (!interactive || e.button !== 0) return;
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

  const handleResetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSelectedCompId(null);
    setHighlightedNetId(null);
  };

  // Launch CircuitJS1 Simulation
  const handleSimulate = (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const url = getCircuitJsLaunchUrl(model);
      window.open(url, '_blank');
      arcToast.success('Opening CircuitJS1 transient simulation...');
    } catch (err: any) {
      arcToast.error(`Simulation failed: ${err.message || err}`);
    }
  };

  // Export KiCad .kicad_sch File
  const handleExportKiCad = (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const kicadSch = exportToKiCadSchematic(model);
      const blob = new Blob([kicadSch], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${(model.title || 'circuit').replace(/[^a-z0-9_-]/gi, '_').toLowerCase()}.kicad_sch`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      arcToast.success('Downloaded KiCad schematic (.kicad_sch)');
    } catch (err: any) {
      arcToast.error(`Export failed: ${err.message || err}`);
    }
  };

  // Download High-Resolution Image to Downloads Folder
  const handleDownloadImage = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!containerRef.current) return;
    try {
      const { toPng } = await import('html-to-image');
      const dataURL = await toPng(containerRef.current, {
        backgroundColor: (typeof window !== "undefined" ? window.getComputedStyle(document.documentElement).getPropertyValue("--bg-card").trim() : "") || '#12151D',
        pixelRatio: 2,
        skipFonts: true,
      });

      const base64Data = dataURL.replace(/^data:image\/png;base64,/, '');
      const binaryString = window.atob(base64Data);
      const len = binaryString.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }

      const { invoke } = await import('@tauri-apps/api/core');
      const homeDir = await invoke<string>('get_home_dir');
      const isWindows = homeDir.includes('\\') || homeDir.includes(':');
      const sep = isWindows ? '\\' : '/';
      const downloadsDir = `${homeDir}${sep}Downloads`;
      const cleanTitle = (model.title || 'circuit').replace(/[^a-z0-9_-]/gi, '_').toLowerCase();
      const fileName = `schematic-${cleanTitle}-${Date.now()}.png`;
      const fullPath = `${downloadsDir}${sep}${fileName}`;

      const { writeFileBinaryFast } = await import('../../../services/fs/binaryIpc');
      await writeFileBinaryFast(fullPath, bytes);
      arcToast.success('Schematic Downloaded', `Saved to: ${fullPath}`);
    } catch (err: any) {
      console.warn('[SchematicCanvas] Tauri write failed, falling back to browser download:', err);
      try {
        const { toPng } = await import('html-to-image');
        const dataURL = await toPng(containerRef.current, { backgroundColor: (typeof window !== "undefined" ? window.getComputedStyle(document.documentElement).getPropertyValue("--bg-card").trim() : "") || '#12151D', pixelRatio: 2, skipFonts: true });
        const cleanTitle = (model.title || 'circuit').replace(/[^a-z0-9_-]/gi, '_').toLowerCase();
        const a = document.createElement('a');
        a.href = dataURL;
        a.download = `schematic-${cleanTitle}-${Date.now()}.png`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        arcToast.success('Schematic Downloaded');
      } catch (fallbackErr: any) {
        arcToast.error('Download Failed', fallbackErr?.message || String(fallbackErr));
      }
    }
  }, [model.title]);

  // Copy SVG Graphic
  const handleCopySvg = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!containerRef.current) return;
    const svgEl = containerRef.current.querySelector('svg');
    if (!svgEl) return;
    const svgCode = svgEl.outerHTML;
    await copyToClipboard(svgCode);
    arcToast.success('Copied SVG code to clipboard');
  };

  // Tag Circuit Spec to Chat
  const handleTag = useCallback(() => {
    if (onTag) {
      onTag();
    } else {
      window.dispatchEvent(
        new CustomEvent('mention-to-ai', {
          detail: {
            type: 'circuit',
            content: JSON.stringify(spec, null, 2),
            label: model.title || 'Circuit Schematic',
            metadata: {
              source: 'chat',
              type: 'circuit',
              title: model.title,
              componentCount: model.components.length,
              netCount: model.nets.length,
            },
          },
        })
      );
      arcToast.success('Tagged circuit to chat');
    }
  }, [onTag, spec, model.title, model.components.length, model.nets.length]);

  // Copy Specification JSON
  const handleCopyJson = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    await copyToClipboard(JSON.stringify(spec, null, 2));
    setCopied(true);
    arcToast.success('Copied Circuit Spec JSON');
    setTimeout(() => setCopied(false), 2000);
  }, [spec]);

  // Dispatch Error to Chat Input / AI Steering
  const handleAlertAiToFix = useCallback(() => {
    const errorList = model.erc.errors.map(e => `- ${e.message}`).join('\n');
    const prompt = `The circuit schematic "${model.title}" has validation errors:\n${errorList}\n\nPlease regenerate or correct this circuit specification:\n\`\`\`json\n${JSON.stringify(spec, null, 2)}\n\`\`\``;

    window.dispatchEvent(
      new CustomEvent('mention-to-ai', {
        detail: {
          type: 'circuit_error',
          content: prompt,
          label: `Fix Circuit: ${model.title}`,
          metadata: {
            title: model.title,
            errors: model.erc.errors,
          },
        },
      })
    );

    // Populate active chat input textarea if found
    const chatInput = document.querySelector('textarea[data-chat-input="true"]') as HTMLTextAreaElement;
    if (chatInput) {
      chatInput.value = prompt;
      chatInput.dispatchEvent(new Event('input', { bubbles: true }));
      chatInput.focus();
    }

    arcToast.success('Error diagnostics populated in chat input');
  }, [model, spec]);

  // Active selected component data for inspection
  const activeComponent = useMemo(() => {
    if (!selectedCompId) return null;
    return model.components.find(c => c.id.toLowerCase() === selectedCompId.toLowerCase()) || null;
  }, [selectedCompId, model.components]);

  // Center coordinate calculation
  const viewBoxWidth = model.bounds.width + 120;
  const viewBoxHeight = model.bounds.height + 100;
  const centerX = model.bounds.minX - 60;
  const centerY = model.bounds.minY - 50;

  const canvasCard = (
    <div
      ref={containerRef}
      data-tauri-drag-region="none"
      className={`relative flex flex-col w-full rounded-2xl bg-panel shadow-[0_8px_32px_rgba(0,0,0,0.5)] border-0 overflow-hidden select-none ${
        isFullscreen ? 'flex-1 h-full' : className
      }`}
      style={{ height: isFullscreen ? '100%' : height }}
    >
      {/* 1. Single Unified Header Toolbar */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-card border-0 z-20 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="material-symbols-outlined text-[17px] text-sky-400">schema</span>
          <span className="text-[13px] font-semibold text-slate-100 tracking-tight truncate font-sans">
            {model.title || 'Schematic Diagram'}
          </span>
          <span className="text-[10px] font-mono text-text-secondary bg-elevated px-2 py-0.5 rounded-md">
            {model.components.length} parts · {model.nets.length} nets
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <InlineTooltip label="Tag in Chat" side="bottom">
            <button
              type="button"
              onClick={handleTag}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated transition-colors border-0 bg-transparent cursor-pointer"
              aria-label="Tag in Chat"
            >
              <span className="material-symbols-outlined text-[15px]">add_comment</span>
            </button>
          </InlineTooltip>

          <InlineTooltip label="Download PNG" side="bottom">
            <button
              type="button"
              onClick={handleDownloadImage}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated transition-colors border-0 bg-transparent cursor-pointer"
              aria-label="Download PNG"
            >
              <span className="material-symbols-outlined text-[15px]">download</span>
            </button>
          </InlineTooltip>

          {isFullscreen && (
            <InlineTooltip label="Close" side="bottom" align="right">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsFullscreen(false);
                }}
                className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated transition-colors border-0 bg-transparent cursor-pointer"
                aria-label="Close Fullscreen"
              >
                <span className="material-symbols-outlined text-[16px]">close</span>
              </button>
            </InlineTooltip>
          )}
        </div>
      </div>

      {/* Schema / ERC Error Diagnostic Alert Banner */}
      {model.erc.errors.length > 0 && (
        <div className="mx-3 mt-2 px-3 py-2 rounded-xl bg-[#26161B] border-0 flex items-center justify-between text-xs text-rose-300 z-20">
          <div className="flex items-center gap-2 min-w-0 mr-3">
            <span className="material-symbols-outlined text-[16px] text-rose-400 shrink-0">error</span>
            <span className="truncate">{model.erc.errors[0].message}</span>
          </div>
          <button
            type="button"
            onClick={handleAlertAiToFix}
            className="shrink-0 px-2.5 py-1 rounded-lg bg-[#3B1D26] hover:bg-[#4B2330] text-rose-200 text-[11px] font-medium border-0 cursor-pointer transition-all"
          >
            Ask AI to Fix
          </button>
        </div>
      )}

      {/* 2. Interactive SVG Schematic Surface */}
      <div
        ref={canvasSurfaceRef}
        className={`flex-1 w-full h-full relative overflow-hidden bg-panel select-none ${isDragging ? 'cursor-grabbing' : 'cursor-default'}`}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onDoubleClick={handleResetView}
      >
        <svg
          className="w-full h-full absolute inset-0 pointer-events-auto"
          viewBox={`${centerX} ${centerY} ${viewBoxWidth} ${viewBoxHeight}`}
        >
          {/* Subtle Grid Pattern */}
          <defs>
            <pattern id="schematicGrid" width="20" height="20" patternUnits="userSpaceOnUse">
              <circle cx="10" cy="10" r="0.8" fill="rgba(255, 255, 255, 0.05)" />
            </pattern>
          </defs>
          <rect
            x={centerX - 1000}
            y={centerY - 1000}
            width={viewBoxWidth + 2000}
            height={viewBoxHeight + 2000}
            fill="url(#schematicGrid)"
          />

          {/* Pan & Zoom Transform Group */}
          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {/* 1. Manhattan Wires */}
            <g className="wires-layer">
              {model.wires.map((wire) => {
                const isNetHighlighted = highlightedNetId === wire.netId;
                const strokeColor = isNetHighlighted ? '#38BDF8' : '#64748B';
                const strokeWidth = isNetHighlighted ? 2.4 : 1.6;

                return (
                  <line
                    key={wire.id}
                    x1={wire.from.x}
                    y1={wire.from.y}
                    x2={wire.to.x}
                    y2={wire.to.y}
                    stroke={strokeColor}
                    strokeWidth={strokeWidth}
                    strokeLinecap="round"
                    className="transition-colors duration-150 cursor-pointer hover:stroke-sky-400"
                    onClick={(e) => {
                      e.stopPropagation();
                      setHighlightedNetId(wire.netId === highlightedNetId ? null : wire.netId);
                    }}
                  />
                );
              })}
            </g>

            {/* 2. Automatic Junction Dots */}
            <g className="junctions-layer">
              {model.junctions.map((junc) => {
                const isNetHighlighted = highlightedNetId === junc.netId;
                return (
                  <circle
                    key={junc.id}
                    cx={junc.x}
                    cy={junc.y}
                    r={isNetHighlighted ? 3.8 : 3.0}
                    fill={isNetHighlighted ? '#38BDF8' : '#94A3B8'}
                    className="cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation();
                      setHighlightedNetId(junc.netId === highlightedNetId ? null : junc.netId);
                    }}
                  />
                );
              })}
            </g>

            {/* 3. Electronic Components */}
            <g className="components-layer">
              {model.components.map((comp) => {
                const isSelected = selectedCompId?.toLowerCase() === comp.id.toLowerCase();
                const isHovered = hoveredCompId?.toLowerCase() === comp.id.toLowerCase();

                return (
                  <g
                    key={comp.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedCompId(isSelected ? null : comp.id);
                    }}
                    onMouseEnter={() => setHoveredCompId(comp.id)}
                    onMouseLeave={() => setHoveredCompId(null)}
                  >
                    <ComponentSymbol
                      component={comp}
                      isSelected={isSelected}
                      isHovered={isHovered}
                    />
                  </g>
                );
              })}
            </g>
          </g>
        </svg>

        {/* 3. Viewport Zoom Controls Floating Bar */}
        <div className="absolute bottom-3 right-3 flex items-center gap-0.5 bg-card rounded-xl p-1 shadow-[0_8px_24px_rgba(0,0,0,0.45)] border-0 z-20">
          <InlineTooltip label="Zoom In" side="top">
            <button
              type="button"
              onClick={() => setZoom(z => Math.min(5, z * 1.2))}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated transition-colors border-0 bg-transparent cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">zoom_in</span>
            </button>
          </InlineTooltip>
          <InlineTooltip label="Zoom Out" side="top">
            <button
              type="button"
              onClick={() => setZoom(z => Math.max(0.3, z / 1.2))}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated transition-colors border-0 bg-transparent cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">zoom_out</span>
            </button>
          </InlineTooltip>
          <InlineTooltip label="Reset View" side="top">
            <button
              type="button"
              onClick={handleResetView}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated transition-colors border-0 bg-transparent cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">center_focus_strong</span>
            </button>
          </InlineTooltip>
        </div>

        {/* 4. Active Component Inspection Pill */}
        {activeComponent && (
          <div className="absolute top-3 left-3 px-3 py-2.5 rounded-xl bg-card/95 backdrop-blur-md shadow-xl border-0 z-20 flex flex-col gap-1 max-w-xs animate-in fade-in duration-150">
            <div className="flex items-center justify-between gap-4">
              <span className="text-[12px] font-bold text-white font-sans">{activeComponent.id}</span>
              <span className="text-[10px] font-mono text-sky-400 uppercase">{activeComponent.displayType}</span>
            </div>
            {activeComponent.value !== undefined && (
              <span className="text-[11px] text-slate-300 font-mono">
                Value: <span className="text-emerald-400 font-semibold">{activeComponent.value}{activeComponent.unit || ''}</span>
              </span>
            )}
            <div className="text-[10px] text-slate-400">
              Pins: <span className="text-slate-300 font-mono">{activeComponent.pins.map(p => p.name).join(', ')}</span>
            </div>
            {activeComponent.customBlock?.internalCircuit && (
              <button
                type="button"
                onClick={() => setSubcircuitBlock(activeComponent)}
                className="mt-1 flex items-center gap-1.5 px-2 py-1 rounded bg-blue-600/20 hover:bg-blue-600/30 text-sky-300 text-[10px] font-medium border-0 cursor-pointer transition-colors"
              >
                <span className="material-symbols-outlined text-[13px]">account_tree</span>
                <span>Inspect Subcircuit</span>
              </button>
            )}
          </div>
        )}

        {/* 5. Subcircuit Inspection Modal */}
        {subcircuitBlock && (
          <div className="absolute inset-0 bg-app z-40 flex flex-col p-4 animate-in fade-in duration-150">
            <div className="flex items-center justify-between pb-3 mb-2 border-0 shrink-0">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-sky-400">account_tree</span>
                <span className="text-[13px] font-bold text-white font-sans">
                  Subcircuit: {subcircuitBlock.displayType} ({subcircuitBlock.id})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSubcircuitBlock(null)}
                className="w-7 h-7 rounded-lg flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-elevated border-0 bg-transparent cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>
            <div className="flex-1 rounded-xl overflow-hidden bg-panel border-0">
              <SchematicCanvas
                spec={{
                  title: `${subcircuitBlock.displayType} Internal Schematic`,
                  c: subcircuitBlock.customBlock?.internalCircuit?.c || [],
                  n: subcircuitBlock.customBlock?.internalCircuit?.n || [],
                }}
                height="100%"
                interactive={true}
                allowFullscreen={false}
              />
            </div>
          </div>
        )}

        {/* 6. ERC Diagnostics Modal */}
        {showErcPanel && (
          <div className="absolute inset-x-3 top-3 max-h-[80%] overflow-y-auto custom-scrollbar p-4 rounded-xl bg-card shadow-2xl border-0 z-30 animate-in fade-in duration-150">
            <div className="flex items-center justify-between mb-3 pb-2 border-0">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[18px] text-sky-400">rule</span>
                <span className="text-[13px] font-bold text-white font-sans">Electrical Rule Check (ERC)</span>
              </div>
              <div className="flex items-center gap-2">
                {model.erc.errors.length > 0 && (
                  <button
                    type="button"
                    onClick={handleAlertAiToFix}
                    className="px-2.5 py-1 rounded bg-[#3B1D26] hover:bg-[#4B2330] text-rose-200 text-[11px] font-medium border-0 cursor-pointer"
                  >
                    Ask AI to Fix
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowErcPanel(false)}
                  className="w-6 h-6 rounded flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-elevated border-0 bg-transparent cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]">close</span>
                </button>
              </div>
            </div>

            {model.erc.issues.length === 0 ? (
              <div className="text-[12px] text-emerald-400 flex items-center gap-2 py-2">
                <span className="material-symbols-outlined text-[16px]">check_circle</span>
                All rules verified: No short circuits, floating pins, or voltage hazards found.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {model.erc.issues.map((issue, idx) => (
                  <div
                    key={idx}
                    className={`p-2.5 rounded-lg flex items-start gap-2.5 text-[11px] font-sans ${
                      issue.severity === 'error'
                        ? 'bg-[#26161B] text-rose-300'
                        : issue.severity === 'warning'
                        ? 'bg-[#2A2215] text-amber-300'
                        : 'bg-panel text-text-secondary'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[15px] shrink-0 mt-0.5">
                      {issue.severity === 'error' ? 'error' : issue.severity === 'warning' ? 'warning' : 'info'}
                    </span>
                    <div className="flex flex-col min-w-0">
                      <span className="font-semibold text-white/90">{issue.code}</span>
                      <span className="text-white/80 mt-0.5">{issue.message}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  if (isFullscreen && typeof document !== 'undefined') {
    return createPortal(
      <div
        data-tauri-drag-region="none"
        className="fixed inset-0 z-[9900] flex flex-col bg-app p-3 sm:p-4"
      >
        {canvasCard}
      </div>,
      document.body
    );
  }

  return canvasCard;
});

export default SchematicCanvas;
