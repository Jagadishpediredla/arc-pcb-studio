import React, { useState, useRef, useEffect } from 'react';
import { InlineTooltip } from '../Common/InlineTooltip';
import { LINE_ENDINGS, globalIdeSerialSession } from './serialMonitorTypes';

interface SerialInputBarProps {
  isMonitoring: boolean;
  lineEnding: string;
  setLineEnding: (ending: string) => void;
  onSendCommand: (commandWithEnding: string) => Promise<void>;
}

export const SerialInputBar: React.FC<SerialInputBarProps> = ({
  isMonitoring,
  lineEnding,
  setLineEnding,
  onSendCommand
}) => {
  const [serialInput, setSerialInput] = useState<string>(() => globalIdeSerialSession.serialInput);
  const [showLineEndingMenu, setShowLineEndingMenu] = useState(false);
  const lineEndingMenuRef = useRef<HTMLDivElement>(null);
  const isSendingRef = useRef(false);

  const serialCommandHistory = useRef<string[]>(globalIdeSerialSession.commandHistory);
  const [serialHistoryIndex, setSerialHistoryIndex] = useState(-1);

  // Sync to session cache
  useEffect(() => {
    globalIdeSerialSession.serialInput = serialInput;
  }, [serialInput]);

  useEffect(() => {
    globalIdeSerialSession.lineEnding = lineEnding;
  }, [lineEnding]);

  // Click outside to close line ending menu
  useEffect(() => {
    if (!showLineEndingMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (lineEndingMenuRef.current && !lineEndingMenuRef.current.contains(e.target as Node)) {
        setShowLineEndingMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showLineEndingMenu]);

  const handleSendSerial = async () => {
    const textToSend = serialInput.trim();
    if (!textToSend || !isMonitoring || isSendingRef.current) return;

    isSendingRef.current = true;
    setSerialInput('');

    try {
      const cmd = textToSend + lineEnding;
      await onSendCommand(cmd);

      serialCommandHistory.current.push(textToSend);
      if (serialCommandHistory.current.length > 50) serialCommandHistory.current.shift();
      setSerialHistoryIndex(-1);
    } catch (e) {
      console.error('[SerialInputBar] Failed to send serial command:', e);
    } finally {
      isSendingRef.current = false;
    }
  };

  return (
    <div data-tile-footer="true" className="flex items-center gap-2 px-3 py-2 bg-panel border-t border-white/[0.06] shrink-0 w-full min-w-0 z-20">
      <div className="flex-1 min-w-0 relative group flex items-center">
        <span className="material-symbols-outlined text-zinc-500 text-sm absolute left-2.5 pointer-events-none">terminal</span>
        <input
          type="text"
          value={serialInput}
          onChange={(e) => setSerialInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent?.isComposing || (e as any).keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              if (e.repeat) return;
              handleSendSerial();
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (serialCommandHistory.current.length > 0) {
                const newIdx = serialHistoryIndex === -1 ? serialCommandHistory.current.length - 1 : Math.max(0, serialHistoryIndex - 1);
                setSerialHistoryIndex(newIdx);
                setSerialInput(serialCommandHistory.current[newIdx] || '');
              }
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (serialHistoryIndex !== -1) {
                const newIdx = serialHistoryIndex + 1;
                if (newIdx < serialCommandHistory.current.length) {
                  setSerialHistoryIndex(newIdx);
                  setSerialInput(serialCommandHistory.current[newIdx] || '');
                } else {
                  setSerialHistoryIndex(-1);
                  setSerialInput('');
                }
              }
            }
          }}
          placeholder={isMonitoring ? "Send command to device... (Enter to send, ↑↓ history)" : "Connect to serial port to send commands"}
          disabled={!isMonitoring}
          className="w-full bg-white/[0.04] hover:bg-white/[0.06] focus:bg-white/[0.08] rounded pl-8 pr-16 py-1.5 text-xs text-text-primary outline-none transition-all disabled:opacity-40 font-sans placeholder:text-zinc-500 h-8 border-0"
        />
        {isMonitoring && (
          <div className="absolute right-2.5 flex items-center gap-1 opacity-50 group-focus-within:opacity-100 transition-opacity pointer-events-none">
            <span className="text-[10px] font-sans font-bold px-1.5 py-0.5 rounded bg-white/10 text-zinc-300">ENTER</span>
          </div>
        )}
      </div>

      {/* Modern Custom Line Ending Selector Dropdown */}
      <div className="relative shrink-0" ref={lineEndingMenuRef}>
        <InlineTooltip label="Line Ending" side="top">
          <button
            onClick={() => setShowLineEndingMenu(!showLineEndingMenu)}
            className="h-8 px-2.5 rounded bg-white/[0.05] hover:bg-white/[0.09] active:bg-white/[0.13] transition-all text-xs text-slate-300 flex items-center gap-1.5 font-sans font-medium select-none border-0 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[14px] text-primary/80">keyboard_return</span>
            <span className="font-semibold text-xs">
              {LINE_ENDINGS.find(e => e.value === lineEnding)?.short || 'Line Ending'}
            </span>
            <span className={`material-symbols-outlined text-xs text-zinc-400 transition-transform duration-200 ${showLineEndingMenu ? 'rotate-180' : ''}`}>
              expand_more
            </span>
          </button>
        </InlineTooltip>

        {showLineEndingMenu && (
          <div className="absolute bottom-full right-0 mb-2 w-52 bg-card rounded-xl shadow-2xl py-1 z-[250] animate-in fade-in zoom-in-95 duration-150 flex flex-col border-0">
            <div className="px-3 py-1.5 text-[10px] font-semibold text-slate-400 uppercase tracking-wider border-b border-white/[0.04] shrink-0 font-sans">
              Line Ending
            </div>
            <div className="p-1 space-y-0.5">
              {LINE_ENDINGS.map(item => {
                const isSelected = lineEnding === item.value;
                return (
                  <button
                    key={item.value}
                    onClick={() => { setLineEnding(item.value); setShowLineEndingMenu(false); }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-between gap-2 border-0 cursor-pointer ${
                      isSelected
                        ? 'bg-primary/20 text-primary font-semibold'
                        : 'text-slate-300 hover:text-white hover:bg-white/[0.06]'
                    }`}
                  >
                    <span className="font-sans text-xs">{item.label}</span>
                    {isSelected && (
                      <span className="material-symbols-outlined text-[14px] text-primary shrink-0">check</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <InlineTooltip label="Send Command" side="top">
        <button
          onClick={handleSendSerial}
          disabled={!isMonitoring || !serialInput.trim()}
          className="h-8 px-3 rounded bg-primary/20 hover:bg-primary/30 active:bg-primary/40 text-primary text-xs font-semibold disabled:opacity-30 disabled:pointer-events-none transition-all flex items-center gap-1.5 shrink-0 border-0 cursor-pointer"
        >
          <span className="material-symbols-outlined text-[14px]">send</span>
          <span>Send</span>
        </button>
      </InlineTooltip>
    </div>
  );
};
