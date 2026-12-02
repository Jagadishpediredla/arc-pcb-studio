import React, { useState } from 'react';
import { Cpu, Layers, MessageSquare } from 'lucide-react';
import { EcadWorkspace } from '@arc-ide/components/ecad/EcadWorkspace';
import CircuitWorkspace from '@arc-ide/components/CircuitRenderer/CircuitWorkspace';
import { PicoChatPanel } from './components/PicoChatPanel';

type StudioMode = 'ecad' | 'circuit';

export default function App() {
  const [mode, setMode] = useState<StudioMode>('ecad');
  const [showPico, setShowPico] = useState(true);

  return (
    <div className="flex flex-col h-screen w-screen bg-[#12151D] text-[#F8FAFC] overflow-hidden">
      <header className="flex items-center justify-between px-4 py-2 bg-[#161B24] shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-[#38BDF8]" />
            <span className="text-[14px] font-semibold tracking-tight">ARC PCB Studio</span>
          </div>
          <div className="flex items-center gap-1 bg-[#12151D] p-1 rounded-[10px]">
            <button
              onClick={() => setMode('ecad')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-[8px] text-[12px] font-medium ${
                mode === 'ecad' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              ECAD / PCB 3D
            </button>
            <button
              onClick={() => setMode('circuit')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-[8px] text-[12px] font-medium ${
                mode === 'circuit' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              Circuit Lab
            </button>
          </div>
        </div>

        <button
          onClick={() => setShowPico((v) => !v)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] text-[12px] font-medium ${
            showPico ? 'bg-[#2563EB] text-white' : 'bg-[#1E2430] text-[#CBD5E1]'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" />
          Pico Agent
        </button>
      </header>

      <main className="flex flex-1 min-h-0 overflow-hidden">
        <div className="flex-1 min-w-0 h-full overflow-hidden">
          {mode === 'ecad' ? <EcadWorkspace isActive /> : <CircuitWorkspace />}
        </div>

        {showPico && (
          <aside className="w-[380px] shrink-0 h-full overflow-hidden">
            <PicoChatPanel />
          </aside>
        )}
      </main>
    </div>
  );
}
