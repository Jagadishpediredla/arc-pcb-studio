/**
 * MarkdownCodeBlock.tsx
 * Specialized code block renderer supporting syntax highlighting,
 * inline chips, Mermaid diagrams, charts, and file pill detection.
 */

import React from 'react';
import { MermaidDiagram } from '../../Markdown/MermaidDiagram';
import { ChartBlock } from '../../Markdown/ChartBlock';
import { VizBlock } from '../../Markdown/Viz';
import { HtmlRenderBlock } from '../../Markdown/HtmlRenderBlock';
import { AGUIRenderer } from '../../../AGUI/renderers/AGUI_Renderer';
import {
  MonoIcon,
  FILE_PATH_REGEX,
  FOLDER_PATH_REGEX,
  ICON_TOKEN_REGEX,
} from '../../../utils/fileIcons';
import { extractText, getRawContent } from './markdownAstUtils';
import { FilePill } from './MarkdownFilePill';
import { CodeBlock } from '../../Chat/CodeBlock';

interface MarkdownCodeBlockProps {
  inline?: boolean;
  className?: string;
  children: any;
  node: any;
  content: string;
  handleTagBlock: (type: string, blockContent: string, label: string, metadata: any) => void;
}

export const MarkdownCodeBlock: React.FC<MarkdownCodeBlockProps> = ({
  inline,
  className: codeClassName,
  children,
  node,
  content,
  handleTagBlock,
}) => {
  const classes = codeClassName || '';
  const languageMatch = classes.match(/language-([a-zA-Z0-9._-]+)/);
  const language = languageMatch ? languageMatch[1] : '';
  const rawCode = extractText(children);
  const lineStart = node?.position?.start?.line;
  const lineEnd = node?.position?.end?.line;

  const isMermaid = language === 'mermaid' ||
    /^(graph|flowchart|sequenceDiagram|stateDiagram|classDiagram|pie|gantt|erDiagram|journey|c4Context|mindmap|timeline)/i.test(rawCode.trim());
  const isChart = language === 'chart' || language === 'arc-chart';
  const isProcessed = typeof children !== 'string' && !isMermaid && !isChart;
  const codeContent = isProcessed ? children : rawCode.replace(/\n$/, '');

  if (isMermaid) {
    return (
      <div className="my-2.5 w-full overflow-hidden">
        <MermaidDiagram
          chart={rawCode}
          className="!bg-transparent !border-0 !shadow-none !mb-0"
          onTag={() => {
            const raw = getRawContent(node, content);
            handleTagBlock('mermaid', raw, 'Mermaid Diagram', { language: 'mermaid', lineStart, lineEnd });
          }}
        />
      </div>
    );
  }

  if (isChart) return <ChartBlock raw={rawCode} />;
  if (['viz', 'waveform', 'circuit', 'timing', 'pid', 'simulation', 'system'].includes(language)) {
    return <VizBlock raw={rawCode} />;
  }
  if (['arc-ui', 'arc_ui', 'ui', 'html-render', 'html-preview', 'interactive-html'].includes(language)) {
    return <HtmlRenderBlock raw={rawCode} tagLabel="arc-ui" />;
  }
  if (language === 'agui') return <AGUIRenderer content={rawCode} />;

  if (!codeClassName && ICON_TOKEN_REGEX.test(rawCode)) {
    return <MonoIcon name={rawCode} className="mx-0.5 text-icon-main" />;
  }
  if (!codeClassName && FILE_PATH_REGEX.test(rawCode)) {
    return <FilePill filename={rawCode} />;
  }
  if (!codeClassName && FOLDER_PATH_REGEX.test(rawCode)) {
    return <FilePill filename={rawCode} isFolder />;
  }

  const isActuallyInline = inline || (!language && !rawCode.includes('\n') && rawCode.length < 200);

  if (isActuallyInline) {
    return (
      <code className="text-[12.5px] font-sans text-sky-400 font-semibold inline align-baseline !bg-transparent !p-0 !border-0 !shadow-none !rounded-none">
        {children}
      </code>
    );
  }

  return (
    <div className="relative mb-6">
      <CodeBlock className={codeClassName}>
        {codeContent}
      </CodeBlock>
    </div>
  );
};
