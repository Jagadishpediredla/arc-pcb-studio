import React, { useMemo, useState } from 'react';
import type { McadPartMeta } from './mcadMeshBatcher';
import type { McadMeshMetrics } from './mcadMetricsService';
import type { ActiveEcadPcbSummary } from './mcadEcadBridge';
import { McadDrcTabPanel, type McadDrcReport } from './McadDrcTabPanel';
import { McadProjectTabPanel } from './McadProjectTabPanel';
import { mentionMcadPartToArc } from './mcadMentionHelper';

export interface McadInspectorSidePanelProps {
  parts: McadPartMeta[];
  selectedPartId: string | null;
  hiddenPartIds: Set<string>;
  modelUrl: string | null;
  assemblyDimensions: { x: number; y: number; z: number } | null;
  spotlightActive: boolean;
  metrics: McadMeshMetrics | null;
  metricsLoading: boolean;
  ecadSummary: ActiveEcadPcbSummary | null;
  onSelectPart: (part: McadPartMeta) => void;
  onFocusPart: (part: McadPartMeta) => void;
  onToggleSpotlight: (part?: McadPartMeta | null) => void;
  onToggleVisibility: (partId: string) => void;
  onShowAllParts: () => void;
  onRefreshMetrics: () => void;
  activeTab?: 'parts' | 'drc' | 'project';
  onChangeTab?: (tab: 'parts' | 'drc' | 'project') => void;
  drcReport?: McadDrcReport | null;
  drcLoading?: boolean;
  onRunDrc?: () => void;
  onSendFixesToAgent?: () => void;
  onDesignEnclosure: () => void;
  onClose?: () => void;
}

const TREE_CHUNK_SIZE = 120;

const ROLE_FILTERS: Array<{ id: string; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'enclosure', label: 'Shells' },
  { id: 'pcb', label: 'PCB' },
  { id: 'hardware', label: 'Hardware' },
];

export const McadInspectorSidePanel: React.FC<McadInspectorSidePanelProps> = ({
  parts,
  selectedPartId,
  hiddenPartIds,
  modelUrl,
  assemblyDimensions,
  spotlightActive,
  metrics,
  metricsLoading,
  ecadSummary,
  onSelectPart,
  onFocusPart,
  onToggleSpotlight,
  onToggleVisibility,
  onShowAllParts,
  onRefreshMetrics,
  activeTab = 'parts',
  onChangeTab,
  drcReport = null,
  drcLoading = false,
  onRunDrc,
  onSendFixesToAgent,
  onDesignEnclosure,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [visibleCap, setVisibleCap] = useState(TREE_CHUNK_SIZE);
  const [selectedMaterial, setSelectedMaterial] = useState('PLA');

  const effectiveRoleFilter = roleFilter === 'hidden' && hiddenPartIds.size === 0 ? 'all' : roleFilter;

  const filteredParts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return parts.filter((p) => {
      if (effectiveRoleFilter === 'hidden' && !hiddenPartIds.has(p.id)) return false;
      if (effectiveRoleFilter === 'enclosure' && !p.isTopShell && !p.isBottomShell) return false;
      if (effectiveRoleFilter === 'pcb' && !p.isPcb && p.role !== 'Component') return false;
      if (effectiveRoleFilter === 'hardware' && p.role !== 'Fastener / Standoff') return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.role.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [parts, query, effectiveRoleFilter, hiddenPartIds]);

  const renderedParts = useMemo(
    () => filteredParts.slice(0, visibleCap),
    [filteredParts, visibleCap]
  );

  const selectedWeight = useMemo(() => {
    if (!metrics?.material_weights?.length) return null;
    return (
      metrics.material_weights.find((m) => m.material === selectedMaterial) ||
      metrics.material_weights[0] ||
      null
    );
  }, [metrics, selectedMaterial]);

  const selectedPart = useMemo(
    () => (selectedPartId ? parts.find((p) => p.id === selectedPartId) || null : null),
    [parts, selectedPartId]
  );

  return (
    <aside
      className="w-[304px] shrink-0 h-full bg-card flex flex-col select-none z-20 border-0"
      style={{ boxShadow: '-8px 0 28px rgba(0, 0, 0, 0.45)' }}
    >
      {/* Top Bar — Clean Main Heading, dynamic unbracketed count & Show All */}
      <div className="h-10 px-3 flex items-center justify-between bg-panel shrink-0">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-[16px] text-sky-400">account_tree</span>
          <span className="text-[12px] font-semibold text-white">Assembly</span>
          <span className="text-[11px] font-mono text-text-secondary">{filteredParts.length}</span>
        </div>
        <div className="flex items-center gap-1.5">
          {hiddenPartIds.size > 0 && (
            <button
              type="button"
              onClick={onShowAllParts}
              className="h-6 px-2 rounded-md bg-elevated hover:bg-[#262E3D] text-[10px] font-medium text-[#CBD5E1] hover:text-white cursor-pointer border-0"
            >
              Show All
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Close Inspector"
              className="w-6 h-6 rounded-md bg-transparent hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center cursor-pointer border-0"
            >
              <span className="material-symbols-outlined text-[15px]">close</span>
            </button>
          )}
        </div>
      </div>

      {/* Clean 3-Tab Switcher: Project | Parts | DRC */}
      <div className="px-2.5 pb-2 bg-panel flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => onChangeTab?.('project')}
          className={`flex-1 h-7 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer border-0 transition-colors ${
            activeTab === 'project' ? 'bg-primary text-on-primary' : 'bg-card text-text-secondary hover:text-text-primary'
          }`}
        >
          <span className="material-symbols-outlined text-[14px]">inventory_2</span>
          <span>Project</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeTab?.('parts')}
          className={`flex-1 h-7 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer border-0 transition-colors ${
            activeTab === 'parts' ? 'bg-primary text-on-primary' : 'bg-card text-text-secondary hover:text-text-primary'
          }`}
        >
          <span className="material-symbols-outlined text-[14px]">account_tree</span>
          <span>Parts ({parts.length})</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeTab?.('drc')}
          className={`flex-1 h-7 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer border-0 transition-colors ${
            activeTab === 'drc' ? 'bg-primary text-on-primary' : 'bg-card text-text-secondary hover:text-text-primary'
          }`}
        >
          <span className="material-symbols-outlined text-[14px]">verified</span>
          <span>
            DRC & Mass
            {drcReport && (drcReport.error_count ?? 0) > 0 ? ` (${drcReport.error_count})` : ''}
          </span>
        </button>
      </div>

      {activeTab === 'project' ? (
        <McadProjectTabPanel
          ecadSummary={ecadSummary}
          onDesignEnclosure={onDesignEnclosure}
        />
      ) : activeTab === 'drc' ? (
        <McadDrcTabPanel
          drcReport={drcReport}
          drcLoading={drcLoading}
          metrics={metrics}
          assemblyDimensions={assemblyDimensions}
          onRunDrc={() => onRunDrc?.()}
          onSendFixesToAgent={() => onSendFixesToAgent?.()}
        />
      ) : (
      <>
      {/* Filter and Search Bar (Top) */}
      <div className="p-2.5 bg-panel flex flex-col gap-2 shrink-0">
        <div className="relative">
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setVisibleCap(TREE_CHUNK_SIZE);
            }}
            placeholder="Filter components..."
            className="w-full h-7 pl-7 pr-7 rounded-lg bg-card text-[11px] text-text-primary placeholder-[#64748B] focus:outline-none border-0"
          />
          <span className="material-symbols-outlined absolute left-2 top-1.5 text-[14px] text-text-secondary">
            search
          </span>
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2 top-1.5 text-text-secondary hover:text-white cursor-pointer border-0 bg-transparent"
            >
              <span className="material-symbols-outlined text-[13px]">close</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {ROLE_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => {
                setRoleFilter(f.id);
                setVisibleCap(TREE_CHUNK_SIZE);
              }}
              className={`h-6 px-2 rounded-md text-[10px] font-medium cursor-pointer border-0 ${
                effectiveRoleFilter === f.id
                  ? 'bg-[#2563EB] text-white'
                  : 'bg-elevated text-text-secondary hover:text-text-primary'
              }`}
            >
              {f.label}
            </button>
          ))}
          {hiddenPartIds.size > 0 && (
            <button
              type="button"
              onClick={() => {
                setRoleFilter(effectiveRoleFilter === 'hidden' ? 'all' : 'hidden');
                setVisibleCap(TREE_CHUNK_SIZE);
              }}
              className={`h-6 px-2 rounded-md text-[10px] font-medium cursor-pointer border-0 flex items-center gap-1 ${
                effectiveRoleFilter === 'hidden'
                  ? 'bg-amber-600 text-white'
                  : 'bg-elevated text-amber-400 hover:text-amber-300'
              }`}
            >
              <span>Hidden ({hiddenPartIds.size})</span>
            </button>
          )}
        </div>
      </div>

      {/* Virtualized / Chunked Part Tree for Assemblies */}
      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-1">
        {renderedParts.map((part) => {
          const isSelected = part.id === selectedPartId;
          const isHidden = hiddenPartIds.has(part.id);
          return (
            <div
              key={part.id}
              onClick={() => onSelectPart(part)}
              onDoubleClick={() => onFocusPart(part)}
              className={`group rounded-lg px-2.5 h-8 flex items-center justify-between gap-1.5 cursor-pointer transition-colors ${
                isSelected
                  ? 'bg-elevated text-text-primary'
                  : 'bg-panel text-text-secondary hover:bg-elevated'
              }`}
            >
              <div className="min-w-0 flex-1 flex items-center">
                <div
                  className={`text-[11px] font-medium truncate ${
                    isHidden ? 'opacity-50 line-through text-text-secondary' : ''
                  }`}
                >
                  {part.name}
                </div>
              </div>

              {/* Action buttons: permanently visible when hidden so user immediately sees & restores hidden parts */}
              <div
                data-part-actions="true"
                className={`flex items-center gap-0.5 shrink-0 transition-opacity duration-150 ${
                  isHidden
                    ? 'opacity-100 pointer-events-auto'
                    : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto'
                }`}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleVisibility(part.id);
                  }}
                  title={isHidden ? 'Show Part' : 'Hide Part'}
                  className={`w-6 h-6 rounded-md flex items-center justify-center cursor-pointer border-0 ${
                    isHidden
                      ? 'text-amber-400 hover:text-white hover:bg-[#2563EB] bg-transparent'
                      : 'text-[#64748B] hover:text-white hover:bg-[#262E3D] bg-transparent'
                  }`}
                >
                  <span className="material-symbols-outlined text-[13px]">
                    {isHidden ? 'visibility_off' : 'visibility'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    mentionMcadPartToArc({ part, modelUrl, assemblyDimensions });
                  }}
                  title="Mention to Arc"
                  className="w-6 h-6 rounded-md bg-transparent text-[#64748B] hover:text-sky-400 hover:bg-[#262E3D] flex items-center justify-center cursor-pointer border-0"
                >
                  <span className="material-symbols-outlined text-[13px]">alternate_email</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSpotlight(part);
                  }}
                  title="Isolate Spotlight"
                  className={`w-6 h-6 rounded-md flex items-center justify-center cursor-pointer border-0 ${
                    isSelected && spotlightActive
                      ? 'bg-[#2563EB] text-white'
                      : 'bg-transparent text-[#64748B] hover:text-white hover:bg-[#262E3D]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[13px]">center_focus_strong</span>
                </button>
              </div>
            </div>
          );
        })}

        {filteredParts.length > renderedParts.length && (
          <button
            type="button"
            onClick={() => setVisibleCap((c) => c + TREE_CHUNK_SIZE)}
            className="w-full h-7 rounded-lg bg-elevated hover:bg-[#262E3D] text-[11px] font-medium text-[#CBD5E1] cursor-pointer border-0 mt-1"
          >
            Show +{Math.min(TREE_CHUNK_SIZE, filteredParts.length - renderedParts.length)} of{' '}
            {filteredParts.length - renderedParts.length}
          </button>
        )}

        {filteredParts.length === 0 && (
          <div className="py-8 text-center text-[11px] text-text-secondary">No matching parts</div>
        )}
      </div>

      {/* Bottom Information Panel — Shown ONLY when a component is selected */}
      {selectedPart && (
        <div
          data-selected-part-info="true"
          className="p-2.5 flex flex-col gap-2 bg-panel shrink-0"
        >
          <div className="bg-card rounded-xl p-2.5 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[#E2E8F0] truncate">
                {selectedPart.name}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {metrics && (
                  <span
                    className={`text-[9px] font-semibold px-1.5 py-0.5 rounded ${
                      metrics.is_watertight
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-amber-500/20 text-amber-300'
                    }`}
                  >
                    {metrics.is_watertight ? 'Watertight' : 'Non-manifold'}
                  </span>
                )}
                <button
                  type="button"
                  onClick={onRefreshMetrics}
                  title="Refresh Mesh Analysis"
                  className="w-5 h-5 rounded hover:bg-[#262E3D] text-[#94A3B8] hover:text-white flex items-center justify-center cursor-pointer border-0 bg-transparent"
                >
                  <span className={`material-symbols-outlined text-[13px] ${metricsLoading ? 'animate-spin' : ''}`}>
                    refresh
                  </span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5 text-[10px]">
              <div className="bg-panel rounded-lg px-2 py-1.5">
                <div className="text-text-secondary text-[9px]">Volume</div>
                <div className="text-white font-mono font-semibold">
                  {metrics ? `${(metrics.volume_mm3 / 1000).toFixed(2)} cm³` : '—'}
                </div>
              </div>
              <div className="bg-panel rounded-lg px-2 py-1.5">
                <div className="text-text-secondary text-[9px]">Area</div>
                <div className="text-white font-mono font-semibold">
                  {metrics ? `${(metrics.surface_area_mm2 / 100).toFixed(1)} cm²` : '—'}
                </div>
              </div>
              <div className="bg-panel rounded-lg px-2 py-1.5">
                <div className="text-text-secondary text-[9px]">{selectedMaterial}</div>
                <div className="text-sky-400 font-mono font-semibold">
                  {selectedWeight ? `${selectedWeight.mass_g.toFixed(1)} g` : '—'}
                </div>
              </div>
            </div>

            {metrics?.material_weights && metrics.material_weights.length > 0 && (
              <div className="flex items-center gap-1 pt-0.5 overflow-x-auto no-scrollbar">
                {metrics.material_weights.map((m) => (
                  <button
                    key={m.material}
                    type="button"
                    onClick={() => setSelectedMaterial(m.material)}
                    className={`h-5 px-1.5 rounded text-[9px] font-mono cursor-pointer border-0 shrink-0 ${
                      selectedMaterial === m.material
                        ? 'bg-[#2563EB] text-white'
                        : 'bg-panel text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {m.material}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      </>
      )}
    </aside>
  );
};
