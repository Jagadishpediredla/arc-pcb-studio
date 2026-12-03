import React, { useState, useCallback, useRef } from 'react';
import {
  ArrowRight,
  Cpu,
  FolderOpen,
  Layers,
  Loader2,
  Plus,
  Send,
  Sparkles,
} from 'lucide-react';
import {
  EXAMPLE_PCB_PROJECTS,
  HOME_PROMPT_STARTERS,
  type ExamplePcbEntry,
} from '../data/exampleProjects';

interface ArcCircuitHomePageProps {
  onSubmitPrompt: (prompt: string) => void;
  onOpenExampleSchematic: (id: string) => Promise<void>;
  onAutoDesignExample: (id: string, hasPrebuiltPcb: boolean) => Promise<void>;
  onOpenLocalProject: () => Promise<void>;
  onOpenBlankWorkspace: () => void;
}

const BoardSchematicPreview: React.FC<{ variant: ExamplePcbEntry['diagramVariant'] }> = React.memo(
  ({ variant }) => {
    // Crisp technical PCB / IC footprint vector preview unique per architecture
    return (
      <svg
        viewBox="0 0 280 96"
        className="w-full h-[88px] block select-none"
        fill="none"
        aria-hidden="true"
      >
        <rect x="0.5" y="0.5" width="279" height="95" rx="6" fill="#0E1219" stroke="#1E2634" />
        {/* Board outline */}
        <rect
          x="18"
          y="10"
          width="244"
          height="76"
          rx="4"
          fill="#111923"
          stroke="#253649"
          strokeWidth="1"
        />
        {/* Mounting holes */}
        <circle cx="26" cy="18" r="2.5" stroke="#D97706" strokeWidth="1" fill="#0B0F17" />
        <circle cx="254" cy="18" r="2.5" stroke="#D97706" strokeWidth="1" fill="#0B0F17" />
        <circle cx="26" cy="78" r="2.5" stroke="#D97706" strokeWidth="1" fill="#0B0F17" />
        <circle cx="254" cy="78" r="2.5" stroke="#D97706" strokeWidth="1" fill="#0B0F17" />

        {/* Copper traces */}
        <path
          d="M 52 34 H 92 L 104 46 H 132 M 52 54 H 88 L 98 62 H 132 M 168 42 H 202 L 214 32 H 242 M 168 56 H 212 L 222 66 H 244"
          stroke="#10B981"
          strokeOpacity="0.48"
          strokeWidth="1.25"
          strokeLinecap="round"
        />
        <path
          d="M 118 22 V 36 M 152 20 V 34 M 152 62 V 76 M 118 62 V 74"
          stroke="#3B82F6"
          strokeOpacity="0.45"
          strokeWidth="1.2"
          strokeLinecap="round"
        />

        {variant === 'plc16' && (
          <>
            {/* Dual MCU packages + 16-ch I/O banks */}
            <rect x="114" y="30" width="32" height="32" rx="2" fill="#1C2432" stroke="#64748B" />
            <rect x="160" y="28" width="28" height="36" rx="2" fill="#1C2432" stroke="#60A5FA" />
            <g fill="#D97706" opacity="0.8">
              {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                <rect key={`t-${i}`} x={38 + i * 26} y="13" width="8" height="4" rx="0.5" />
              ))}
              {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                <rect key={`b-${i}`} x={38 + i * 26} y="79" width="8" height="4" rx="0.5" />
              ))}
            </g>
          </>
        )}

        {variant === 'plc_hub' && (
          <>
            {/* RF shield module + QFP MCU + USB-C */}
            <rect x="28" y="26" width="30" height="34" rx="2" fill="#1B2330" stroke="#94A3B8" />
            <rect x="122" y="32" width="32" height="32" rx="2" fill="#1C2432" stroke="#60A5FA" />
            <rect x="22" y="60" width="12" height="14" rx="1.5" fill="#334155" stroke="#94A3B8" />
            {[0, 1, 2, 3].map((i) => (
              <rect key={i} x={182 + i * 16} y="24" width="10" height="48" rx="1" fill="#192231" stroke="#334155" />
            ))}
          </>
        )}

        {variant === 'dual_mcu' && (
          <>
            <rect x="86" y="28" width="30" height="36" rx="2" fill="#1C2432" stroke="#60A5FA" />
            <rect x="160" y="32" width="32" height="32" rx="2" fill="#1C2432" stroke="#10B981" />
            <line x1="116" y1="46" x2="160" y2="46" stroke="#38BDF8" strokeWidth="1.5" strokeDasharray="3 2" />
            <line x1="116" y1="52" x2="160" y2="52" stroke="#38BDF8" strokeWidth="1.5" strokeDasharray="3 2" />
          </>
        )}

        {variant === 'motor' && (
          <>
            <rect x="116" y="30" width="34" height="34" rx="2" fill="#1C2432" stroke="#60A5FA" />
            {[0, 1, 2].map((i) => (
              <g key={i}>
                <rect x={176 + i * 24} y="22" width="16" height="18" rx="1.5" fill="#18212F" stroke="#F59E0B" strokeOpacity="0.65" />
                <rect x={176 + i * 24} y="54" width="16" height="18" rx="1.5" fill="#18212F" stroke="#F59E0B" strokeOpacity="0.65" />
              </g>
            ))}
          </>
        )}

        {variant === 'drone' && (
          <>
            <rect x="122" y="31" width="36" height="34" rx="2" fill="#1C2432" stroke="#60A5FA" />
            <rect x="74" y="38" width="18" height="18" rx="1.5" fill="#18212F" stroke="#10B981" />
            <circle cx="38" cy="24" r="4" fill="#D97706" fillOpacity="0.7" />
            <circle cx="242" cy="24" r="4" fill="#D97706" fillOpacity="0.7" />
            <circle cx="38" cy="72" r="4" fill="#D97706" fillOpacity="0.7" />
            <circle cx="242" cy="72" r="4" fill="#D97706" fillOpacity="0.7" />
          </>
        )}

        {variant === 'sensor' && (
          <>
            <rect x="96" y="28" width="38" height="38" rx="2" fill="#1C2432" stroke="#94A3B8" />
            <rect x="182" y="36" width="18" height="22" rx="2" fill="#18212F" stroke="#10B981" />
            <rect x="22" y="39" width="14" height="18" rx="1.5" fill="#334155" stroke="#94A3B8" />
          </>
        )}
      </svg>
    );
  }
);
BoardSchematicPreview.displayName = 'BoardSchematicPreview';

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
      <div className="max-w-[1260px] mx-auto px-8 pt-10 pb-14 flex flex-col gap-10">
        {/* Hero Header + Command Input */}
        <section className="flex flex-col gap-5 max-w-[820px]">
          <div className="flex items-center gap-3">
            <span className="inline-block w-2 h-2 rounded-[2px] bg-[#10B981]" />
            <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#94A3B8]">
              Autonomous Schematic &amp; Multi-Layer PCB Synthesis
            </span>
          </div>

          <h1 className="text-[32px] leading-[1.15] font-semibold tracking-[-0.02em] text-[#F8FAFC] m-0">
            Design production hardware boards from natural specification.
          </h1>

          {/* Hero Command Input */}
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
              placeholder="Describe the PCB to design — MCU, power rails, interfaces, layer stackup..."
              className="w-full resize-none bg-transparent text-[14px] leading-[1.55] text-[#F8FAFC] placeholder-[#64748B] outline-none border-0"
            />
            <div className="flex items-center justify-between pt-2.5 mt-1" style={{ borderTop: '1px solid rgba(255,255,255,0.05)' }}>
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
                  <span>Blank Workspace</span>
                </button>
              </div>

              <button
                id="home-chat-send"
                type="button"
                onClick={handleSend}
                className="h-8 px-4 rounded-[7px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[12.5px] font-medium flex items-center gap-2 cursor-pointer border-0 transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Start Design</span>
                <Send className="w-3 h-3" />
              </button>
            </div>
          </div>

          {/* Starter prompts (sharp square corners, never rounded-full) */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {HOME_PROMPT_STARTERS.map((starter, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  setPrompt(starter);
                  inputRef.current?.focus();
                }}
                className="text-left p-2.5 rounded-[8px] bg-[#151A23] hover:bg-[#1A202B] text-[11.5px] leading-[1.45] text-[#94A3B8] hover:text-[#E2E8F0] transition-colors cursor-pointer"
                style={{ border: '1px solid rgba(255,255,255,0.06)' }}
              >
                {starter}
              </button>
            ))}
          </div>
        </section>

        {/* Curated Reference Schematics & Example PCBs */}
        <section className="flex flex-col gap-4">
          <div className="flex items-end justify-between pb-2.5" style={{ borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
            <div>
              <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[#F8FAFC] m-0">
                Reference Schematics &amp; Example PCBs
              </h2>
              <p className="text-[12.5px] text-[#94A3B8] mt-1 mb-0">
                Open any verified schematic directly or trigger autonomous placement, routing, and 3D board generation.
              </p>
            </div>
            <span className="font-mono text-[11px] tabular-nums text-[#64748B]">
              {EXAMPLE_PCB_PROJECTS.length} DESIGNS BUNDLED
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {EXAMPLE_PCB_PROJECTS.map((item) => {
              const isOpeningSch = busyAction === `sch:${item.id}`;
              const isAutoPcb = busyAction === `pcb:${item.id}`;
              const isBusy = busyAction !== null;

              return (
                <article
                  key={item.id}
                  data-example-id={item.id}
                  className="rounded-[10px] bg-[#161B24] p-4 flex flex-col gap-3 transition-colors hover:bg-[#191F2A]"
                  style={{
                    border: item.featured
                      ? '1px solid rgba(59,130,246,0.38)'
                      : '1px solid rgba(255,255,255,0.07)',
                  }}
                >
                  {/* Top meta line */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Cpu className="w-3.5 h-3.5 text-[#3B82F6] shrink-0" />
                      <span className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-[#94A3B8] truncate">
                        {item.layersLabel}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-[#CBD5E1] shrink-0">
                      {item.parts}P · {item.blocks}B
                    </span>
                  </div>

                  {/* Schematic / Board SVG Preview */}
                  <BoardSchematicPreview variant={item.diagramVariant} />

                  {/* Title & Subtitle */}
                  <div className="flex flex-col gap-1 flex-1">
                    <h3 className="text-[14.5px] font-semibold text-[#F8FAFC] leading-snug m-0">
                      {item.title}
                    </h3>
                    <p className="text-[12px] text-[#94A3B8] leading-[1.45] m-0">
                      {item.subtitle}
                    </p>
                  </div>

                  {/* Subsystem spec line (rectangular surface, zero pill badges) */}
                  <div
                    className="px-2.5 py-1.5 rounded-[5px] bg-[#11151E] font-mono text-[10.5px] text-[#7DD3FC] truncate"
                    style={{ border: '1px solid rgba(255,255,255,0.05)' }}
                    title={item.architecture}
                  >
                    {item.architecture}
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-2 pt-1">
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
                      <span>Open Schematic</span>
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
                </article>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
