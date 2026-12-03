import React, { useRef, useEffect, useCallback, useState, useMemo } from 'react';
import { getCachedParsedSerialLine } from '../../services/rustComputeBridge';
import { computeSerialLogWindow, SERIAL_LOG_ROW_HEIGHT_PX } from './serialLogVirtualizer';

interface SerialLogCanvasProps {
  logs: string[];
  showTimestamps: boolean;
  stripTimestampRegex: RegExp;
  autoScrollLocked: boolean;
  isSerialPaused: boolean;
  onContextMenu?: (e: React.MouseEvent) => void;
  onMouseUp?: () => void;
}

const SerialLogCanvasComponent: React.FC<SerialLogCanvasProps> = ({
  logs,
  showTimestamps,
  stripTimestampRegex,
  autoScrollLocked,
  isSerialPaused,
  onContextMenu,
  onMouseUp
}) => {
  const logsContainerRef = useRef<HTMLDivElement>(null);
  const isAtBottomRef = useRef<boolean>(true);
  const scrollRafRef = useRef<number>(0);

  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(400);

  useEffect(() => {
    const el = logsContainerRef.current;
    if (!el) return;

    const updateHeight = () => {
      if (el.clientHeight > 0) {
        setViewportHeight(el.clientHeight);
      }
    };
    updateHeight();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = 0;
      }
    };
  }, []);

  const handleLogsScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const target = e.currentTarget;
    const nextScrollTop = target.scrollTop;
    const distFromBottom = target.scrollHeight - nextScrollTop - target.clientHeight;
    isAtBottomRef.current = distFromBottom < 40;

    if (!scrollRafRef.current) {
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = 0;
        const el = logsContainerRef.current;
        if (el) setScrollTop(el.scrollTop);
      });
    }
  }, []);

  // Reading-Preserved Auto-scroll handler — depends on `logs` reference (not `logs.length`)
  // so auto-scroll keeps working after the 2,000-line ring buffer fills up.
  useEffect(() => {
    if (!autoScrollLocked && isAtBottomRef.current && logsContainerRef.current && !isSerialPaused) {
      const container = logsContainerRef.current;
      const rafId = requestAnimationFrame(() => {
        const targetTop = Math.max(0, container.scrollHeight - container.clientHeight);
        container.scrollTop = container.scrollHeight;
        setScrollTop(targetTop);
      });
      return () => cancelAnimationFrame(rafId);
    }
  }, [logs, autoScrollLocked, isSerialPaused]);

  const effectiveScrollTop =
    !autoScrollLocked && isAtBottomRef.current && !isSerialPaused && logs.length > 0
      ? Math.max(scrollTop, Math.max(0, logs.length * SERIAL_LOG_ROW_HEIGHT_PX - viewportHeight))
      : scrollTop;

  const logWindow = useMemo(
    () => computeSerialLogWindow(logs.length, effectiveScrollTop, viewportHeight),
    [logs.length, effectiveScrollTop, viewportHeight]
  );

  const visibleSlice = useMemo(
    () => logs.slice(logWindow.startIndex, logWindow.endIndex),
    [logs, logWindow.startIndex, logWindow.endIndex]
  );

  return (
    <div
      className="serial-log-container flex-1 w-full min-w-0 min-h-0 overflow-y-auto p-2.5 font-sans text-xs custom-scrollbar select-text cursor-text bg-app text-text-primary"
      ref={logsContainerRef}
      onScroll={handleLogsScroll}
      onContextMenu={onContextMenu}
      onMouseUp={onMouseUp}
    >
      {logs.length === 0 ? (
        <div className="text-zinc-500 italic py-6 text-center text-xs">No serial output received</div>
      ) : (
        <div className="space-y-0.5">
          {logWindow.topSpacerPx > 0 && (
            <div style={{ height: `${logWindow.topSpacerPx}px` }} aria-hidden="true" />
          )}
          {visibleSlice.map((log, offset) => {
            const index = logWindow.startIndex + offset;
            const parsed = getCachedParsedSerialLine(log);
            const lineContent = parsed.text || parsed.clean_text || log;
            const displayText = showTimestamps ? lineContent : lineContent.replace(stripTimestampRegex, '');
            return (
              <div
                key={index}
                className={`${parsed.color || 'text-zinc-200'} hover:bg-white/[0.04] px-1.5 py-0.5 rounded break-all flex gap-2 font-sans leading-relaxed`}
              >
                <span className="opacity-30 select-none w-8 text-right shrink-0">{index + 1}</span>
                <span className="flex-1">{displayText}</span>
              </div>
            );
          })}
          {logWindow.bottomSpacerPx > 0 && (
            <div style={{ height: `${logWindow.bottomSpacerPx}px` }} aria-hidden="true" />
          )}
        </div>
      )}
    </div>
  );
};

export const SerialLogCanvas = React.memo(SerialLogCanvasComponent);
