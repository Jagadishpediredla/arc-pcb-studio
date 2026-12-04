import React, { useCallback, useRef, useState } from 'react';
import { ArrowRight, FolderOpen, Layers, Loader2, Plus, Send } from 'lucide-react';
import { EXAMPLE_PCB_PROJECTS, type ExamplePcbEntry } from '../data/exampleProjects';

interface ArcCircuitHomePageProps {
  onSubmitPrompt: (prompt: string) => void;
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
          className="relative w-full aspect-[16/10] bg-[#090D14] overflow-hidden flex items-center justify-center cursor-pointer"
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
        <div className="relative z-20 px-4 pt-3 pb-4 flex flex-col gap-3">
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
              className="arc-glass-btn flex-1 h-9 px-3 rounded-[10px] disabled:opacity-45 text-[#E2E8F0] hover:text-white text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer border-0 whitespace-nowrap shrink-0"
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
              className="arc-primary-btn group/btn flex-1 h-9 px-3 rounded-[10px] disabled:opacity-45 text-white text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer border-0 whitespace-nowrap shrink-0"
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
  const [prompt, setPrompt] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const handleSend = useCallback(() => {
    const trimmed = prompt.trim();
    if (!trimmed) {
      inputRef.current?.focus();
      return;
    }
    onSubmitPrompt(trimmed);
  }, [prompt, onSubmitPrompt]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend]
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

      <div className="relative z-10 max-w-[1240px] mx-auto px-8 pt-9 pb-14 flex flex-col gap-10">
        {/* Floating Hero Command Capsule */}
        <section className="max-w-[780px] w-full mx-auto">
          <div className="arc-hero-command w-full rounded-[20px] p-4">
            <textarea
              ref={inputRef}
              id="home-chat-input"
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Describe a PCB to design..."
              className="w-full resize-none bg-transparent text-[14.5px] leading-[1.6] tracking-[0.01em] text-[#F8FAFC] placeholder-[#64748B] outline-none border-0 px-1"
            />
            <div className="flex items-center justify-between pt-3 mt-1.5 border-t border-white/[0.06]">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void runCardAction('local-open', onOpenLocalProject)}
                  disabled={busyAction !== null}
                  className="arc-glass-btn h-8 px-3.5 rounded-[10px] text-[#CBD5E1] hover:text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer border-0 whitespace-nowrap shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[#7DD3FC]" />
                  <span>Open Project</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenBlankWorkspace}
                  className="arc-glass-btn h-8 px-3.5 rounded-[10px] text-[#CBD5E1] hover:text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer border-0 whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5 text-[#94A3B8]" />
                  <span>Blank</span>
                </button>
              </div>
              <button
                id="home-chat-send"
                type="button"
                onClick={handleSend}
                className="arc-primary-btn h-8 px-4 rounded-[10px] text-white text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer border-0 whitespace-nowrap shrink-0"
              >
                <span>Start Design</span>
                <Send className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </section>

        {/* Floating 3D PCB Examples Grid */}
        <section className="flex flex-col gap-4">
          <div className="flex items-center justify-between px-0.5">
            <h2 className="text-[13px] font-medium text-[#94A3B8] tracking-[0.02em] m-0">
              Example PCBs
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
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
