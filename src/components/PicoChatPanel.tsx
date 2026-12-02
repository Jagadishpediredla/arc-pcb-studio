import React, { useEffect, useRef, useState } from 'react';
import { Send, Plus, Trash2, Cpu, Square } from 'lucide-react';
import { PicoAgent } from '@arc-ide/services/agents/specialists/PicoAgent';
import { CloudFallbackAdapter } from '@arc-ide/services/agents/core/CloudFallbackAdapter';
import type { ModelMessage } from '@arc-ide/services/agents/types';
import { useEcadStore } from '@arc-ide/stores/ecadStore';
import { PicoLifecycleStatusBar } from '@arc-ide/components/Chat/input/PicoLifecycleStatusBar';
import { serverConfig } from '../standaloneServerConfig';
import { StandalonePicoToolExecutor } from '../services/picoToolExecutor';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolsUsed?: string[];
  timestamp: number;
}

interface ChatSession {
  id: string;
  title: string;
  messages: ChatMessage[];
  updatedAt: number;
}

const STORAGE_KEY = 'arc-pcb-studio-sessions-v1';

function loadSessions(): ChatSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore corrupt storage
  }
  return [{ id: crypto.randomUUID(), title: 'New PCB Session', messages: [], updatedAt: Date.now() }];
}

export const PicoChatPanel: React.FC = () => {
  const [sessions, setSessions] = useState<ChatSession[]>(loadSessions);
  const [activeId, setActiveId] = useState<string>(() => sessions[0]?.id || '');
  const [input, setInput] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  const [liveStatus, setLiveStatus] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const project = useEcadStore((s) => s.project);
  const scheduleRefresh = useEcadStore((s) => s.scheduleRefresh);

  const activeSession = sessions.find((s) => s.id === activeId) || sessions[0];

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    } catch {
      // ignore storage quota
    }
  }, [sessions]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [activeSession?.messages.length, liveStatus]);

  const createSession = () => {
    const next: ChatSession = {
      id: crypto.randomUUID(),
      title: 'New PCB Session',
      messages: [],
      updatedAt: Date.now(),
    };
    setSessions((prev) => [next, ...prev]);
    setActiveId(next.id);
  };

  const deleteSession = (id: string) => {
    setSessions((prev) => {
      const filtered = prev.filter((s) => s.id !== id);
      if (filtered.length === 0) {
        const fresh: ChatSession = { id: crypto.randomUUID(), title: 'New PCB Session', messages: [], updatedAt: Date.now() };
        setActiveId(fresh.id);
        return [fresh];
      }
      if (activeId === id) setActiveId(filtered[0].id);
      return filtered;
    });
  };

  const handleSend = async () => {
    const prompt = input.trim();
    if (!prompt || isRunning || !activeSession) return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: prompt,
      timestamp: Date.now(),
    };

    const currentSessionId = activeSession.id;
    setSessions((prev) =>
      prev.map((s) =>
        s.id === currentSessionId
          ? {
              ...s,
              title: s.messages.length === 0 ? prompt.slice(0, 32) : s.title,
              messages: [...s.messages, userMsg],
              updatedAt: Date.now(),
            }
          : s
      )
    );
    setInput('');
    setIsRunning(true);
    setLiveStatus('Connecting to ARC Cloud...');

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const provider = new CloudFallbackAdapter({
        cloudUrl: serverConfig.getActiveBaseUrl(),
        defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash',
      });
      const executor = new StandalonePicoToolExecutor();
      const agent = new PicoAgent({
        provider,
        executor,
        signal: controller.signal,
      });

      const history: ModelMessage[] = activeSession.messages.map((m) => ({
        role: m.role,
        content: m.content,
      }));

      const projectContext = project?.projectDir
        ? `\n[Active ECAD Project: ${project.projectDir}]`
        : '';

      const result = await agent.run(
        `${prompt}${projectContext}`,
        {
          history,
          workspacePath: project?.projectDir,
        },
        (evt) => {
          if (evt.message) setLiveStatus(evt.message);
        }
      );

      const assistantMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: result.response || 'Completed.',
        toolsUsed: result.toolsUsed,
        timestamp: Date.now(),
      };

      setSessions((prev) =>
        prev.map((s) =>
          s.id === currentSessionId
            ? { ...s, messages: [...s.messages, assistantMsg], updatedAt: Date.now() }
            : s
        )
      );
      scheduleRefresh?.();
    } catch (err: any) {
      const errMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: `Error: ${err?.message || String(err)}`,
        timestamp: Date.now(),
      };
      setSessions((prev) =>
        prev.map((s) =>
          s.id === currentSessionId
            ? { ...s, messages: [...s.messages, errMsg], updatedAt: Date.now() }
            : s
        )
      );
    } finally {
      setIsRunning(false);
      setLiveStatus('');
      abortRef.current = null;
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#161B24] text-[#F8FAFC] shadow-[0_8px_24px_rgba(0,0,0,0.45)]">
      <div className="flex items-center justify-between px-4 py-3 bg-[#181D26]">
        <div className="flex items-center gap-2">
          <Cpu className="w-4 h-4 text-[#38BDF8]" />
          <span className="text-[14px] font-semibold tracking-tight">Pico Agent</span>
        </div>
        <button
          onClick={createSession}
          className="flex items-center gap-1 px-2.5 py-1.5 rounded-[8px] bg-[#1E2430] hover:bg-[#262E3D] text-[12px] font-medium text-[#E2E8F0] transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          New
        </button>
      </div>

      {sessions.length > 1 && (
        <div className="flex items-center gap-1.5 px-3 py-2 bg-[#12161F] overflow-x-auto">
          {sessions.slice(0, 6).map((s) => (
            <div
              key={s.id}
              onClick={() => setActiveId(s.id)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] text-[11px] font-medium cursor-pointer shrink-0 ${
                s.id === activeSession?.id ? 'bg-[#2563EB] text-white' : 'bg-[#1E2430] text-[#94A3B8] hover:text-white'
              }`}
            >
              <span className="truncate max-w-[110px]">{s.title}</span>
              <Trash2
                className="w-3 h-3 opacity-70 hover:opacity-100"
                onClick={(e) => {
                  e.stopPropagation();
                  deleteSession(s.id);
                }}
              />
            </div>
          ))}
        </div>
      )}

      <PicoLifecycleStatusBar />

      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-3">
        {activeSession?.messages.map((m) => (
          <div
            key={m.id}
            className={`p-3 rounded-[12px] text-[13px] leading-relaxed whitespace-pre-wrap ${
              m.role === 'user' ? 'bg-[#2563EB] text-white ml-6' : 'bg-[#1E2430] text-[#E2E8F0] mr-3'
            }`}
          >
            {m.content}
            {m.toolsUsed && m.toolsUsed.length > 0 && (
              <div className="mt-2 pt-2 text-[11px] text-[#94A3B8] flex flex-wrap gap-1.5">
                {Array.from(new Set(m.toolsUsed)).map((t) => (
                  <span key={t} className="px-2 py-0.5 rounded-[6px] bg-[#12151D] text-[#CBD5E1]">
                    {t}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
        {isRunning && liveStatus && (
          <div className="px-3 py-2 rounded-[10px] bg-[#1E2430] text-[12px] text-[#94A3B8]">
            {liveStatus}
          </div>
        )}
      </div>

      <div className="p-3 bg-[#181D26]">
        <div className="flex items-end gap-2 bg-[#12151D] rounded-[12px] p-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            rows={2}
            placeholder="Design schematic, route PCB, verify DRC..."
            className="flex-1 bg-transparent text-[13px] text-[#F8FAFC] placeholder-[#64748B] resize-none outline-none px-1"
          />
          {isRunning ? (
            <button
              onClick={() => abortRef.current?.abort()}
              className="p-2 rounded-[8px] bg-[#DC2626] text-white"
            >
              <Square className="w-4 h-4" />
            </button>
          ) : (
            <button
              onClick={handleSend}
              className="p-2 rounded-[8px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white"
            >
              <Send className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
