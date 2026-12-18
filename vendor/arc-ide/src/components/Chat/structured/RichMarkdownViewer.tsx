import React, { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { MermaidDiagram } from '../../Markdown/MermaidDiagram';
import { ChartBlock } from '../../Markdown/ChartBlock';
import { ChartFileBlock } from '../../Markdown/ChartFileBlock';
import { AGUIRenderer } from '../../../AGUI/renderers/AGUI_Renderer';
import { AgentProduct } from '../AgentProduct';
import { AgentBasket } from '../AgentBasket';
import { ActionProposal } from '../ActionProposal';
import { TechnicalImageGrid } from '../TechnicalImage';
import { VizBlock } from '../../Markdown/Viz';
import { HtmlRenderBlock } from '../../Markdown/HtmlRenderBlock';
import { UiNavActionButton } from './UiNavActionButton';
import {
    GENERATIVE_UI_TAG_REGEX,
    getDirectiveType,
    cleanUiSnippet,
    extractUiTitle,
    tokenizeGenerativeStream,
} from '../../../utils/generativeUiTokenizer';
import { normalizeInlineIconTags } from '../../../utils/fileIcons';
import { sanitizeNonMathDollars } from '../../../utils/markdownMathSanitizer';
import { markdownComponents } from './markdownComponents';
import { preprocessMarkdown } from './preprocessMarkdown';
import { handleTagBlock } from './TableBlock';
import { summarizeHtmlForTag } from '../../../utils/tagSummarizer';
import { GenerativeUiLoadingCard } from './GenerativeUiLoadingCard';

export const RichMarkdownViewer: React.FC<{
    content: string;
    isStreaming?: boolean;
    onApplyCode?: (code: string, language: string) => void;
}> = ({ content, isStreaming = false, onApplyCode }) => {
    const memoizedComponents = useMemo(() => markdownComponents(onApplyCode, isStreaming), [onApplyCode, isStreaming]);
    const sectionMarkdown = useMemo(() => preprocessMarkdown(content).trim(), [content]);

    const tokens = useMemo(() => 
        tokenizeGenerativeStream(sectionMarkdown, isStreaming),
        [sectionMarkdown, isStreaming]
    );

    const rendered = useMemo(() => {
        const items: React.ReactNode[] = [];
        let imageBuffer: string[] = [];

        const flushImages = () => {
            if (imageBuffer.length > 0) {
                items.push(<TechnicalImageGrid key={`grid-${items.length}`} paths={[...imageBuffer]} />);
                imageBuffer = [];
            }
        };

        tokens.forEach((token, i) => {
            const part = token.raw;
            if (!part || part.trim() === '') return;

            const type = token.type;

            // <upcoming> next-step suggestions are extracted and rendered cleanly at the bottom of the chat
            if (type === 'upcoming') return;

            // Universal in-flight loading card for any incomplete streaming directive
            if (!token.isComplete && type !== 'markdown') {
                flushImages();
                items.push(
                    <GenerativeUiLoadingCard
                        key={`loading-${type}-${i}`}
                        title={token.title || 'Live Component'}
                        icon={token.icon || 'widgets'}
                        raw={part}
                        type={type}
                    />
                );
                return;
            }

            // KaTeX display math ($$ ... $$)
            if (type === 'katex') {
                flushImages();
                items.push(
                    <ReactMarkdown
                        key={`katex-${i}`}
                        remarkPlugins={[remarkGfm, remarkMath]}
                        rehypePlugins={[rehypeKatex]}
                        components={memoizedComponents}
                    >
                        {part}
                    </ReactMarkdown>
                );
                return;
            }

            // Generative UI (<arc-ui> / ```arc-ui / <ui>)
            if (type === 'arc-ui') {
                const uiContent = cleanUiSnippet(part);
                const title = token.title || extractUiTitle(part) || 'UI Component';
                items.push(
                    <HtmlRenderBlock
                        key={`arc-ui-${i}`}
                        raw={part}
                        isStreaming={isStreaming}
                        isComplete={token.isComplete}
                        customTitle={title}
                        tagLabel={title}
                        turnIndex={i}
                        onTag={() => handleTagBlock(
                            'html',
                            summarizeHtmlForTag(uiContent, title, `Turn #${i + 1}`),
                            title,
                            { source: 'chat-history', title, blockIndex: i + 1, assetType: 'arc-ui' }
                        )}
                    />
                );
                return;
            }

            // UI Navigation action pill/card (<ui-nav> / <arc-nav>)
            if (type === 'ui-nav') {
                flushImages();
                items.push(<UiNavActionButton key={`ui-nav-${i}`} raw={part} />);
                return;
            }

            // <html_render> / <html-render> tags
            if (type === 'html-render') {
                const htmlContent = cleanUiSnippet(part);
                const title = token.title || extractUiTitle(part) || 'HTML5 Widget';
                items.push(
                    <HtmlRenderBlock
                        key={`html-tag-${i}`}
                        raw={part}
                        isStreaming={isStreaming}
                        isComplete={token.isComplete}
                        customTitle={title}
                        tagLabel={title}
                        turnIndex={i}
                        onTag={() => handleTagBlock(
                            'html',
                            summarizeHtmlForTag(htmlContent, title, `Turn #${i + 1}`),
                            title,
                            { source: 'chat-history', title, blockIndex: i + 1, assetType: 'html-render' }
                        )}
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
                const title = token.title || 'Architecture Flow';
                items.push(
                    <div key={`mermaid-${i}`} className="my-2.5 w-full overflow-hidden">
                        <MermaidDiagram 
                            chart={mermaidContent} 
                            className="!bg-transparent !border-0 !shadow-none !mb-0" 
                            onTag={() => handleTagBlock(
                                'mermaid',
                                `Referencing Mermaid Diagram "${title}" [Block #${i + 1}] from chat history:\n\`\`\`mermaid\n${mermaidContent}\n\`\`\``,
                                title,
                                { source: 'chat-history', title, blockIndex: i + 1, assetType: 'mermaid' }
                            )}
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
                    .replace(/^```(?:viz|waveform|circuit|timing|pid|simulation|system|json)?\r?\n?/i, '')
                    .replace(/\r?\n?```$/i, '')
                    .trim();
                const title = token.title || 'Signal Telemetry';
                items.push(
                    <VizBlock
                        key={`viz-${i}`}
                        raw={vizJson}
                        isStreaming={isStreaming}
                        onTag={() => handleTagBlock(
                            'viz',
                            `Referencing Technical Visualization "${title}" [Block #${i + 1}] from chat history:\n\`\`\`json\n${vizJson}\n\`\`\``,
                            title,
                            { source: 'chat-history', title, blockIndex: i + 1, assetType: 'viz' }
                        )}
                    />
                );
                return;
            }

            // Quantitative Charts (<chart> / ```chart)
            if (type === 'chart') {
                const chartJson = part
                    .replace(/^<\s*chart(?:\s+[^>]*)?>\s*/i, '')
                    .replace(/\s*<\/\s*chart\s*>\s*$/i, '')
                    .replace(/^```(?:(?:arc-)?chart|json)?\r?\n?/i, '')
                    .replace(/\r?\n?```$/i, '')
                    .trim();
                const title = token.title || 'Metric Analytics';
                items.push(
                    <ChartBlock
                        key={`chart-${i}`}
                        raw={chartJson}
                        isStreaming={isStreaming}
                        onTag={() => handleTagBlock(
                            'chart',
                            `Referencing Metric Chart "${title}" [Block #${i + 1}] from chat history:\n\`\`\`json\n${chartJson}\n\`\`\``,
                            title,
                            { source: 'chat-history', title, blockIndex: i + 1, assetType: 'chart' }
                        )}
                    />
                );
                return;
            }

            // <chart-file>path</chart-file> — script-generated chart
            if (type === 'chart-file') {
                const filePath = part
                    .replace(/^<\s*chart-file(?:\s+[^>]*)?>\s*/i, '')
                    .replace(/\s*<\/\s*chart-file\s*>\s*$/i, '')
                    .trim();
                items.push(<ChartFileBlock key={`chart-file-${i}`} path={filePath} isStreaming={isStreaming} />);
                return;
            }

            // <agui> tag — UI dashboard block
            if (part.startsWith('<agui>')) {
                const aguiContent = part.replace('<agui>', '').replace('</agui>', '').trim();
                items.push(<AGUIRenderer key={`agui-tag-${i}`} content={aguiContent} />);
                return;
            }

            // <added> tag — added content in diffs
            if (part.startsWith('<added>')) {
                const inner = part.replace('<added>', '').replace('</added>', '').trim();
                items.push(
                    <div key={`added-${i}`} className="text-emerald-400 bg-emerald-500/5 px-3 py-2 rounded-lg border border-emerald-500/10 my-2 whitespace-pre-wrap">
                        <ReactMarkdown
                            remarkPlugins={[remarkGfm, remarkMath]}
                            rehypePlugins={[rehypeKatex]}
                            components={memoizedComponents}
                        >
                            {inner}
                        </ReactMarkdown>
                    </div>
                );
                return;
            }

            // <removed> tag — removed content in diffs
            if (part.startsWith('<removed>')) {
                const inner = part.replace('<removed>', '').replace('</removed>', '').trim();
                items.push(
                    <div key={`removed-${i}`} className="text-red-400 bg-red-500/5 px-3 py-2 rounded-lg border border-red-500/10 my-2 line-through whitespace-pre-wrap">
                        <ReactMarkdown
                            remarkPlugins={[remarkGfm, remarkMath]}
                            rehypePlugins={[rehypeKatex]}
                            components={memoizedComponents}
                        >
                            {inner}
                        </ReactMarkdown>
                    </div>
                );
                return;
            }

            if (part.startsWith('[[TECHNICAL_IMAGE:')) {
                const path = part.replace('[[TECHNICAL_IMAGE:', '').replace(']]', '').trim();
                imageBuffer.push(path);
                return;
            }

            if (type === 'basket' && !part.startsWith('[[BASKET:')) {
                try {
                    const rawJson = part
                        .replace(/^<\s*basket(?:\s+[^>]*)?>\s*/i, '')
                        .replace(/\s*<\/\s*basket\s*>\s*$/i, '')
                        .replace(/^```(?:json)?\r?\n?/i, '')
                        .replace(/\r?\n?```$/i, '')
                        .trim();
                    const data = JSON.parse(rawJson);
                    items.push(
                        <AgentBasket 
                            key={`basket-tag-${i}`} 
                            name={data.id || data.name || data.title || 'Hardware Bundle'} 
                            itemsData={data.items}
                            idsString={typeof data.items?.[0] === 'string' ? data.items.join(',') : undefined} 
                        />
                    );
                } catch (e) {
                    items.push(<code key={`err-basket-${i}`} className="text-red-400">Invalid Basket Tag</code>);
                }
                return;
            }

            if (type === 'suggest') {
                try {
                    const rawJson = part
                        .replace(/^<\s*suggest(?:\s+[^>]*)?>\s*/i, '')
                        .replace(/\s*<\/\s*suggest\s*>\s*$/i, '')
                        .replace(/^```(?:json)?\r?\n?/i, '')
                        .replace(/\r?\n?```$/i, '')
                        .trim();
                    const data = JSON.parse(rawJson);
                    items.push(
                        <AgentProduct 
                            key={`suggest-tag-${i}`} 
                            dataString={data.id || data.handle || data.product_id} 
                            titleHint={data.title || data.name || data.part_name || data.product_name}
                            priceHint={data.price}
                            imageHint={data.image || data.image_url}
                            vendorHint={data.source || data.vendor}
                            linkHint={data.link || data.url}
                        />
                    );
                } catch (e) {
                    items.push(<code key={`err-suggest-${i}`} className="text-red-400">Invalid Suggest Tag</code>);
                }
                return;
            }

            if (part.startsWith('[[BASKET:')) {
                const raw = part.replace('[[BASKET:', '').replace(']]', '').trim();
                const [name, ids] = raw.split('|');
                items.push(<AgentBasket key={`basket-${i}`} name={name} idsString={ids} />);
                return;
            }

            if (part.startsWith('[[ITEM:')) {
                const raw = part.replace('[[ITEM:', '').replace(']]', '').trim();
                const [id, vendor, title, price, image] = raw.split('|');
                items.push(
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

            if (part.match(/^\[(?:\*\*)?PROPOSAL:/)) {
                const raw = part.replace(/^\[(?:\*\*)?PROPOSAL:/, '').replace(/(?:\*\*)?\]$/, '').trim();
                items.push(<ActionProposal key={`proposal-${i}`} data={raw} />);
                return;
            }

            flushImages();

            items.push(
                <ReactMarkdown
                    key={`markdown-${i}`}
                    remarkPlugins={[remarkGfm, remarkMath]}
                    rehypePlugins={[rehypeKatex]}
                    components={memoizedComponents}
                >
                    {sanitizeNonMathDollars(normalizeInlineIconTags(part))}
                </ReactMarkdown>
            );
        });

        flushImages();
        return items;
    }, [tokens, memoizedComponents, isStreaming]);

    return <>{rendered}</>;
};
