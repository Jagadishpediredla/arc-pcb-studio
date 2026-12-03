/**
 * MarkdownPreview.tsx
 * Antigravity-Style Markdown Renderer with GitHub Flavored Markdown,
 * KaTeX math formulas, syntax highlighting, and rich technical visualization widgets.
 *
 * Modularized into:
 *  - markdown/markdownAstUtils.ts: AST traversal, section scoping, alert extraction
 *  - markdown/MarkdownComponents.tsx: Custom component renderers (code, alerts, pills, tables)
 *  - markdown/MarkdownSelectionToolbar.tsx: Floating "Ask Arc" & "Copy" selection capsule
 *  - markdown/MarkdownImageLightbox.tsx: Fullscreen zoom overlay
 */

import React, { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeRaw from 'rehype-raw';
import rehypeKatex from 'rehype-katex';
import 'highlight.js/styles/github-dark.css';
import 'katex/dist/katex.min.css';

import { MermaidDiagram } from '../Markdown/MermaidDiagram';
import { ChartBlock } from '../Markdown/ChartBlock';
import { ChartFileBlock } from '../Markdown/ChartFileBlock';
import { VizBlock } from '../Markdown/Viz';
import { HtmlRenderBlock } from '../Markdown/HtmlRenderBlock';
import { TechnicalImageGrid } from '../Chat/TechnicalImage';
import { AgentProduct } from '../Chat/AgentProduct';
import { AgentBasket } from '../Chat/AgentBasket';
import { AGUIRenderer } from '../../AGUI/renderers/AGUI_Renderer';
import { normalizeInlineIconTags } from '../../utils/fileIcons';
import {
  GENERATIVE_UI_TAG_REGEX,
  getDirectiveType,
  cleanUiSnippet,
  tokenizeGenerativeStream,
} from '../../utils/generativeUiTokenizer';
import {
  YouTubeTranscriptView,
  parseYTMarkdown,
  isYouTubeTranscriptFile,
} from './YouTubeTranscriptView';

import { preprocessMarkdown } from './markdown/markdownAstUtils';
import { useMarkdownComponents } from './markdown/MarkdownComponents';
import { MarkdownSelectionToolbar } from './markdown/MarkdownSelectionToolbar';
import { MarkdownImageLightbox } from './markdown/MarkdownImageLightbox';

// ============================================================================
// TYPES
// ============================================================================

export interface MarkdownPreviewProps {
  content: string;
  filePath?: string;
  className?: string;
}

// ============================================================================
// MAIN COMPONENT
// ============================================================================

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = React.memo(({
  content,
  filePath = 'document.md',
  className = '',
}) => {
  const [selectedImage, setSelectedImage] = useState<{ src: string; alt: string } | null>(null);
  const [selectionToolbar, setSelectionToolbar] = useState<{ x: number; y: number; text: string } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // YouTube transcript fast path detection
  const ytDoc = useMemo(() => {
    if (!isYouTubeTranscriptFile(filePath, content)) return null;
    return parseYTMarkdown(content);
  }, [content, filePath]);

  // Handle mentioning blocks to chat
  const handleTagBlock = useCallback((type: string, blockContent: string, label: string, metadata: any) => {
    const event = new CustomEvent('mention-to-ai', {
      detail: {
        type,
        content: blockContent,
        label,
        path: filePath,
        metadata: {
          ...metadata,
          path: filePath,
          source: 'markdown-preview',
        },
      },
    });
    window.dispatchEvent(event);
  }, [filePath]);

  // Text selection handler & dismiss listeners
  useEffect(() => {
    const handleMouseUp = () => {
      setTimeout(() => {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || !containerRef.current) {
          return;
        }

        const text = selection.toString().trim();
        if (!text) {
          setSelectionToolbar(null);
          return;
        }

        const range = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        if (!range) {
          setSelectionToolbar(null);
          return;
        }

        const container = containerRef.current;
        if (!container.contains(range.commonAncestorContainer) && !range.intersectsNode?.(container)) {
          return;
        }

        const rect = range.getBoundingClientRect();
        if (rect && (rect.width > 0 || rect.height > 0)) {
          setSelectionToolbar({
            x: rect.left + rect.width / 2,
            y: rect.top,
            text,
          });
        }
      }, 15);
    };

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('[data-ask-arc-popup]')) {
        return;
      }
      setSelectionToolbar(null);
    };

    document.addEventListener('mouseup', handleMouseUp);
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      document.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, []);

  // Get custom markdown renderers
  const markdownComponents = useMarkdownComponents({
    content,
    filePath,
    handleTagBlock,
    setSelectedImage,
  });

  // ── YouTube Transcript Fast Path ──────────────────────────────────────────
  if (ytDoc) {
    return (
      <div
        className={`yt-transcript-container w-full max-w-full overflow-x-hidden px-3 py-4 select-text ${className}`}
        style={{ fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', userSelect: 'text' }}
      >
        <YouTubeTranscriptView
          doc={ytDoc}
          filePath={filePath}
          onTagToChat={(tagContent, label) => {
            window.dispatchEvent(new CustomEvent('mention-to-ai', {
              detail: {
                type: 'text',
                content: tagContent,
                label,
                path: filePath,
                metadata: { path: filePath, source: 'yt-transcript-view' },
              },
            }));
          }}
        />
      </div>
    );
  }

  // ── Stable Memoized Render Tree ───────────────────────────────────────────
  const renderedMarkdownContent = useMemo(() => {
    const preprocessed = preprocessMarkdown(content);
    const tokens = tokenizeGenerativeStream(preprocessed, false);

    const renderedSections: React.ReactNode[] = [];
    let imageBuffer: string[] = [];

    const flushImages = () => {
      if (imageBuffer.length > 0) {
        renderedSections.push(<TechnicalImageGrid key={`grid-${renderedSections.length}`} paths={[...imageBuffer]} />);
        imageBuffer = [];
      }
    };

    tokens.forEach((token, i) => {
      const part = token.raw;
      if (!part || part.trim() === '') return;
      const type = token.type;

      if (type === 'upcoming') return;

      if (type === 'image') {
        const path = part.replace('[[TECHNICAL_IMAGE:', '').replace(']]', '').trim();
        imageBuffer.push(path);
        return;
      }

      flushImages();

      // KaTeX display math ($$ ... $$)
      if (type === 'katex') {
        renderedSections.push(
          <ReactMarkdown
            key={`katex-${i}`}
            remarkPlugins={[remarkGfm, remarkMath]}
            rehypePlugins={[rehypeKatex]}
            components={markdownComponents as any}
          >
            {part}
          </ReactMarkdown>
        );
        return;
      }

      // Generative UI (<arc-ui> / ```arc-ui / <ui>)
      if (type === 'arc-ui') {
        const uiContent = cleanUiSnippet(part);
        renderedSections.push(
          <HtmlRenderBlock
            key={`arc-ui-${i}`}
            raw={part}
            isComplete={token.isComplete}
            customTitle={token.title}
            tagLabel={token.title || 'arc-ui'}
            onTag={() => handleTagBlock('html', uiContent, token.title || 'arc-ui', { source: 'markdown-preview' })}
          />
        );
        return;
      }

      // <html_render> / <html-render> tags
      if (type === 'html-render') {
        const htmlContent = cleanUiSnippet(part);
        renderedSections.push(
          <HtmlRenderBlock
            key={`html-tag-${i}`}
            raw={part}
            isComplete={token.isComplete}
            customTitle={token.title}
            tagLabel={token.title || 'HTML5 Widget'}
            onTag={() => handleTagBlock('html', htmlContent, token.title || 'HTML5 Widget', { source: 'markdown-preview' })}
          />
        );
        return;
      }

      // Structural Diagrams (<mermaid> / ```mermaid)
      if (type === 'mermaid') {
        const mermaidContent = part
          .replace(/^<\s*mermaid(?:\s+[^>]*)?>\s*/i, '')
          .replace(/\s*<\/\s*mermaid\s*>\s*$/i, '')
          .replace(/^```[mM]ermaid\r?\n?/i, '')
          .replace(/\r?\n?```$/i, '')
          .trim();
        renderedSections.push(
          <div key={`mermaid-${i}`} className="my-3 w-full overflow-hidden">
            <MermaidDiagram
              chart={mermaidContent}
              className="!bg-transparent !border-0 !shadow-none !mb-0"
              onTag={() => handleTagBlock('mermaid', mermaidContent, 'Mermaid Diagram', { source: 'markdown-preview' })}
            />
          </div>
        );
        return;
      }

      // Technical Visualization Engine (<viz> / ```viz)
      if (type === 'viz') {
        const vizJson = part
          .replace(/^<\s*viz(?:\s+[^>]*)?>\s*/i, '')
          .replace(/\s*<\/\s*viz\s*>\s*$/i, '')
          .replace(/^```(?:viz|waveform|circuit|timing|pid|simulation|system)\r?\n?/i, '')
          .replace(/\r?\n?```$/i, '')
          .trim();
        renderedSections.push(
          <VizBlock
            key={`viz-${i}`}
            raw={vizJson}
            onTag={() => handleTagBlock('viz', vizJson, 'Technical Visualization', { source: 'markdown-preview' })}
          />
        );
        return;
      }

      // Quantitative Charts (<chart> / ```chart)
      if (type === 'chart') {
        const chartJson = part
          .replace(/^<\s*chart(?:\s+[^>]*)?>\s*/i, '')
          .replace(/\s*<\/\s*chart\s*>\s*$/i, '')
          .replace(/^```(?:arc-)?chart\r?\n?/i, '')
          .replace(/\r?\n?```$/i, '')
          .trim();
        renderedSections.push(<ChartBlock key={`chart-${i}`} raw={chartJson} onTag={() => handleTagBlock('chart', chartJson, 'Metric Chart', { source: 'markdown-preview' })} />);
        return;
      }

      // <chart-file>path</chart-file>
      if (type === 'chart-file') {
        const filePath = part
          .replace(/^<\s*chart-file(?:\s+[^>]*)?>\s*/i, '')
          .replace(/\s*<\/\s*chart-file\s*>\s*$/i, '')
          .trim();
        renderedSections.push(<ChartFileBlock key={`chart-file-${i}`} path={filePath} />);
        return;
      }

      // Sourcing Suggest Product Cards (<suggest>)
      if (type === 'suggest') {
        try {
          const rawJson = part.replace(/^<\s*suggest(?:\s+[^>]*)?>/i, '').replace(/<\/\s*suggest\s*>$/i, '').trim();
          const data = JSON.parse(rawJson);
          renderedSections.push(
            <AgentProduct
              key={`suggest-${i}`}
              dataString={data.id || data.handle || data.product_id}
              titleHint={data.title || data.name || data.part_name || data.product_name}
              priceHint={data.price}
              imageHint={data.image || data.image_url}
              vendorHint={data.source || data.vendor}
              linkHint={data.link || data.url}
            />
          );
        } catch {
          renderedSections.push(<code key={`err-suggest-${i}`} className="text-red-400">Invalid Suggest Tag</code>);
        }
        return;
      }

      // BOM Baskets (<basket>)
      if (type === 'basket') {
        try {
          const rawJson = part.replace(/^<\s*basket(?:\s+[^>]*)?>/i, '').replace(/<\/\s*basket\s*>$/i, '').trim();
          const data = JSON.parse(rawJson);
          renderedSections.push(
            <AgentBasket
              key={`basket-${i}`}
              name={data.id || data.name || data.title || 'Hardware Bundle'}
              itemsData={data.items}
              idsString={typeof data.items?.[0] === 'string' ? data.items.join(',') : undefined}
            />
          );
        } catch {
          renderedSections.push(<code key={`err-basket-${i}`} className="text-red-400">Invalid Basket Tag</code>);
        }
        return;
      }

      // [[ITEM:id|vendor|title|price|image]]
      if (type === 'item' || part.startsWith('[[ITEM:')) {
        const raw = part.replace('[[ITEM:', '').replace(']]', '').trim();
        const [id, vendor, title, price, image] = raw.split('|');
        renderedSections.push(
          <AgentProduct
            key={`item-${i}-${id || vendor}`}
            dataString={id}
            vendorHint={vendor}
            titleHint={title}
            priceHint={price}
            imageHint={image}
          />
        );
        return;
      }

      // [[BASKET:name|ids]]
      if (part.startsWith('[[BASKET:')) {
        const raw = part.replace('[[BASKET:', '').replace(']]', '').trim();
        const [name, ids] = raw.split('|');
        renderedSections.push(<AgentBasket key={`basket-${i}`} name={name} idsString={ids} />);
        return;
      }

      // <agui> tag
      if (type === 'agui' || part.startsWith('<agui>')) {
        const aguiContent = part.replace(/^<\s*agui(?:\s+[^>]*)?>/i, '').replace(/<\/\s*agui\s*>$/i, '').trim();
        renderedSections.push(<AGUIRenderer key={`agui-tag-${i}`} content={aguiContent} />);
        return;
      }

      // <added> tag
      if (type === 'added' || part.startsWith('<added>')) {
        const inner = part.replace(/^<\s*added(?:\s+[^>]*)?>/i, '').replace(/<\/\s*added\s*>$/i, '').trim();
        renderedSections.push(
          <div key={`added-${i}`} className="text-emerald-400 bg-emerald-500/10 px-3 py-2 rounded-xl my-2 whitespace-pre-wrap border-0">
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkMath]}
              rehypePlugins={[rehypeKatex]}
              components={markdownComponents as any}
            >
              {inner}
            </ReactMarkdown>
          </div>
        );
        return;
      }

      // <removed> tag
      if (type === 'removed' || part.startsWith('<removed>')) {
        const inner = part.replace(/^<\s*removed(?:\s+[^>]*)?>/i, '').replace(/<\/\s*removed\s*>$/i, '').trim();
        renderedSections.push(
          <div key={`removed-${i}`} className="text-red-400 bg-red-500/10 px-3 py-2 rounded-xl my-2 line-through whitespace-pre-wrap border-0">
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkMath]}
              rehypePlugins={[rehypeKatex]}
              components={markdownComponents as any}
            >
              {inner}
            </ReactMarkdown>
          </div>
        );
        return;
      }

      // Standard Markdown Body
      renderedSections.push(
        <ReactMarkdown
          key={`md-${i}`}
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={[rehypeRaw, rehypeKatex]}
          components={markdownComponents as any}
        >
          {normalizeInlineIconTags(part)}
        </ReactMarkdown>
      );
    });

    flushImages();
    return renderedSections;
  }, [content, markdownComponents, handleTagBlock]);

  return (
    <div
      ref={containerRef}
      
      className={`markdown-body ${className} selection:bg-primary/25 selection:text-text-primary select-text relative px-6 py-6 w-full max-w-5xl mx-auto min-h-full bg-transparent text-text-primary`}
      style={{
        userSelect: 'text',
        cursor: 'text',
        fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      }}
    >
      {renderedMarkdownContent}

      {/* Floating Selection Toolbar */}
      {selectionToolbar && (
        <MarkdownSelectionToolbar
          x={selectionToolbar.x}
          y={selectionToolbar.y}
          text={selectionToolbar.text}
          filePath={filePath}
          onTagBlock={handleTagBlock}
          onClose={() => setSelectionToolbar(null)}
        />
      )}

      {/* Image Lightbox */}
      {selectedImage && (
        <MarkdownImageLightbox
          src={selectedImage.src}
          alt={selectedImage.alt}
          onClose={() => setSelectedImage(null)}
        />
      )}
    </div>
  );
}, (prev, next) => {
  return prev.content === next.content && prev.filePath === next.filePath && prev.className === next.className;
});

// ============================================================================
// EMPTY STATE
// ============================================================================

export const MarkdownPreviewEmpty: React.FC<{ message?: string }> = ({
  message = 'No content to preview',
}) => (
  <div className="flex flex-col items-center justify-center h-full text-text-tertiary opacity-60">
    <span className="material-symbols-outlined text-4xl mb-2">description</span>
    <span className="text-xs">{message}</span>
  </div>
);

export default MarkdownPreview;
