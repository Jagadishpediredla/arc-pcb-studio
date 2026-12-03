import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Cpu, RotateCcw, Sparkles, ChevronDown, ChevronUp, ExternalLink } from 'lucide-react';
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
    (txt.includes('schematic') && (txt.includes('created') || txt.includes('built') || txt.includes('generated') || txt.includes('completed') || txt.includes('placed')))
  ) {
    return true;
  }

  return false;
}

const ComponentTile: React.FC<{
  item: ShowcaseComponentItem;
  index: number;
  replaySeed: number;
  schPath?: string | null;
  isSelected: boolean;
  onSelect: (ref: string) => void;
  onAskArc: (item: ShowcaseComponentItem) => void;
}> = React.memo(({ item, index, replaySeed, schPath, isSelected, onSelect, onAskArc }) => {
  const [resolved, setResolved] = useState<ResolvedSymbolImage | null>(null);
  const [landed, setLanded] = useState(false);

  useEffect(() => {
    let active = true;
    void resolveKicadCdnSymbolImage(item.libId, item.reference, schPath).then((img) => {
      if (active) setResolved(img);
    });
    return () => {
      active = false;
    };
  }, [item.libId, item.reference, schPath]);

  const staggerDelay = Math.min(index * 0.055, 1.35);
  const shortFp = item.footprint ? item.footprint.split(':').pop() || item.footprint : '';
  const libLabel = item.libId ? item.libId.split(':')[0] : 'KiCad';

  return (
    <motion.div
      key={`${replaySeed}-${item.reference}`}
      initial={{ opacity: 0, y: -22, scale: 1.12, rotate: index % 2 === 0 ? -2.2 : 2.2 }}
      animate={{ opacity: 1, y: 0, scale: 1, rotate: 0 }}
      transition={{
        type: 'spring',
        stiffness: 340,
        damping: 24,
        mass: 0.72,
        delay: staggerDelay,
      }}
      onAnimationComplete={() => setLanded(true)}
      onClick={() => onSelect(item.reference)}
      className={`group relative rounded-xl p-2 cursor-pointer transition-colors overflow-hidden border ${
        isSelected
          ? 'bg-sky-500/15 border-sky-400/70 shadow-[0_0_16px_rgba(56,189,248,0.22)]'
          : 'bg-[#121824]/90 hover:bg-[#172030] border-white/[0.07] hover:border-sky-400/40'
      }`}
    >
      {/* Silkscreen placement lock-in pulse */}
      <motion.div
        key={`pulse-${replaySeed}-${item.reference}`}
        initial={{ opacity: 0.75, scale: 0.75 }}
        animate={{ opacity: 0, scale: 1.18 }}
        transition={{ duration: 0.52, delay: staggerDelay + 0.12, ease: 'easeOut' }}
        className="pointer-events-none absolute inset-0 rounded-xl border border-cyan-400/75"
      />

      {/* Corner registration marks like PCB pick-and-place fiducials */}
      <span className="pointer-events-none absolute top-1 left-1 w-1.5 h-1.5 border-t border-l border-cyan-400/40" />
      <span className="pointer-events-none absolute bottom-1 right-1 w-1.5 h-1.5 border-b border-r border-cyan-400/40" />

      {/* Top row: RefDes + Ask Arc hover button */}
      <div className="flex items-center justify-between gap-1 mb-1">
        <span className="text-[11px] font-mono font-semibold text-sky-300 tracking-tight truncate">
          {item.reference}
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onAskArc(item);
          }}
          title={`Tag ${item.reference} in Chat`}
          className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity px-1.5 py-0.5 rounded-md bg-sky-500/20 hover:bg-sky-500/35 text-[9.5px] font-semibold text-sky-200 flex items-center gap-0.5 border-0 cursor-pointer shrink-0"
        >
          <Sparkles className="w-2.5 h-2.5" />
          <span>Ask Arc</span>
        </button>
      </div>

      {/* KiCad CDN Schematic Symbol Image Stage */}
      <div className="relative h-[58px] w-full rounded-lg bg-[#0A0E16]/90 border border-white/[0.04] flex items-center justify-center overflow-hidden mb-1.5">
        {resolved ? (
          <img
            src={resolved.dataUrl}
            alt={`${item.reference} ${item.value || item.libId}`}
            loading="lazy"
            className="max-h-[48px] max-w-[90%] object-contain transition-transform duration-200 group-hover:scale-110 select-none"
          />
        ) : (
          <div className="w-6 h-6 rounded-md bg-sky-400/10 animate-pulse" />
        )}
        {resolved?.source === 'kicad-cdn' && landed && (
          <span
            title={resolved.cdnUrl || 'Fetched from KiCad CDN'}
            className="absolute bottom-1 right-1 text-[8px] font-mono uppercase tracking-wider px-1 py-[1px] rounded bg-emerald-500/15 text-emerald-300/90"
          >
            CDN
          </span>
        )}
      </div>

      {/* Bottom metadata: Value + Library/Footprint */}
      <div className="text-[10.5px] font-medium text-slate-100 truncate leading-tight" title={item.value}>
        {item.value || item.libId.split(':').pop() || 'Component'}
      </div>
      <div className="text-[9.5px] text-slate-400 truncate mt-0.5" title={shortFp || item.libId}>
        {shortFp || libLabel}
      </div>
    </motion.div>
  );
});

ComponentTile.displayName = 'ComponentTile';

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

  if (!shouldShow || components.length === 0) return null;

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, ease: 'easeOut' }}
      className="mt-3 rounded-2xl overflow-hidden border border-sky-400/20 bg-[#0B0F17] shadow-[0_8px_28px_rgba(0,0,0,0.4)]"
    >
      {/* Blueprint Header Bar */}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-[#101622] border-b border-white/[0.06]">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-sky-500/15 flex items-center justify-center shrink-0">
            <Cpu className="w-3.5 h-3.5 text-sky-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[12px] font-semibold text-slate-100 truncate">
                Schematic Component Placement
              </span>
              <span className="px-1.5 py-0.5 rounded-md bg-sky-500/15 text-sky-300 text-[10px] font-mono font-semibold shrink-0">
                {components.length} parts
              </span>
            </div>
            <div className="text-[10px] text-slate-400 flex items-center gap-1">
              <span>Live symbols via KiCad CDN</span>
              <ExternalLink className="w-2.5 h-2.5 opacity-60" />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setReplaySeed((s) => s + 1)}
            title="Replay component placement animation"
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white/[0.05] hover:bg-sky-500/20 text-[10.5px] font-medium text-slate-200 hover:text-sky-200 transition-colors border-0 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Replay</span>
          </button>
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            aria-label={collapsed ? 'Expand components' : 'Collapse components'}
            className="w-7 h-7 rounded-lg bg-transparent hover:bg-white/[0.06] text-slate-400 hover:text-slate-100 flex items-center justify-center border-0 cursor-pointer transition-colors"
          >
            {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Animated Silkscreen Grid Placement Stage */}
      <AnimatePresence initial={false}>
        {!collapsed && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="relative p-3 overflow-hidden"
            style={{
              backgroundImage:
                'radial-gradient(rgba(56, 189, 248, 0.14) 1px, transparent 1px)',
              backgroundSize: '16px 16px',
            }}
          >
            {/* Pick-and-place scanner sweep line on replay */}
            <motion.div
              key={`scan-${replaySeed}`}
              initial={{ top: '0%', opacity: 0.85 }}
              animate={{ top: '100%', opacity: 0 }}
              transition={{ duration: 0.9, ease: 'easeInOut' }}
              className="pointer-events-none absolute inset-x-0 h-[2px] bg-gradient-to-r from-transparent via-cyan-400 to-transparent z-10"
            />

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-[340px] overflow-y-auto pr-0.5">
              {components.map((item, idx) => (
                <ComponentTile
                  key={item.reference}
                  item={item}
                  index={idx}
                  replaySeed={replaySeed}
                  schPath={project?.root_sch_path}
                  isSelected={selectedRef?.toUpperCase() === item.reference.toUpperCase()}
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
