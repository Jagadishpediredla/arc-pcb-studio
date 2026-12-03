import { MarkdownImage } from '../../Chat/structured/MarkdownImage';
/**
 * MarkdownComponents.tsx
 * Custom component renderers for ReactMarkdown.
 * Renders headers, code blocks with syntax highlighting/live preview, tables,
 * alerts, file pills, charts, and interactive technical components.
 */

import React, { useMemo } from 'react';
import { MermaidDiagram } from '../../Markdown/MermaidDiagram';
import { ChartBlock } from '../../Markdown/ChartBlock';
import { ChartFileBlock } from '../../Markdown/ChartFileBlock';
import { VizBlock } from '../../Markdown/Viz';
import { HtmlRenderBlock } from '../../Markdown/HtmlRenderBlock';
import { AGUIRenderer } from '../../../AGUI/renderers/AGUI_Renderer';
import { AgentProduct } from '../../Chat/AgentProduct';
import { AgentBasket } from '../../Chat/AgentBasket';
import { extractText, getSectionScope, getRawContent } from './markdownAstUtils';
import { MarkdownAlertBlock } from './MarkdownAlertBlock';
import { MarkdownCodeBlock } from './MarkdownCodeBlock';
import { UrlFavicon, openExternalBrowser } from '../../../utils/brandIcons';
import { UiNavActionButton } from '../../Chat/structured/UiNavActionButton';
import { executeArcUiNavCommand, parseActionHref } from '../../../services/tools/executor/mcp/uiNavCommandBridge';

// Re-export FilePill for external consumption if needed
export { FilePill } from './MarkdownFilePill';

// ── Markdown Components Builder Hook ───────────────────────────────────────

interface UseMarkdownComponentsProps {
  content: string;
  filePath: string;
  handleTagBlock: (type: string, blockContent: string, label: string, metadata: any) => void;
  setSelectedImage: (img: { src: string; alt: string } | null) => void;
}

export const useMarkdownComponents = ({
  content,
  filePath,
  handleTagBlock,
  setSelectedImage,
}: UseMarkdownComponentsProps) => {
  return useMemo(() => ({
    // Headings
    h1: ({ children, node }: any) => {
      const label = `Section: ${extractText(children)}`;
      const scope = getSectionScope(node, content);
      return (
        <h1 className="group relative text-[2rem] font-bold tracking-tight text-primary-bright mb-6 mt-6 flex items-center gap-3">
          {children}
          <button
            onClick={() => handleTagBlock('text', scope.text, label, { lineStart: scope.lineStart, lineEnd: scope.lineEnd })}
            className="opacity-0 group-hover:opacity-40 hover:!opacity-100 transition-opacity p-1 text-icon-muted hover:text-text-primary border-0 bg-transparent cursor-pointer"
            data-tooltip="Tag Section to Chat"
          >
            <span className="material-symbols-outlined text-[18px]">add_comment</span>
          </button>
        </h1>
      );
    },
    h2: ({ children, node }: any) => {
      const label = `Section: ${extractText(children)}`;
      const scope = getSectionScope(node, content);
      return (
        <h2 className="group relative text-[1.4rem] font-bold tracking-tight text-text-primary mb-4 mt-8 flex items-center gap-2 border-b border-border-dim pb-2">
          {children}
          <button
            onClick={() => handleTagBlock('text', scope.text, label, { lineStart: scope.lineStart, lineEnd: scope.lineEnd })}
            className="opacity-0 group-hover:opacity-40 hover:!opacity-100 transition-opacity p-1 text-icon-muted hover:text-text-primary border-0 bg-transparent cursor-pointer"
            data-tooltip="Tag Section to Chat"
          >
            <span className="material-symbols-outlined text-[16px]">add_comment</span>
          </button>
        </h2>
      );
    },
    h3: ({ children, node }: any) => {
      const label = `Section: ${extractText(children)}`;
      const scope = getSectionScope(node, content);
      return (
        <h3 className="group relative text-[1.15rem] font-semibold text-text-primary mb-3 mt-6 flex items-center gap-2">
          {children}
          <button
            onClick={() => handleTagBlock('text', scope.text, label, { lineStart: scope.lineStart, lineEnd: scope.lineEnd })}
            className="opacity-0 group-hover:opacity-40 hover:!opacity-100 transition-opacity p-1 text-icon-muted hover:text-text-primary border-0 bg-transparent cursor-pointer"
            data-tooltip="Tag Section to Chat"
          >
            <span className="material-symbols-outlined text-[15px]">add_comment</span>
          </button>
        </h3>
      );
    },
    h4: ({ children, node }: any) => {
      const label = `Section: ${extractText(children)}`;
      const scope = getSectionScope(node, content);
      return (
        <h4 className="group relative text-[1rem] font-semibold text-text-secondary mb-2 mt-5 flex items-center gap-2">
          {children}
          <button
            onClick={() => handleTagBlock('text', scope.text, label, { lineStart: scope.lineStart, lineEnd: scope.lineEnd })}
            className="opacity-0 group-hover:opacity-40 hover:!opacity-100 transition-opacity p-1 text-icon-muted hover:text-text-primary border-0 bg-transparent cursor-pointer"
            data-tooltip="Tag Section to Chat"
          >
            <span className="material-symbols-outlined text-[14px]">add_comment</span>
          </button>
        </h4>
      );
    },
    h5: ({ children, node }: any) => {
      const label = `Section: ${extractText(children)}`;
      const scope = getSectionScope(node, content);
      return (
        <h5 className="group relative text-[0.85rem] font-medium text-text-secondary mb-2 mt-4 flex items-center gap-2 uppercase tracking-wide">
          {children}
          <button
            onClick={() => handleTagBlock('text', scope.text, label, { lineStart: scope.lineStart, lineEnd: scope.lineEnd })}
            className="opacity-0 group-hover:opacity-40 hover:!opacity-100 transition-opacity p-1 text-icon-muted hover:text-text-primary border-0 bg-transparent cursor-pointer"
            data-tooltip="Tag Section to Chat"
          >
            <span className="material-symbols-outlined text-[14px]">add_comment</span>
          </button>
        </h5>
      );
    },
    h6: ({ children, node }: any) => {
      const label = `Section: ${extractText(children)}`;
      const scope = getSectionScope(node, content);
      return (
        <h6 className="group relative text-[0.75rem] font-medium text-text-secondary mb-2 mt-4 flex items-center gap-2 uppercase tracking-widest">
          {children}
          <button
            onClick={() => handleTagBlock('text', scope.text, label, { lineStart: scope.lineStart, lineEnd: scope.lineEnd })}
            className="opacity-0 group-hover:opacity-40 hover:!opacity-100 transition-opacity p-1 text-icon-muted hover:text-text-primary border-0 bg-transparent cursor-pointer"
            data-tooltip="Tag Section to Chat"
          >
            <span className="material-symbols-outlined text-[14px]">add_comment</span>
          </button>
        </h6>
      );
    },

    // Paragraphs
    p: ({ children }: any) => {
      const childrenArray = React.Children.toArray(children);
      const hasBlock = childrenArray.some((child: any) => {
        if (!child || !child.type) return false;
        const type = child.type;
        if (typeof type === 'string') {
          return ['div', 'pre', 'blockquote', 'table', 'ul', 'ol', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(type);
        }
        // Custom component elements (Alerts, code blocks, cards, etc.) render block containers
        return typeof type === 'function' || typeof type === 'object';
      });

      if (hasBlock) {
        return (
          <div className="mb-4 last:mb-0 text-[13.5px] leading-relaxed text-text-primary font-normal tracking-tight">
            {children}
          </div>
        );
      }

      return (
        <p className="mb-3 last:mb-0 text-[13.5px] leading-relaxed text-text-primary font-normal tracking-tight">
          {children}
        </p>
      );
    },

    // Lists
    ul: ({ children }: any) => (
      <ul className="mb-5 mt-2 pl-6 space-y-2 text-[13.5px] text-text-primary list-none group/ul font-normal">
        {children}
      </ul>
    ),
    ol: ({ children }: any) => (
      <ol className="mb-5 mt-2 pl-6 space-y-2 text-[13.5px] text-text-primary list-decimal marker:text-primary marker:font-bold marker:text-[11px] font-normal">
        {children}
      </ol>
    ),

    // Code blocks & embedded previews
    code: ({ inline, className: codeClassName, children, node }: any) => (
      <MarkdownCodeBlock
        inline={inline}
        className={codeClassName}
        node={node}
        content={content}
        handleTagBlock={handleTagBlock}
      >
        {children}
      </MarkdownCodeBlock>
    ),

    // Blockquotes and Alerts
    blockquote: ({ children, node }: any) => (
      <MarkdownAlertBlock
        node={node}
        content={content}
        handleTagBlock={handleTagBlock}
      >
        {children}
      </MarkdownAlertBlock>
    ),

    // Images
    img: ({ src, alt, node }: any) => (
      <div className="my-6 w-full flex flex-col items-center">
        <div className="w-full max-w-2xl relative">
          <MarkdownImage src={src} alt={alt} />
        </div>
      </div>
    ),

    // Task lists and bullet items
    li: ({ children, checked, index, ordered }: any) => {
      const isTask = checked !== undefined && checked !== null;
      const numberLabel = `${(typeof index === 'number' ? index : 0) + 1}.`;
      return (
        <li className="my-1.5 flex items-start gap-3 leading-relaxed group/li">
          {isTask ? (
            <>
              <div className="pt-[3px] flex-shrink-0">
                <span className={`material-symbols-outlined text-[18px] transition-all transform group-hover/li:scale-110 ${checked ? 'text-primary-bright' : 'text-text-tertiary'}`}>
                  {checked ? 'check_box' : 'check_box_outline_blank'}
                </span>
              </div>
              <div className={`min-w-0 flex-1 ${checked ? 'line-through text-text-tertiary italic' : 'text-text-primary'}`}>
                {children}
              </div>
            </>
          ) : (
            <>
              {ordered ? (
                <span className="min-w-[20px] pt-[2.5px] text-[11px] font-bold text-primary-bright/80">{numberLabel}</span>
              ) : (
                <div className="pt-[8.5px] flex-shrink-0">
                  <div className="w-[5px] h-[5px] rounded-[1.5px] bg-sky-400/50 group-hover/li:bg-sky-400 transition-all duration-300" />
                </div>
              )}
              <div className="min-w-0 flex-1 text-text-primary">{children}</div>
            </>
          )}
        </li>
      );
    },

    // Tables
    table: ({ children, node }: any) => {
      const raw = getRawContent(node, content);
      return (
        <div className="group relative my-8 w-full overflow-hidden rounded-xl bg-card shadow-card">
          <div className="absolute top-3 right-3 opacity-0 group-hover:opacity-100 transition-opacity z-20">
            <button
              onClick={() => {
                handleTagBlock('table', raw, 'Table Data', {
                  lineStart: node?.position?.start?.line,
                  lineEnd: node?.position?.end?.line,
                });
              }}
              className="flex items-center justify-center w-7 h-7 text-icon-muted hover:text-text-primary transition-all border-0 bg-transparent cursor-pointer"
              data-tooltip="Tag Table to Chat"
            >
              <span className="material-symbols-outlined text-[16px]">add_comment</span>
            </button>
          </div>
          <div className="overflow-x-auto overflow-y-hidden [overscroll-behavior-y:auto] overscroll-x-contain basket-scroll-x pb-1.5">
            <table className="w-full max-w-full text-left text-[12.5px] border-collapse table-auto">
              {children}
            </table>
          </div>
        </div>
      );
    },
    thead: ({ children }: any) => (
      <thead className="bg-elevated border-none">
        {children}
      </thead>
    ),
    th: ({ children }: any) => (
      <th className="px-3 py-2.5 font-semibold text-text-primary uppercase tracking-wider text-[11px] whitespace-normal [overflow-wrap:anywhere] text-left align-middle select-none border-none">
        {children}
      </th>
    ),
    tbody: ({ children }: any) => (
      <tbody className="border-none">
        {children}
      </tbody>
    ),
    tr: ({ children }: any) => (
      <tr className="border-none even:bg-bg-hover/40 odd:bg-transparent hover:bg-bg-hover transition-colors">
        {children}
      </tr>
    ),
    td: ({ children }: any) => (
      <td className="px-3 py-2.5 text-text-primary leading-relaxed font-normal whitespace-normal break-words [overflow-wrap:anywhere] max-w-[280px] align-top border-none">
        {children}
      </td>
    ),

    // Links & Mentions
    a: ({ href, children }: any) => {
      const url = href || '';
      if (url.startsWith('mention:') || url.startsWith('product:')) {
        const rawId = url.replace(/^(mention:|product:)/, '');
        const [actualId, vendor, title] = rawId.split('|');
        return <AgentProduct dataString={actualId} vendorHint={vendor} titleHint={title} />;
      }
      if (url.startsWith('basket_link:')) {
        const raw = url.replace('basket_link:', '');
        const [name, ids] = raw.split('|');
        return <AgentBasket name={name} idsString={ids} />;
      }
      const parsedAction = parseActionHref(url);
      if (parsedAction) {
        return (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              void executeArcUiNavCommand(parsedAction);
            }}
            className="inline-flex items-center gap-1 rounded-md border-0 bg-card hover:bg-elevated px-2 py-0.5 text-[12px] font-medium text-primary-bright hover:text-sky-300 cursor-pointer transition-colors mx-0.5 align-baseline shadow-sm"
            title={parsedAction.location || url}
          >
            <span className="material-symbols-outlined text-[13px] leading-none">near_me</span>
            <span>{children}</span>
          </button>
        );
      }
      return (
        <a
          href={url}
          onClick={(e) => {
            e.preventDefault();
            openExternalBrowser(url);
          }}
          className="inline text-primary-bright hover:text-sky-300 font-medium no-underline hover:underline underline-offset-4 decoration-sky-400/60 transition-colors cursor-pointer group/link align-baseline"
          title={url}
        >
          <span className="inline-flex items-center align-middle mr-1 -translate-y-[1px] select-none">
            <UrlFavicon url={url} className="w-3.5 h-3.5 inline-block" />
          </span>
          <span className="inline">{children}</span>
          <span className="inline-flex items-center align-middle ml-0.5 text-primary-bright/60 group-hover/link:text-sky-300 -translate-y-[1px] select-none">
            <span className="material-symbols-outlined text-[12px] leading-none">open_in_new</span>
          </span>
        </a>
      );
    },

    // Horizontal rule
    hr: () => <hr className="border-border-dim my-8" />,

    // Typography tags
    strong: ({ children }: any) => <strong className="font-bold text-text-primary">{children}</strong>,
    em: ({ children }: any) => <em className="italic text-text-primary">{children}</em>,

    // Task inputs
    input: ({ checked }: any) => (
      <div className={`mr-2 inline-flex h-4 w-4 shrink-0 cursor-default items-center justify-center rounded border transition-all ${checked ? 'border-primary bg-primary text-on-primary' : 'border-border bg-elevated'}`}>
        {checked && <span className="material-symbols-outlined text-[12px] font-bold">check</span>}
      </div>
    ),

    // Math & custom tags
    span: ({ className, children }: any) => {
      return <span className={className}>{children}</span>;
    },
    div: ({ className, children }: any) => {
      return <div className={className}>{children}</div>;
    },
    added: ({ children }: any) => (
      <div className="text-emerald-400 bg-emerald-500/10 px-3 py-2 rounded-lg my-2 whitespace-pre-wrap">
        {children}
      </div>
    ),
    removed: ({ children }: any) => (
      <div className="text-red-400 bg-red-500/10 px-3 py-2 rounded-lg my-2 line-through whitespace-pre-wrap">
        {children}
      </div>
    ),
    agui: ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <AGUIRenderer content={rawContent} />;
    },
    basket: ({ children }: any) => {
      const rawContent = extractText(children);
      try {
        const data = JSON.parse(rawContent.trim());
        return <AgentBasket name={data.id || data.name || data.title || 'Hardware Bundle'} itemsData={data.items} idsString={typeof data.items?.[0] === 'string' ? data.items.join(',') : undefined} />;
      } catch {
        return <code className="text-red-400">Invalid Basket Tag</code>;
      }
    },
    suggest: ({ children }: any) => {
      const rawContent = extractText(children);
      try {
        const data = JSON.parse(rawContent.trim());
        return (
          <AgentProduct
            dataString={data.id || data.handle || data.product_id}
            titleHint={data.title || data.name || data.part_name || data.product_name}
            priceHint={data.price}
            imageHint={data.image || data.image_url}
            vendorHint={data.source || data.vendor}
            linkHint={data.link || data.url}
          />
        );
      } catch {
        return <code className="text-red-400">Invalid Suggest Tag</code>;
      }
    },
    chart: ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <ChartBlock raw={rawContent.trim()} />;
    },
    'chart-file': ({ children }: any) => {
      const rawPath = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <ChartFileBlock path={rawPath.trim()} />;
    },
    viz: ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <VizBlock raw={rawContent.trim()} />;
    },
    waveform: ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <VizBlock raw={rawContent.trim()} />;
    },
    html_render: ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <HtmlRenderBlock raw={rawContent.trim()} tagLabel="HTML5 Widget" />;
    },
    'html-render': ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <HtmlRenderBlock raw={rawContent.trim()} tagLabel="HTML5 Widget" />;
    },
    arc_ui: ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <HtmlRenderBlock raw={rawContent.trim()} tagLabel="arc-ui" />;
    },
    'arc-ui': ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <HtmlRenderBlock raw={rawContent.trim()} tagLabel="arc-ui" />;
    },
    ui: ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <HtmlRenderBlock raw={rawContent.trim()} tagLabel="arc-ui" />;
    },
    'ui-nav': ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <UiNavActionButton raw={`<ui-nav>${rawContent.trim()}</ui-nav>`} />;
    },
    'arc-nav': ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return <UiNavActionButton raw={`<arc-nav>${rawContent.trim()}</arc-nav>`} />;
    },
    mermaid: ({ children }: any) => {
      const rawContent = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
      return (
        <div className="my-3 w-full overflow-hidden">
          <MermaidDiagram chart={rawContent.trim()} className="!bg-transparent !border-0 !shadow-none !mb-0" />
        </div>
      );
    },
  }), [content, filePath, handleTagBlock, setSelectedImage]);
};
