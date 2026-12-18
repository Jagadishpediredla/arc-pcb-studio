import { MarkdownImage } from './MarkdownImage';
import React from 'react';
import { AlertBox, extractText, cleanAlertChildren, ALERT_TAG_REGEX } from './AlertBox';
import { FilePill } from './FilePill';
import { TableBlock, handleTagBlock } from './TableBlock';
import { resolveLocalSrc } from './resolveLocalSrc';
import { CodeBlock } from '../CodeBlock';
import { MermaidDiagram } from '../../Markdown/MermaidDiagram';
import { ChartBlock } from '../../Markdown/ChartBlock';
import { AGUIRenderer } from '../../../AGUI/renderers/AGUI_Renderer';
import { AgentProduct } from '../AgentProduct';
import { VizBlock } from '../../Markdown/Viz';
import { HtmlRenderBlock } from '../../Markdown/HtmlRenderBlock';
import InlineToolGroup from '../InlineToolGroup';
import { AgentStep } from '../../../types';
import { UrlFavicon, openExternalBrowser } from '../../../utils/brandIcons';
import { executeArcUiNavCommand, parseActionHref } from '../../../services/tools/executor/mcp/uiNavCommandBridge';
import {
    FileIcon,
    MonoIcon,
    FILE_PATH_REGEX,
    FOLDER_PATH_REGEX,
    ICON_TOKEN_REGEX,
} from '../../../utils/fileIcons';

export const markdownComponents = (onApplyCode?: (code: string, language: string) => void, isStreaming?: boolean) => ({
    h1({ children }: any) {
        return (
            <h1 className="flex items-center gap-2 mt-7 mb-3 text-[16.5px] font-semibold tracking-[-0.3px] text-text-primary w-full border-b border-border-dim pb-2">
                {children}
            </h1>
        );
    },

    h2({ children }: any) {
        return (
            <h2 className="mt-6 mb-2.5 flex items-center gap-2 text-[14.5px] font-semibold text-text-primary w-full tracking-[-0.2px]">
                {children}
            </h2>
        );
    },

    h3({ children }: any) {
        return (
            <h3 className="mt-5 mb-2 flex items-center gap-2 text-[13.5px] font-semibold text-text-primary tracking-[-0.2px]">
                {children}
            </h3>
        );
    },

    h4({ children }: any) {
        return (
            <h4 className="mt-4 mb-1.5 flex items-center gap-2 text-[13px] font-medium text-text-secondary tracking-tight">
                {children}
            </h4>
        );
    },

    p({ children, node }: any) {
        const text = extractText(children);
        const alertMatch = text.match(ALERT_TAG_REGEX);
        if (alertMatch) {
            const type = alertMatch[1].toUpperCase();
            return <AlertBox type={type}>{cleanAlertChildren(children)}</AlertBox>;
        }
        const hasBlockChild =
            Boolean(
                node?.children?.some((c: any) => {
                    if (!c || c.type !== 'element') return false;
                    const tag = c.tagName;
                    if (['img', 'div', 'pre', 'table', 'blockquote', 'ul', 'ol', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag)) {
                        return true;
                    }
                    if (tag === 'a' && String(c.properties?.href || '').startsWith('product:')) {
                        return true;
                    }
                    if (tag === 'code' && String(c.properties?.className || '').includes('language-')) {
                        return true;
                    }
                    return false;
                })
            ) ||
            React.Children.toArray(children).some(
                (child: any) =>
                    React.isValidElement(child) &&
                    (child.type === 'div' || child.type === MarkdownImage || child.type === AgentProduct || child.type === AlertBox)
            );
        if (hasBlockChild) {
            return <div className="mb-3.5 last:mb-0 leading-[1.82] text-[13.5px] font-normal text-text-primary">{children}</div>;
        }
        return <p className="mb-3.5 last:mb-0 leading-[1.82] text-[13.5px] font-normal text-text-primary">{children}</p>;
    },

    strong({ children }: any) {
        return <strong className="font-semibold text-text-primary">{children}</strong>;
    },

    em({ children }: any) {
        return <em className="italic text-text-secondary">{children}</em>;
    },

    a({ children, href }: any) {
        const url = href || '';

        if (url.startsWith('product:')) {
            const raw = url.replace('product:', '');
            const parts = raw.split('|');
            const id = parts[0] || raw;
            const vendor = parts[1] || undefined;
            const title = parts[2] || undefined;
            const price = parts[3] || undefined;
            const image = parts[4] || undefined;
            const textStr = extractText(children);
            const titleHint = title || (textStr && textStr !== url && !textStr.startsWith('product:') ? textStr : undefined);
            return (
                <AgentProduct 
                    dataString={id} 
                    vendorHint={vendor}
                    titleHint={titleHint}
                    priceHint={price}
                    imageHint={image}
                />
            );
        }

        const parsedAction = parseActionHref(url);
        if (parsedAction) {
            return (
                <button
                    type="button"
                    onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        void executeArcUiNavCommand(parsedAction);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border-0 bg-elevated hover:bg-elevated px-2 py-0.5 text-[12px] font-medium text-primary-bright hover:text-text-primary cursor-pointer transition-colors mx-0.5 align-baseline shadow-sm"
                    title={parsedAction.location || url}
                    data-tooltip={parsedAction.location || url}
                >
                    <span className="material-symbols-outlined text-[13px] leading-none">near_me</span>
                    <span>{children}</span>
                </button>
            );
        }

        const textStr = extractText(children);
        const isFileLink = url.startsWith('file://') || FILE_PATH_REGEX.test(url) || (!url.startsWith('http://') && !url.startsWith('https://') && !url.startsWith('#') && !url.startsWith('mailto:') && (FILE_PATH_REGEX.test(textStr) || FOLDER_PATH_REGEX.test(textStr)));
        if (isFileLink) {
            const rawPath = url.replace(/^file:\/\/\/?/i, '');
            const cleanPath = (rawPath && !rawPath.startsWith('http')) ? rawPath : textStr;
            const isFolder = FOLDER_PATH_REGEX.test(cleanPath);
            const handleOpenFile = (e: React.MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                if (isFolder || typeof window === "undefined") return;
                window.dispatchEvent(new CustomEvent('app-action-open_file', {
                    detail: { path: cleanPath }
                }));
            };

            return (
                <button
                    type="button"
                    onClick={handleOpenFile}
                    className="inline text-[13px] font-sans font-medium text-text-primary hover:text-text-primary no-underline hover:underline underline-offset-4 decoration-current cursor-pointer transition-colors bg-transparent p-0 border-0 mx-0.5 group/filelink align-baseline"
                    data-tooltip={isFolder ? `Folder: ${cleanPath}` : `Open in editor: ${cleanPath}`}
                    title={isFolder ? `Folder: ${cleanPath}` : `Open in editor: ${cleanPath}`}
                >
                    <span className="inline-flex items-center align-middle mr-1 -translate-y-[1px] select-none">
                        <FileIcon filename={cleanPath} isDirectory={isFolder} monochrome={false} className="w-3.5 h-3.5" />
                    </span>
                    <span className="inline">{children}</span>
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
                className="inline text-primary-bright hover:text-text-primary font-medium no-underline hover:underline underline-offset-4 decoration-sky-400/60 transition-colors cursor-pointer group/link align-baseline"
                title={url}
                data-tooltip={url}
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

    img({ src, alt }: any) {
        return <MarkdownImage src={src} alt={alt} />;
    },

    ul({ children }: any) {
        return <ul className="list-disc pl-5 space-y-2.5 my-3.5 text-text-primary text-[13.5px] font-normal leading-[1.82] marker:text-text-tertiary">{children}</ul>;
    },

    ol(props: any) {
        const { children, start, node } = props;
        const resolvedStart = start ?? node?.properties?.start;
        return (
            <ol 
                start={resolvedStart} 
                style={{ counterReset: resolvedStart ? `list-counter ${Number(resolvedStart) - 1}` : undefined }} 
                className="list-decimal pl-5 space-y-2.5 my-3.5 text-text-primary text-[13.5px] font-normal leading-[1.82] marker:text-text-secondary"
            >
                {children}
            </ol>
        );
    },

    li(props: any) {
        const { children, className, value } = props;
        const isTask = className?.includes('task-list-item');
        let isChecked = false;
        let isChecklist = isTask;
        const cleanedChildren: React.ReactNode[] = [];

        React.Children.forEach(children, child => {
            if (React.isValidElement(child) && (child.type === 'input' || (child.props as any)?.type === 'checkbox')) {
                isChecklist = true;
                isChecked = Boolean((child.props as any)?.checked);
            } else {
                cleanedChildren.push(child);
            }
        });

        if (isChecklist) {
            return (
                <li className="list-none flex items-start gap-2.5 py-1 text-[13.5px] text-text-primary leading-[1.8] group/task">
                    <span className="shrink-0 mt-1 flex items-center justify-center select-none">
                        {isChecked ? (
                            <svg className="w-4 h-4 text-text-primary" viewBox="0 0 16 16" fill="currentColor">
                                <path fillRule="evenodd" d="M8 15A7 7 0 1 0 8 1a7 7 0 0 0 0 14zm3.854-8.854a.5.5 0 0 0-.708-.708L7.5 9.043 5.854 7.396a.5.5 0 1 0-.708.708l2 2a.5.5 0 0 0 .708 0l4-4z" />
                            </svg>
                        ) : (
                            <svg className="w-4 h-4 text-text-tertiary group-hover/task:text-text-secondary transition-colors" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                                <circle cx="8" cy="8" r="6.5" />
                            </svg>
                        )}
                    </span>
                    <span className={`flex-1 ${isChecked ? 'text-text-primary font-medium' : 'text-text-secondary'}`}>
                        {cleanedChildren}
                    </span>
                </li>
            );
        }

        return <li value={value} className="leading-[1.82] pl-1 py-0.5 text-[13.5px] text-text-primary">{children}</li>;
    },

    code(props: any) {
        const { className, children, inline } = props;
        const language = className?.replace('language-', '') || '';
        const code = String(children ?? '').replace(/\n$/, '');

        const isMermaid = language === 'mermaid' || 
                         /^(graph|flowchart|sequenceDiagram|stateDiagram|classDiagram|pie|gantt|erDiagram|journey|c4Context|mindmap|timeline)/i.test(code.trim());

        if (isMermaid) {
            return (
                <div className="my-4 w-full overflow-hidden">
                    <MermaidDiagram 
                        chart={code} 
                        className="!bg-transparent !border-0 !shadow-none !mb-0" 
                        onTag={() => handleTagBlock('mermaid', code, 'Mermaid Diagram')}
                    />
                </div>
            );
        }

        if (language === 'agui') return <AGUIRenderer content={code} />;
        if (language === 'chart' || language === 'arc-chart') return <ChartBlock raw={code} isStreaming={isStreaming} onTag={() => handleTagBlock('chart', code, 'Metric Chart')} />;

        if (['tool', 'tools', 'tool-call', 'tool_call', 'agent-tool'].includes(language)) {
            try {
                const parsed = JSON.parse(code.trim());
                const rawSteps = Array.isArray(parsed) ? parsed : (parsed.steps || [parsed]);
                const steps: AgentStep[] = rawSteps.map((item: any, idx: number) => ({
                    id: item.id || `fenced-tool-${idx}`,
                    type: 'tool',
                    title: item.title || item.action || item.tool || item.name,
                    tool: item.tool || item.name || 'tool',
                    details: {
                        args: item.args || item.parameters || item.input || {},
                        result: item.result || item.output
                    },
                    status: item.status || 'complete',
                    timestamp: item.timestamp || Date.now()
                }));
                return <InlineToolGroup steps={steps} isStreaming={!!isStreaming} />;
            } catch {
                // fallback to normal code block if invalid JSON
            }
        }

        if (['viz', 'waveform', 'circuit', 'timing', 'pid', 'simulation', 'system'].includes(language)) {
            return <VizBlock raw={code} isStreaming={isStreaming} onTag={() => handleTagBlock('viz', code, 'Technical Visualization')} />;
        }

        if (['html-render', 'html-preview', 'interactive-html', 'arc-ui', 'arc_ui', 'ui'].includes(language)) {
            return <HtmlRenderBlock raw={code} isStreaming={isStreaming} tagLabel="arc-ui" onTag={() => handleTagBlock('html', code, 'arc-ui')} />;
        }

        if (!className && ICON_TOKEN_REGEX.test(code)) {
            return <MonoIcon name={code} className="mx-0.5 text-text-primary" />;
        }

        if (!className && FILE_PATH_REGEX.test(code)) {
            return <FilePill filename={code} />;
        }

        if (!className && FOLDER_PATH_REGEX.test(code)) {
            return <FilePill filename={code} isFolder />;
        }

        if (inline || !className) {
            return (
                <code className="text-accent-amber font-sans text-[12.5px] font-medium bg-transparent p-0 rounded-none border-0 mx-0.5 tracking-tight [overflow-wrap:anywhere] break-normal">
                    {children}
                </code>
            );
        }

        return <CodeBlock className={className} inline={inline} onApply={onApplyCode}>{children}</CodeBlock>;
    },

    table({ children }: any) {
        return <TableBlock>{children}</TableBlock>;
    },

    thead({ children }: any) {
        return <thead className="bg-elevated text-text-primary uppercase text-[11px] tracking-wider font-semibold border-none">{children}</thead>;
    },

    th({ children }: any) {
        return <th className="px-3 py-2.5 font-semibold text-text-primary bg-elevated text-[11px] tracking-wider uppercase whitespace-normal [overflow-wrap:anywhere] text-left align-middle select-none border-none">{children}</th>;
    },

    tbody({ children }: any) {
        return <tbody className="border-none">{children}</tbody>;
    },

    tr({ children }: any) {
        return <tr className="border-none even:bg-bg-hover/40 odd:bg-transparent hover:bg-bg-hover transition-colors">{children}</tr>;
    },

    td({ children }: any) {
        return <td className="px-3 py-2.5 text-text-primary align-top leading-relaxed text-[12.5px] whitespace-normal break-words [overflow-wrap:anywhere] max-w-[280px] border-none">{children}</td>;
    },

    hr() {
        return <div className="my-6 h-px bg-gradient-to-r from-transparent via-border-dim to-transparent border-0" />;
    },

    blockquote({ children }: any) {
        const childrenArray = React.Children.toArray(children);
        const hasAlertChild = childrenArray.some((child: any) => 
            child?.props?.['data-alert-card'] || child?.type === AlertBox
        );
        if (hasAlertChild) {
            if (childrenArray.length === 1) {
                return <>{children}</>;
            }
            const firstAlert: any = childrenArray[0];
            const alertType = firstAlert?.props?.type || 'NOTE';
            const mergedChildren = [
                firstAlert?.props?.children,
                ...childrenArray.slice(1)
            ];
            return <AlertBox type={alertType}>{mergedChildren}</AlertBox>;
        }

        const firstChild: any = childrenArray[0];
        const contentText = extractText(firstChild);
        const match = contentText.match(ALERT_TAG_REGEX);

        if (match) {
            const type = match[1].toUpperCase();
            const rest = [cleanAlertChildren(firstChild), ...childrenArray.slice(1)];
            return <AlertBox type={type}>{rest}</AlertBox>;
        }

        return (
            <div className="my-3.5 rounded-xl border-0 bg-card px-4 py-3 text-[13.5px] shadow-md select-text text-text-primary leading-[1.78]">
                {children}
            </div>
        );
    },
});

export const inlineMarkdownComponents = {
    p: ({ children }: any) => <>{children}</>,
    strong: ({ children }: any) => <strong className="font-bold text-text-primary">{children}</strong>,
    em: ({ children }: any) => <em className="italic text-text-secondary">{children}</em>,
    code: ({ children }: any) => (
        <code className="text-accent-amber font-sans text-[12.5px] font-medium bg-transparent p-0 rounded-none border-0 mx-0.5 tracking-tight [overflow-wrap:anywhere] break-normal">
            {children}
        </code>
    ),
};
