/**
 * HtmlRenderBlock.tsx — Isolated, Interactive HTML5 / CSS / Vanilla JS Sandbox
 *
 * Dedicated renderer for live widgets, UI action cards, sliders, MCQ choices,
 * and simulations emitted by AI agents via <arc-ui>, <ui>, or ```arc-ui blocks.
 * Runs inside a sandboxed iframe and bridges window.ARC.* (respond + UI navigation)
 * cleanly back into the ARC IDE Command Panel, editor files, and live controls.
 */

import React, { useState, useMemo, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { copyToClipboard } from '../../utils/clipboard';
import { cleanUiSnippet, extractUiTitle } from '../../utils/generativeUiTokenizer';
import { GenerativeUiFallback } from './GenerativeUiFallback';
import { dispatchAutoHealRender } from '../../utils/generativeUiHealing';
import { GenerativeUiLoadingCard } from '../Chat/structured/GenerativeUiLoadingCard';
import { summarizeHtmlForTag } from '../../utils/tagSummarizer';
import { buildArcUiSrcDoc, readHostThemeVars } from './arcUiIframeBridge';
import { executeArcUiNavCommand } from '../../services/tools/executor/mcp/uiNavCommandBridge';
import { canHandleMcpUiNavTool, handleMcpUiNavTool } from '../../services/tools/executor/mcp/mcpUiNavTools';

interface HtmlRenderBlockProps {
  raw: string;
  className?: string;
  isStreaming?: boolean;
  isComplete?: boolean;
  customTitle?: string;
  tagLabel?: string;
  turnIndex?: number;
  onTag?: () => void;
}

const htmlHeightCache = new Map<string, number>();

try {
  const rawCache = sessionStorage.getItem('arc_html_height_cache');
  if (rawCache) {
    const parsed = JSON.parse(rawCache);
    Object.entries(parsed).forEach(([k, v]) => {
      if (typeof v === 'number') htmlHeightCache.set(k, v);
    });
  }
} catch (_) {}

function persistHtmlHeightCache() {
  try {
    const rec: Record<string, number> = {};
    let count = 0;
    for (const [k, v] of htmlHeightCache.entries()) {
      if (count++ > 150) break;
      rec[k] = v;
    }
    sessionStorage.setItem('arc_html_height_cache', JSON.stringify(rec));
  } catch (_) {}
}

function getSnippetHash(str: string): string {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) ^ str.charCodeAt(i);
  }
  return `${str.length}:${hash >>> 0}`;
}

export const HtmlRenderBlock: React.FC<HtmlRenderBlockProps> = ({
  raw,
  className = '',
  isStreaming = false,
  isComplete = true,
  customTitle,
  tagLabel = 'arc-ui',
  turnIndex,
  onTag,
}) => {
  const cleanContent = useMemo(() => cleanUiSnippet(raw), [raw]);
  const snippetKey = useMemo(() => getSnippetHash(cleanContent || raw), [cleanContent, raw]);
  const displayTitle = useMemo(() => {
    return customTitle || extractUiTitle(raw) || (tagLabel !== 'arc-ui' && tagLabel !== 'HTML5 Widget' ? tagLabel : 'Live Interface');
  }, [customTitle, raw, tagLabel]);

  const [viewMode] = useState<'preview' | 'code'>('preview');
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [reloadKey, setReloadKey] = useState<number>(0);
  const [contentHeight, setContentHeight] = useState<number>(() => htmlHeightCache.get(snippetKey) ?? 140);
  const [isFrameReady, setIsFrameReady] = useState<boolean>(false);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const hasDispatchedRef = useRef<boolean>(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const isFullscreenRef = useRef<boolean>(isFullscreen);
  isFullscreenRef.current = isFullscreen;

  useEffect(() => {
    if (!isFullscreen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isFullscreen]);

  useEffect(() => {
    const cachedH = htmlHeightCache.get(snippetKey);
    if (cachedH !== undefined) {
      setContentHeight(cachedH);
    }
  }, [snippetKey]);

  useEffect(() => {
    setRuntimeError(null);
    hasDispatchedRef.current = false;
    setIsFrameReady(false);
    const fallbackTimer = setTimeout(() => setIsFrameReady(true), 650);
    return () => clearTimeout(fallbackTimer);
  }, [cleanContent, reloadKey]);

  useEffect(() => {
    if (runtimeError && !isStreaming && !hasDispatchedRef.current) {
      hasDispatchedRef.current = true;
      dispatchAutoHealRender({
        error: runtimeError,
        rawSnippet: raw,
        type: 'Generative UI (<arc-ui>)',
      });
    }
  }, [runtimeError, isStreaming, raw]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (iframeRef.current && event.source && event.source !== iframeRef.current.contentWindow) {
        return;
      }
      const data = event.data;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'arc-ui-resize' && typeof data.height === 'number') {
        // Prevent fullscreen 100vh measurements from corrupting compact chat height
        if (isFullscreenRef.current) return;
        const measured = Math.max(Math.min(data.height, 580), 36);
        htmlHeightCache.set(snippetKey, measured);
        persistHtmlHeightCache();
        setContentHeight((prev) => (Math.abs(prev - measured) >= 4 ? measured : prev));
        setIsFrameReady(true);
      } else if (data.type === 'arc-ui-escape') {
        setIsFullscreen(false);
      } else if (data.type === 'arc-ui-nav' && data.payload !== undefined) {
        void executeArcUiNavCommand(data.payload);
      } else if (data.type === 'arc-ui-tool' && data.tool) {
        const tName = String(data.tool);
        if (tName === 'ui_action' || tName === 'uiAction') {
          void executeArcUiNavCommand(data.args || {});
        } else if (canHandleMcpUiNavTool(tName)) {
          void handleMcpUiNavTool(tName, data.args || {}).then((result) => {
            try {
              iframeRef.current?.contentWindow?.postMessage(
                { type: 'arc-ui-tool-result', tool: tName, result },
                '*'
              );
            } catch {}
          });
        }
      } else if (data.type === 'arc-interactive-response' && data.text !== undefined) {
        window.dispatchEvent(new CustomEvent('chat-prefill-input', {
          detail: {
            text: String(data.text),
            autoSend: Boolean(data.autoSend),
            source: 'arc-ui',
          },
        }));
      } else if (data.type === 'arc-ui-scroll' && typeof data.deltaY === 'number') {
        let el: HTMLElement | null = iframeRef.current?.parentElement || null;
        while (el && el !== document.body) {
          const overflowY = window.getComputedStyle(el).overflowY;
          if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
            el.scrollBy({ top: data.deltaY, behavior: 'auto' });
            break;
          }
          el = el.parentElement;
        }
      } else if (data.type === 'arc-ui-error' && data.error) {
        const errStr = String(data.error);
        const lower = errStr.toLowerCase();
        if (
          lower.includes('resizeobserver') ||
          lower.includes('undelivered') ||
          lower.includes('loop limit exceeded') ||
          lower.includes('plugins') ||
          lower.includes('__tauri_internals__') ||
          lower.includes('mcp-bridge') ||
          lower.includes('script error')
        ) {
          return;
        }
        setRuntimeError(errStr);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [snippetKey]);

  const srcDoc = useMemo(() => buildArcUiSrcDoc(cleanContent, false), [cleanContent]);

  useEffect(() => {
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'arc-ui-set-fullscreen', isFullscreen },
        '*'
      );
    } catch {}
  }, [isFullscreen]);

  // Synchronize theme changes live into mounted <arc-ui> iframes
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const syncThemeToIframe = () => {
      try {
        iframeRef.current?.contentWindow?.postMessage(
          { type: "arc-theme-sync", mode: document.documentElement.classList.contains("light") ? "light" : "dark", vars: readHostThemeVars() },
          "*"
        );
      } catch {}
    };
    const observer = new MutationObserver(syncThemeToIframe);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
    return () => observer.disconnect();
  }, []);

  const isVisibleRef = useRef<boolean>(true);
  useEffect(() => {
    const el = iframeRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        const vis = isFullscreenRef.current || Boolean(entries[0]?.isIntersecting);
        isVisibleRef.current = vis;
        try {
          el.contentWindow?.postMessage({ type: 'arc-host-visibility', visible: vis }, '*');
        } catch {}
      },
      { threshold: 0 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [reloadKey, viewMode]);

  useEffect(() => {
    if (isFullscreen) {
      isVisibleRef.current = true;
      try {
        iframeRef.current?.contentWindow?.postMessage({ type: 'arc-host-visibility', visible: true }, '*');
      } catch {}
    }
  }, [isFullscreen]);

  const handleCopy = () => {
    copyToClipboard(cleanContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleReload = () => setReloadKey((prev) => prev + 1);

  const handleTag = () => {
    if (onTag) {
      onTag();
      return;
    }
    const posInfo = turnIndex !== undefined ? ` [Turn #${turnIndex + 1}]` : '';
    const smartLabel = runtimeError ? `${displayTitle} [Fix Error]` : `${displayTitle}${posInfo}`;
    const tagType = runtimeError ? 'ui-error' : 'html';
    const summarizedSnippet = summarizeHtmlForTag(cleanContent, displayTitle, turnIndex !== undefined ? `Turn #${turnIndex + 1}` : undefined);
    const payload = runtimeError ? `<!-- ERROR: ${runtimeError} -->\n${summarizedSnippet}` : summarizedSnippet;

    window.dispatchEvent(new CustomEvent('mention-to-ai', {
      detail: {
        type: tagType,
        content: payload,
        label: smartLabel,
        icon: runtimeError ? 'healing' : 'widgets',
        metadata: {
          source: 'chat-history',
          type: tagType,
          title: displayTitle,
          error: runtimeError || undefined,
          hasError: Boolean(runtimeError),
          turnIndex,
        },
      },
    }));
  };

  const handleDownload = async () => {
    const fileName = `arc-ui-${Date.now()}.html`;
    const htmlToSave = srcDoc || cleanContent;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const homeDir = await invoke<string>('get_home_dir');
      const sep = (homeDir.includes('\\') || homeDir.includes(':')) ? '\\' : '/';
      await invoke('write_file', { path: `${homeDir}${sep}Downloads${sep}${fileName}`, content: htmlToSave });
      const { arcToast } = await import('../../utils/toast');
      arcToast.success('Widget Downloaded', 'Saved to Downloads');
    } catch {
      const blob = new Blob([htmlToSave], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }
  };

  const isGenerating = !isComplete || (isStreaming && !cleanContent);
  if (isGenerating) {
    return <GenerativeUiLoadingCard title={displayTitle} icon="widgets" raw={raw} type="arc-ui" className={className} />;
  }

  if (runtimeError) {
    return (
      <GenerativeUiFallback
        type="Generative UI (<arc-ui>)"
        title={`${displayTitle} Execution Error`}
        icon="code_off"
        error={runtimeError}
        rawSnippet={cleanContent}
        className={className}
        onRetry={() => {
          setRuntimeError(null);
          hasDispatchedRef.current = false;
          setReloadKey((prev) => prev + 1);
        }}
        onTag={handleTag}
      />
    );
  }

  const widgetCard = (
      <div
        className={
          isFullscreen
            ? "flex-1 flex flex-col bg-app rounded-2xl overflow-hidden shadow-panel-floating border-0 min-h-0"
            : `group relative my-2 w-full rounded-[14px] bg-card border-0 overflow-hidden shadow-card transition-all duration-200 ${className}`
        }
      >
        <div className={`flex items-center justify-between px-4 py-2 select-none border-0 ${isFullscreen ? 'bg-card shadow-card shrink-0' : 'bg-transparent'}`}>
          <div className="flex items-center gap-2 min-w-0">
            <span className="material-symbols-outlined text-[15px] text-text-secondary">
              {isFullscreen ? 'fullscreen' : 'widgets'}
            </span>
            <span className="text-[12px] font-semibold text-text-primary truncate tracking-tight">
              {displayTitle}
            </span>
          </div>
          <div className={`flex items-center gap-1 transition-opacity ${isFullscreen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
            <button
              type="button"
              onClick={handleTag}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
              aria-label="Tag in Chat"
              title="Tag in Chat"
            >
              <span className="material-symbols-outlined text-[15px]">add_comment</span>
            </button>
            <button
              type="button"
              onClick={() => setIsFullscreen(!isFullscreen)}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
              aria-label={isFullscreen ? 'Exit Fullscreen' : 'Full Screen'}
              title={isFullscreen ? 'Exit Fullscreen' : 'Full Screen'}
            >
              <span className="material-symbols-outlined text-[15px]">{isFullscreen ? 'close_fullscreen' : 'open_in_full'}</span>
            </button>
            {isFullscreen && (
              <>
                <button
                  type="button"
                  onClick={handleReload}
                  className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                  aria-label="Reload Widget"
                  title="Reload Widget"
                >
                  <span className="material-symbols-outlined text-[15px]">refresh</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                  aria-label="Copy Source"
                  title="Copy Source"
                >
                  <span className="material-symbols-outlined text-[15px]">{copied ? 'check' : 'content_copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                  aria-label="Download HTML"
                  title="Download HTML"
                >
                  <span className="material-symbols-outlined text-[15px]">download</span>
                </button>
              </>
            )}
          </div>
        </div>
        <div
          className={`relative w-full rounded-[14px] ${isFullscreen ? 'flex-1 min-h-0 h-full' : 'transition-[height] duration-200 ease-out'}`}
          style={{
            ...(isFullscreen ? undefined : { height: `${contentHeight}px`, minHeight: '36px' }),
            overflowX: 'hidden',
            scrollbarWidth: 'none',
            msOverflowStyle: 'none',
          }}
        >
          {viewMode === 'preview' ? (
            <>
              {!isFullscreen && (
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-0 z-10 rounded-[14px] bg-card p-4 transition-opacity duration-200 ${isFrameReady ? 'opacity-0' : 'opacity-100'}`}
                >
                  <div className="space-y-2.5">
                    <div className="h-3 w-1/3 rounded-md bg-elevated animate-pulse" />
                    <div className="h-9 w-full rounded-lg bg-panel animate-pulse" />
                    <div className="h-2.5 w-2/3 rounded-md bg-elevated animate-pulse" />
                  </div>
                </div>
              )}
              <iframe
                key={reloadKey}
                ref={iframeRef}
                aria-label={displayTitle}
                srcDoc={srcDoc}
                onLoad={() => {
                  try {
                    iframeRef.current?.contentWindow?.postMessage(
                      { type: "arc-theme-sync", vars: readHostThemeVars() },
                      "*"
                    );
                    iframeRef.current?.contentWindow?.postMessage(
                      { type: "arc-host-visibility", visible: isFullscreenRef.current || isVisibleRef.current },
                      "*"
                    );
                  } catch {}
                  setTimeout(() => setIsFrameReady(true), 60);
                }}
                scrolling={isFullscreen ? 'auto' : 'no'}
                sandbox="allow-scripts allow-modals allow-forms"
                className="w-full h-full border-0 bg-card"
                style={{
                  overflowX: 'hidden',
                  scrollbarWidth: 'none',
                  msOverflowStyle: 'none',
                  backgroundColor: 'var(--bg-card)',
                }}
              />
            </>
          ) : (
            <div className="w-full h-full overflow-auto p-4 bg-card rounded-lg text-xs font-mono text-text-secondary border-0">
              <pre className="whitespace-pre-wrap">{cleanContent}</pre>
            </div>
          )}
        </div>
      </div>
  );

  if (isFullscreen && typeof document !== 'undefined') {
    return (
      <>
        <div
          style={{ height: `${contentHeight}px` }}
          className="my-2 w-full rounded-[14px] bg-card border-0 flex items-center justify-center text-xs text-text-tertiary select-none"
          aria-hidden="true"
        >
          <span className="flex items-center gap-2">
            <span className="material-symbols-outlined text-[16px]">open_in_full</span>
            <span>Full Screen Active (Esc to exit)</span>
          </span>
        </div>
        {createPortal(
          <div
            className="fixed inset-0 z-[99990] flex flex-col bg-black/80 p-3 animate-in fade-in duration-150"
            onClick={(e) => {
              if (e.target === e.currentTarget) setIsFullscreen(false);
            }}
          >
            {widgetCard}
          </div>,
          document.body
        )}
      </>
    );
  }

  return widgetCard;
};

export default HtmlRenderBlock;
