import React, { useState, useCallback, useRef } from 'react';
import { ArrowRight, FolderOpen, Layers, Loader2, Plus, Send } from 'lucide-react';
import { EXAMPLE_PCB_PROJECTS } from '../data/exampleProjects';

interface ArcCircuitHomePageProps {
  onSubmitPrompt: (prompt: string) => void;
  onOpenExampleSchematic: (id: string) => Promise<void>;
  onAutoDesignExample: (id: string, hasPrebuiltPcb: boolean) => Promise<void>;
  onOpenLocalProject: () => Promise<void>;
  onOpenBlankWorkspace: () => void;
}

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

  return (
    <div
      data-testid="arc-circuit-home"
      className="flex-1 min-h-0 w-full overflow-y-auto bg-[#12151D] text-[#F8FAFC]"
    >
      <div className="max-w-[1220px] mx-auto px-8 pt-10 pb-12 flex flex-col gap-9">
        {/* Clean Minimal Command Box */}
        <section className="max-w-[760px] w-full mx-auto">
          <div
            className="w-full rounded-[12px] bg-[#161B24] p-3.5 transition-colors focus-within:ring-1 focus-within:ring-[#3B82F6]/60"
            style={{
              border: '1px solid rgba(255,255,255,0.08)',
              boxShadow: '0 14px 36px rgba(0,0,0,0.45)',
            }}
          >
            <textarea
              ref={inputRef}
              id="home-chat-input"
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Describe a PCB to design..."
              className="w-full resize-none bg-transparent text-[14px] leading-[1.55] text-[#F8FAFC] placeholder-[#64748B] outline-none border-0"
            />
            <div
              className="flex items-center justify-between pt-2.5 mt-1"
              style={{ borderTop: '1px solid rgba(255,255,255,0.05)' }}
            >
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void runCardAction('local-open', onOpenLocalProject)}
                  disabled={busyAction !== null}
                  className="h-8 px-3 rounded-[7px] bg-[#1C222D] hover:bg-[#242C3A] text-[#CBD5E1] hover:text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer border-0 transition-colors"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[#94A3B8]" />
                  <span>Open Project</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenBlankWorkspace}
                  className="h-8 px-3 rounded-[7px] bg-[#1C222D] hover:bg-[#242C3A] text-[#CBD5E1] hover:text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer border-0 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5 text-[#94A3B8]" />
                  <span>Blank</span>
                </button>
              </div>

              <button
                id="home-chat-send"
                type="button"
                onClick={handleSend}
                className="h-8 px-4 rounded-[7px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer border-0 transition-colors"
              >
                <span>Start Design</span>
                <Send className="w-3 h-3" />
              </button>
            </div>
          </div>
        </section>

        {/* Clean 3D PCB Examples Grid */}
        <section className="flex flex-col gap-3.5">
          <h2 className="text-[13px] font-medium text-[#94A3B8] tracking-[0.02em] m-0">
            Example PCBs
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {EXAMPLE_PCB_PROJECTS.map((item) => {
              const isOpeningSch = busyAction === `sch:${item.id}`;
              const isAutoPcb = busyAction === `pcb:${item.id}`;
              const isBusy = busyAction !== null;

              return (
                <article
                  key={item.id}
                  data-example-id={item.id}
                  className="rounded-[10px] bg-[#161B24] overflow-hidden flex flex-col transition-colors hover:bg-[#191F2A]"
                  style={{ border: '1px solid rgba(255,255,255,0.07)' }}
                >
                  {/* Real 3D PCB Render Preview */}
                  <div className="w-full aspect-[16/10] bg-[#0D1118] overflow-hidden flex items-center justify-center">
                    {item.previewImage ? (
                      <img
                        src={item.previewImage}
                        alt={item.title}
                        className="w-full h-full object-cover select-none"
                        draggable={false}
                      />
                    ) : (
                      <div className="w-full h-full bg-[#0D1118]" />
                    )}
                  </div>

                  {/* Minimal Title + Actions */}
                  <div className="p-3.5 flex flex-col gap-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <h3 className="text-[13.5px] font-medium text-[#F8FAFC] truncate m-0">
                        {item.title}
                      </h3>
                      <span className="font-mono text-[11px] tabular-nums text-[#64748B] shrink-0">
                        {item.parts} parts
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        data-action="open-schematic"
                        onClick={() =>
                          void runCardAction(`sch:${item.id}`, () => onOpenExampleSchematic(item.id))
                        }
                        className="flex-1 h-8 px-2.5 rounded-[6px] bg-[#1F2633] hover:bg-[#293244] disabled:opacity-50 text-[#E2E8F0] text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer border-0 transition-colors"
                      >
                        {isOpeningSch ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Layers className="w-3.5 h-3.5 text-[#94A3B8]" />
                        )}
                        <span>Schematic</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        data-action="auto-pcb"
                        onClick={() =>
                          void runCardAction(`pcb:${item.id}`, () =>
                            onAutoDesignExample(item.id, item.hasPrebuiltPcb)
                          )
                        }
                        className="flex-1 h-8 px-2.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer border-0 transition-colors"
                      >
                        {isAutoPcb ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ArrowRight className="w-3.5 h-3.5" />
                        )}
                        <span>{item.hasPrebuiltPcb ? 'Open 3D PCB' : 'Auto-Design PCB'}</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
