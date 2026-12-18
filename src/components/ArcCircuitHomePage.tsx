import React, { useCallback, useRef, useState } from 'react';
import { ArrowRight, Cpu, FolderOpen, Layers, Loader2, Plus } from 'lucide-react';
import arcWordmark from '@arc-ide/assets/arc_wordmark.png';
import { ChatInputArea } from '@arc-ide/components/Chat/ChatInputArea';
import { useModelStore } from '@arc-ide/store/ModelStore';
import type { ContentBlock } from '@arc-ide/utils/tokenization';
import { EXAMPLE_PCB_PROJECTS, type ExamplePcbEntry } from '../data/exampleProjects';

interface ArcCircuitHomePageProps {
  onSubmitPrompt: (prompt: string, blocks?: ContentBlock[]) => void;
  onOpenExampleSchematic: (id: string) => Promise<void>;
  onAutoDesignExample: (id: string, hasPrebuiltPcb: boolean) => Promise<void>;
  onOpenLocalProject: () => Promise<void>;
  onOpenBlankWorkspace: () => void;
}

interface FloatingExampleCardProps {
  item: ExamplePcbEntry;
  busyAction: string | null;
  onOpenSchematic: (id: string) => void;
  onAutoDesign: (id: string, hasPrebuiltPcb: boolean) => void;
}

const noop = () => {};
const EMPTY_FILES: Array<{ path: string; name: string }> = [];
const EMPTY_LOGS: string[] = [];
const EMPTY_QUEUE: Array<{ id: string; text: string; blocks?: ContentBlock[] }> = [];

const FloatingExampleCard: React.FC<FloatingExampleCardProps> = React.memo(
  ({ item, busyAction, onOpenSchematic, onAutoDesign }) => {
    const cardRef = useRef<HTMLElement | null>(null);
    const [imgFailed, setImgFailed] = useState(false);

    const isOpeningSch = busyAction === `sch:${item.id}`;
    const isAutoPcb = busyAction === `pcb:${item.id}`;
    const isBusy = busyAction !== null;

    const handlePointerMove = useCallback((e: React.MouseEvent<HTMLElement>) => {
      const el = cardRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${Math.round(e.clientX - rect.left)}px`);
      el.style.setProperty('--my', `${Math.round(e.clientY - rect.top)}px`);
    }, []);

    return (
      <article
        ref={cardRef}
        data-example-id={item.id}
        onMouseMove={handlePointerMove}
        className="arc-float-card group rounded-[18px] overflow-hidden flex flex-col"
      >
        {/* Subtle cursor-following radial specular highlight */}
        <div className="arc-card-sheen absolute inset-0 z-10 rounded-[18px]" aria-hidden="true" />

        {/* Real 3D PCB Render Preview with seamless vignette blend */}
        <div
          onClick={() => !isBusy && onAutoDesign(item.id, item.hasPrebuiltPcb)}
          className="relative w-full aspect-[16/9] bg-[#090D14] overflow-hidden flex items-center justify-center cursor-pointer"
        >
          {item.previewImage && !imgFailed ? (
            <img
              src={item.previewImage}
              alt={item.title}
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-full h-full object-cover select-none transition-transform duration-300 ease-out group-hover:scale-[1.045]"
              draggable={false}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-[radial-gradient(circle_at_50%_45%,rgba(56,189,248,0.12),rgba(9,13,20,0.96))]">
              <svg
                width="72"
                height="48"
                viewBox="0 0 72 48"
                fill="none"
                className="opacity-35 text-sky-400"
                aria-hidden="true"
              >
                <rect x="6" y="6" width="60" height="36" rx="5" stroke="currentColor" strokeWidth="1.2" />
                <rect x="26" y="16" width="20" height="16" rx="2" stroke="currentColor" strokeWidth="1.2" />
                <path d="M12 24H26M46 24H60M36 6V16M36 32V42" stroke="currentColor" strokeWidth="1" />
              </svg>
            </div>
          )}

          {/* Soft bottom contrast scrim blending 3D viewport into the floating card */}
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-[#0E131E] via-[#0E131E]/55 to-transparent"
            aria-hidden="true"
          />
        </div>

        {/* Clean Minimal Card Footer */}
        <div className="relative z-20 px-3.5 pt-2.5 pb-3 flex flex-col gap-2.5">
          <div className="flex items-baseline justify-between gap-2.5">
            <h3 className="text-[14px] font-medium tracking-[0.01em] text-[#F8FAFC] truncate m-0">
              {item.title}
            </h3>
            <span className="font-mono text-[11px] tabular-nums text-[#7C8DA6] shrink-0">
              {item.parts} parts
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isBusy}
              data-action="open-schematic"
              onClick={() => onOpenSchematic(item.id)}
              className="arc-glass-btn flex-1 h-8 px-3 rounded-[9px] disabled:opacity-45 text-[#E2E8F0] hover:text-white text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer border-0 whitespace-nowrap shrink-0"
            >
              {isOpeningSch ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
              ) : (
                <Layers className="w-3.5 h-3.5 text-[#94A3B8]" />
              )}
              <span>Schematic</span>
            </button>

            <button
              type="button"
              disabled={isBusy}
              data-action="auto-pcb"
              onClick={() => onAutoDesign(item.id, item.hasPrebuiltPcb)}
              className="arc-primary-btn group/btn flex-1 h-8 px-3 rounded-[9px] disabled:opacity-45 text-white text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer border-0 whitespace-nowrap shrink-0"
            >
              {isAutoPcb ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ArrowRight className="w-3.5 h-3.5 transition-transform duration-150 group-hover/btn:translate-x-0.5" />
              )}
              <span>{item.hasPrebuiltPcb ? 'Open 3D PCB' : 'Auto-Design PCB'}</span>
            </button>
          </div>
        </div>
      </article>
    );
  }
);

FloatingExampleCard.displayName = 'FloatingExampleCard';

export const ArcCircuitHomePage: React.FC<ArcCircuitHomePageProps> = ({
  onSubmitPrompt,
  onOpenExampleSchematic,
  onAutoDesignExample,
  onOpenLocalProject,
  onOpenBlankWorkspace,
}) => {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const selectedModel = useModelStore((s) => s.selectedModel);
  const availableModels = useModelStore((s) => s.availableModels);
  const setSelectedModel = useModelStore((s) => s.setSelectedModel);

  const handleHeroSend = useCallback(
    (text: string, blocks?: ContentBlock[]) => {
      const trimmed = (text || '').trim();
      if (!trimmed && (!blocks || blocks.length === 0)) return;
      onSubmitPrompt(trimmed, blocks);
    },
    [onSubmitPrompt]
  );

  const runCardAction = useCallback(async (key: string, fn: () => Promise<void>) => {
    setBusyAction(key);
    try {
      await fn();
    } finally {
      setBusyAction(null);
    }
  }, []);

  const handleOpenSch = useCallback(
    (id: string) => {
      void runCardAction(`sch:${id}`, () => onOpenExampleSchematic(id));
    },
    [runCardAction, onOpenExampleSchematic]
  );

  const handleAutoPcb = useCallback(
    (id: string, hasPrebuiltPcb: boolean) => {
      void runCardAction(`pcb:${id}`, () => onAutoDesignExample(id, hasPrebuiltPcb));
    },
    [runCardAction, onAutoDesignExample]
  );

  return (
    <div
      data-testid="arc-circuit-home"
      className="relative flex-1 min-h-0 w-full overflow-y-auto custom-scrollbar text-[#F8FAFC]"
    >
      {/* Subtle PCB dot-grid & grain atmospheric textures */}
      <div className="arc-home-grid-texture pointer-events-none fixed inset-0 z-0" aria-hidden="true" />
      <div className="arc-home-grain pointer-events-none fixed inset-0 z-0" aria-hidden="true" />

      <div className="relative z-10 max-w-[1200px] mx-auto px-6 md:px-8 pt-4 pb-10 flex flex-col gap-6">
        {/* ARC IDE Empty Chat Hero: Centered Wordmark + Complete Chat Window + Quick Actions */}
        <section className="flex flex-col items-center justify-center text-center w-full max-w-[820px] mx-auto pt-1 pb-1 relative z-20">
          <div className="flex flex-col items-center justify-center mb-4 select-none relative">
            <img
              src={arcWordmark}
              alt="ARC"
              draggable={false}
              className="w-[200px] sm:w-[235px] md:w-[260px] h-auto object-contain select-none pointer-events-none drop-shadow-[0_10px_30px_rgba(0,0,0,0.65)] relative z-10"
            />
            <span className="font-spacex text-[11px] tracking-[0.34em] text-[#94A3B8]/85 mt-1 select-none uppercase">
              Circuit
            </span>
          </div>

          <div
            data-testid="arc-home-chat-window"
            className="w-full mb-3.5 relative text-left"
            style={{ textAlign: 'left' }}
          >
            <ChatInputArea
              variant="default"
              isActive={true}
              isHeroState={true}
              sessionId="arc-circuit-home-hero"
              projectId="arc-circuit-standalone"
              chatHistory={[]}
              sidebarId="circuit"
              specialistAgentId="PICO"
              onSend={handleHeroSend}
              onStop={noop}
              onStartLive={noop}
              isLoading={false}
              fileMetadata={EMPTY_FILES}
              terminalLogs={EMPTY_LOGS}
              queuedComments={EMPTY_QUEUE}
              onDeleteComment={noop}
              onEditComment={noop}
              onSendImmediateComment={noop}
              onAddToQueue={noop}
              selectedModel={selectedModel}
              availableModels={availableModels}
              onModelChange={setSelectedModel}
            />
          </div>

          {/* Quick Actions (matches ARC IDE empty chat suggestion pills bar) */}
          <div className="flex flex-wrap items-center justify-center gap-2.5 max-w-[680px]">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runCardAction('local-open', onOpenLocalProject)}
              className="arc-glass-btn px-3.5 py-1.5 rounded-xl text-[12px] font-medium text-[#E2E8F0] hover:text-white transition-all flex items-center gap-2 cursor-pointer border-0 shadow-sm whitespace-nowrap shrink-0"
            >
              <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
              <span>Open Project</span>
            </button>
            <button
              type="button"
              onClick={onOpenBlankWorkspace}
              className="arc-glass-btn px-3.5 py-1.5 rounded-xl text-[12px] font-medium text-[#E2E8F0] hover:text-white transition-all flex items-center gap-2 cursor-pointer border-0 shadow-sm whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5 text-[#94A3B8]" />
              <span>Blank Workspace</span>
            </button>
            <button
              type="button"
              onClick={() =>
                onSubmitPrompt(
                  'Design a production 4-layer industrial CAN-bus & RS485 STM32 controller PCB with isolated power stage and protection'
                )
              }
              className="arc-glass-btn px-3.5 py-1.5 rounded-xl text-[12px] font-medium text-[#E2E8F0] hover:text-white transition-all flex items-center gap-2 cursor-pointer border-0 shadow-sm whitespace-nowrap shrink-0"
            >
              <Cpu className="w-3.5 h-3.5 text-emerald-400" />
              <span>Design Industrial Controller</span>
            </button>
          </div>
        </section>

        {/* Bottom Example PCBs Grid (3D hardware showcase cards) */}
        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between px-0.5">
            <h2 className="text-[13px] font-medium text-[#94A3B8] tracking-[0.02em] m-0">
              Example PCBs
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {EXAMPLE_PCB_PROJECTS.map((item) => (
              <FloatingExampleCard
                key={item.id}
                item={item}
                busyAction={busyAction}
                onOpenSchematic={handleOpenSch}
                onAutoDesign={handleAutoPcb}
              />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
