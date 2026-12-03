import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Cpu, RotateCcw, Sparkles, ChevronDown, ChevronUp } from 'lucide-react';
import { ChatMessage } from '@arc-ide/types';
import { useEcadStore } from '@arc-ide/stores/ecadStore';
import { mentionCircuitComponentToArc } from '@arc-ide/components/ecad/ecadMentionHelper';
import { resolveKicadCdnSymbolImage, type ResolvedSymbolImage } from '../services/kicadCdnSymbolRenderer';

interface SchematicCdnComponentsCardProps {
  message: ChatMessage;
}

interface ShowcaseComponentItem {
  reference: string;
  value: string;
  footprint: string;
  libId: string;
  pinCount: number;
}

interface GroupedShowcaseComponent {
  groupKey: string;
  displayValue: string;
  libId: string;
  footprint: string;
  refs: string[];
  items: ShowcaseComponentItem[];
  primary: ShowcaseComponentItem;
}

const SCHEMATIC_WRITE_TOOLS = [
  'ecad_create_schematic',
  'ecad_build_schematic_block',
  'ecad_apply_schematic_plan',
  'ecad_edit_schematic_sexpr',
  'ecad_lint_and_sync_kicad_json',
  'ecad_manage_component',
  'ecad_plan_schematic_sheet',
  'ecad_optimize_schematic_labels',
  'ecad_interactive_sch_edit',
  'ecad_render_schematic',
  'ecad_compile_schematic',
];

function isPhysicalRef(ref: string, value: string, libId: string): boolean {
  const r = ref.trim().toUpperCase();
  if (!r || r.startsWith('#PWR') || r.startsWith('#FLG') || r.startsWith('#SYM')) return false;
  if (value.trim().toUpperCase() === 'PWR_FLAG') return false;
  if (libId.toLowerCase().startsWith('power:')) return false;
  return true;
}

function refPrefix(ref: string): string {
  const m = ref.trim().match(/^([A-Za-z_]+)/);
  return (m?.[1] || ref).toUpperCase();
}

function naturalRefSort(a: ShowcaseComponentItem, b: ShowcaseComponentItem): number {
  const ma = a.reference.match(/^([A-Za-z_]+)(\d*)$/);
  const mb = b.reference.match(/^([A-Za-z_]+)(\d*)$/);
  if (ma && mb) {
    if (ma[1] !== mb[1]) return ma[1].localeCompare(mb[1]);
    return (parseInt(ma[2] || '0', 10) || 0) - (parseInt(mb[2] || '0', 10) || 0);
  }
  return a.reference.localeCompare(b.reference);
}

function didMessageWriteSchematic(message: ChatMessage): boolean {
  if (message.role !== 'model' || message.isStreaming || message.isError) return false;

  const checkToolName = (name?: string, args?: unknown): boolean => {
    if (!name) return false;
    const lower = name.toLowerCase();
    if (SCHEMATIC_WRITE_TOOLS.some((t) => lower.includes(t))) return true;
    if (lower.includes('write_file') || lower.includes('edit_file')) {
      const serialized = typeof args === 'string' ? args : JSON.stringify(args || '');
      if (serialized.includes('.kicad_sch')) return true;
    }
    return false;
  };

  if (Array.isArray(message.parts)) {
    for (const part of message.parts) {
      if (part?.type === 'tool_group' && Array.isArray(part.steps)) {
        for (const step of part.steps) {
          if (checkToolName(step?.tool || step?.title, step?.details)) {
            return true;
          }
        }
      }
    }
  }

  if (Array.isArray(message.toolCalls)) {
    for (const tc of message.toolCalls) {
      if (checkToolName(tc?.name || tc?.tool || tc?.function?.name, tc?.args || tc?.arguments)) {
        return true;
      }
    }
  }

  const txt = (message.text || '').toLowerCase();
  if (
    txt.includes('.kicad_sch') &&
    txt.includes('schematic') &&
    (txt.includes('created') ||
      txt.includes('built') ||
      txt.includes('generated') ||
      txt.includes('completed') ||
      txt.includes('placed'))
  ) {
    return true;
  }

  return false;
}

const ComponentGroupTile: React.FC<{
  group: GroupedShowcaseComponent;
  index: number;
  replaySeed: number;
  schPath?: string | null;
  selectedRef?: string | null;
  onSelect: (ref: string) => void;
  onAskArc: (item: ShowcaseComponentItem) => void;
}> = React.memo(({ group, index, replaySeed, schPath, selectedRef, onSelect, onAskArc }) => {
  const [resolved, setResolved] = useState<ResolvedSymbolImage | null>(null);
  const [activeRefIndex, setActiveRefIndex] = useState(0);

  const activeItem = group.items[activeRefIndex] || group.primary;
  const upperSel = selectedRef?.toUpperCase() || '';
  const isGroupSelected = Boolean(upperSel && group.refs.some((r) => r.toUpperCase() === upperSel));

  useEffect(() => {
    let active = true;
    void resolveKicadCdnSymbolImage(group.libId, group.primary.reference, schPath).then((img) => {
      if (active) setResolved(img);
    });
    return () => {
      active = false;
    };
  }, [group.libId, group.primary.reference, schPath]);

  const staggerDelay = Math.min(index * 0.045, 0.95);
  const refsSummary = group.refs.join(', ');

  const handleTileClick = () => {
    const nextIdx = isGroupSelected ? (activeRefIndex + 1) % group.items.length : 0;
    setActiveRefIndex(nextIdx);
    onSelect((group.items[nextIdx] || group.primary).reference);
  };

  return (
    <motion.div
      key={`${replaySeed}-${group.groupKey}`}
      initial={{ opacity: 0, y: -16, scale: 1.06 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{
        type: 'spring',
        stiffness: 340,
        damping: 25,
        mass: 0.72,
        delay: staggerDelay,
      }}
      onClick={handleTileClick}
      className={`group/tile relative rounded-[12px] p-2.5 cursor-pointer transition-colors overflow-hidden border-0 ${
        isGroupSelected
          ? 'bg-[#1D2738] shadow-[0_6px_18px_rgba(0,0,0,0.45)]'
          : 'bg-[#121824] hover:bg-[#192131]'
      }`}
    >
      {/* Top row: Value + Quantity badge (Ask Arc appears strictly on tile hover) */}
      <div className="flex items-center justify-between gap-1.5 mb-1.5 min-h-[18px]">
        <span
          className="text-[11.5px] font-semibold text-[#F8FAFC] truncate leading-tight"
          title={group.displayValue}
        >
          {group.displayValue}
        </span>

        <div className="relative flex items-center justify-end shrink-0">
          {group.refs.length > 1 && (
            <span className="group-hover/tile:opacity-0 transition-opacity px-1.5 py-0.5 rounded-[6px] bg-white/[0.07] text-[9.5px] font-mono font-semibold text-[#94A3B8]">
              ×{group.refs.length}
            </span>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onAskArc(activeItem);
            }}
            title={`Ask Arc about ${activeItem.reference} (${group.displayValue})`}
            className="opacity-0 pointer-events-none group-hover/tile:opacity-100 group-hover/tile:pointer-events-auto focus:opacity-100 focus:pointer-events-auto transition-opacity px-1.5 py-0.5 rounded-[6px] bg-[#222B3B] hover:bg-[#2B364A] text-[9.5px] font-medium text-[#E2E8F0] flex items-center gap-0.5 border-0 cursor-pointer"
          >
            <Sparkles className="w-2.5 h-2.5 text-sky-400" />
            <span>Ask Arc</span>
          </button>
        </div>
      </div>

      {/* KiCad Schematic Symbol Stage (Single symbol per grouped component type) */}
      <div className="relative h-[54px] w-full rounded-[9px] bg-[#0F131B] border-0 flex items-center justify-center overflow-hidden mb-1.5">
        {resolved ? (
          <img
            src={resolved.dataUrl}
            alt={group.displayValue}
            loading="lazy"
            className="max-h-[44px] max-w-[88%] object-contain transition-transform duration-200 group-hover/tile:scale-105 select-none"
          />
        ) : (
          <div className="w-6 h-6 rounded-md bg-white/[0.05] animate-pulse" />
        )}
      </div>

      {/* Grouped Designators (e.g. C1, C2, C3) — zero footprint clutter */}
      <div
        className="text-[10px] font-mono text-[#94A3B8] truncate leading-tight"
        title={refsSummary}
      >
        {refsSummary}
      </div>
    </motion.div>
  );
});

ComponentGroupTile.displayName = 'ComponentGroupTile';

export const SchematicCdnComponentsCard: React.FC<SchematicCdnComponentsCardProps> = React.memo(({ message }) => {
  const project = useEcadStore((s) => s.project);
  const netlist = useEcadStore((s) => s.netlist);
  const selectedRef = useEcadStore((s) => s.selectedRef);
  const activeTab = useEcadStore((s) => s.activeTab);
  const activeSheetIndex = useEcadStore((s) => s.activeSheetIndex);
  const pcb2dStack3d = useEcadStore((s) => s.pcb2dStack3d);
  const selectRef = useEcadStore((s) => s.selectRef);

  const [replaySeed, setReplaySeed] = useState(0);
  const [collapsed, setCollapsed] = useState(false);

  const shouldShow = useMemo(() => didMessageWriteSchematic(message), [message]);

  const components = useMemo<ShowcaseComponentItem[]>(() => {
    if (!shouldShow) return [];
    const byRef = new Map<string, ShowcaseComponentItem>();

    for (const c of netlist?.components || []) {
      if (!isPhysicalRef(c.reference, c.value, c.lib_id)) continue;
      const key = c.reference.toUpperCase();
      byRef.set(key, {
        reference: c.reference,
        value: c.value || '',
        footprint: c.footprint || '',
        libId: c.lib_id || '',
        pinCount: c.pins?.length || 0,
      });
    }

    for (const sym of project?.sch_symbols || []) {
      if (!isPhysicalRef(sym.reference, sym.value, sym.lib_id)) continue;
      const key = sym.reference.toUpperCase();
      if (!byRef.has(key)) {
        byRef.set(key, {
          reference: sym.reference,
          value: sym.value || '',
          footprint: '',
          libId: sym.lib_id || '',
          pinCount: 0,
        });
      }
    }

    for (const fp of project?.pcb_footprints || []) {
      if (!isPhysicalRef(fp.reference, fp.value, '')) continue;
      const key = fp.reference.toUpperCase();
      const existing = byRef.get(key);
      if (existing) {
        if (!existing.value && fp.value) existing.value = fp.value;
      } else {
        byRef.set(key, {
          reference: fp.reference,
          value: fp.value || '',
          footprint: '',
          libId: '',
          pinCount: 0,
        });
      }
    }

    return Array.from(byRef.values()).sort(naturalRefSort);
  }, [shouldShow, netlist, project]);

  const groupedComponents = useMemo<GroupedShowcaseComponent[]>(() => {
    if (components.length === 0) return [];
    const map = new Map<string, GroupedShowcaseComponent>();

    for (const item of components) {
      const prefix = refPrefix(item.reference);
      const rawVal = (item.value || item.libId.split(':').pop() || prefix).trim();
      const normKey = `${prefix}::${rawVal.toUpperCase()}::${(item.libId || '').toUpperCase()}`;
      const existing = map.get(normKey);
      if (existing) {
        existing.refs.push(item.reference);
        existing.items.push(item);
        if (!existing.libId && item.libId) existing.libId = item.libId;
        if (!existing.footprint && item.footprint) existing.footprint = item.footprint;
      } else {
        map.set(normKey, {
          groupKey: normKey,
          displayValue: rawVal,
          libId: item.libId,
          footprint: item.footprint,
          refs: [item.reference],
          items: [item],
          primary: item,
        });
      }
    }

    return Array.from(map.values());
  }, [components]);

  const handleSelect = useCallback(
    (ref: string) => {
      selectRef(ref);
    },
    [selectRef]
  );

  const handleAskArc = useCallback(
    (item: ShowcaseComponentItem) => {
      mentionCircuitComponentToArc({
        reference: item.reference,
        value: item.value,
        footprint: item.footprint,
        libId: item.libId,
        project,
        netlist,
        activeTab,
        activeSheetIndex,
        pcb2dStack3d,
      });
    },
    [project, netlist, activeTab, activeSheetIndex, pcb2dStack3d]
  );

  if (!shouldShow || groupedComponents.length === 0) return null;

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: 'easeOut' }}
      className="mt-3 rounded-[14px] overflow-hidden border-0 bg-[#161B24] shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
    >
      {/* Clean Header Bar */}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-[#1B2230] border-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-sky-500/15 flex items-center justify-center shrink-0">
            <Cpu className="w-3.5 h-3.5 text-sky-400" />
          </div>
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-[12.5px] font-semibold text-white whitespace-nowrap">
              Components
            </span>
            <span className="px-1.5 py-0.5 rounded-[7px] bg-white/[0.08] text-[#CBD5E1] text-[10px] font-mono font-semibold shrink-0">
              {components.length}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setReplaySeed((s) => s + 1)}
            title="Replay"
            className="flex items-center gap-1 px-2 py-1 rounded-[8px] bg-white/[0.05] hover:bg-white/[0.1] text-[10.5px] font-medium text-[#E2E8F0] transition-colors border-0 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Replay</span>
          </button>
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            aria-label={collapsed ? 'Expand components' : 'Collapse components'}
            className="w-7 h-7 rounded-[8px] bg-transparent hover:bg-white/[0.06] text-slate-400 hover:text-slate-100 flex items-center justify-center border-0 cursor-pointer transition-colors"
          >
            {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Grouped Component Grid */}
      <AnimatePresence initial={false}>
        {!collapsed && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="relative p-3 overflow-hidden"
          >
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-[340px] overflow-y-auto pr-0.5">
              {groupedComponents.map((group, idx) => (
                <ComponentGroupTile
                  key={group.groupKey}
                  group={group}
                  index={idx}
                  replaySeed={replaySeed}
                  schPath={project?.root_sch_path}
                  selectedRef={selectedRef}
                  onSelect={handleSelect}
                  onAskArc={handleAskArc}
                />
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.section>
  );
});

SchematicCdnComponentsCard.displayName = 'SchematicCdnComponentsCard';
