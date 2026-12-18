/**
 * officeTools.ts — GenOffice Full-Suite Tool Definitions & On-Demand Tool Search Partitioning
 *
 * Partitions GenOffice tools into:
 * 1. Minimal Default Context Tools (get_*_context, read_attachment, web/image search, run_script, tool_search, use_mcp_tool)
 *    to preserve 100% KV cache hit rate across turns with 0ms overhead.
 * 2. On-demand specialized pillar toolsets for Docs, Sheets, Slides, and PDF discovered via `tool_search`
 *    and executed via `use_mcp_tool` or direct calls.
 *
 * Keeps all 53 authentic tools in `OFFICE_TOOLS` for backward compatibility, discovery, and test assertions.
 */

import { ToolDefinition } from '../types';

export const OFFICE_TOOL_SEARCH_TOOL: ToolDefinition = {
    name: 'tool_search',
    description: 'Search specialized tools from sub-agents and connected MCP servers by keyword or namespace, returning parameter schemas for on-demand execution.',
    parameters: {
        type: 'object',
        required: ['query'],
        properties: {
            query: { type: 'string', description: 'Keyword matching tool name, description, or parameters (e.g. "docs", "sheets", "slides", "pdf", "insert_content", "propose_operations").' },
            namespace: { type: 'string', description: 'Optional filter by namespace or server (e.g. "office", "pico", "arc-pcb", "arc-3d").' },
            limit: { type: 'number', description: 'Max tools to return (default 8).' },
            compact: { type: 'boolean', description: 'Set true to return only name and description without full JSON schema.' }
        }
    },
    metadata: { category: 'DISCOVERY', mutating: false, parallelSafe: true }
};

export const OFFICE_USE_MCP_TOOL: ToolDefinition = {
    name: 'use_mcp_tool',
    description: 'Execute an external or specialized tool from connected MCP servers or sub-agent suites discovered via tool_search.',
    parameters: {
        type: 'object',
        required: ['tool_name', 'arguments'],
        properties: {
            server_name: {
                type: 'string',
                description: 'MCP server or suite name (e.g. office, arc-pcb, arc-3d, arc-mcad, arc-debug).'
            },
            tool_name: {
                type: 'string',
                description: 'Target tool name discovered via tool_search.'
            },
            arguments: {
                type: 'object',
                description: 'JSON object containing arguments matching the tool parameter schema.'
            }
        }
    },
    metadata: { category: 'DISCOVERY', mutating: false, parallelSafe: true }
};

// =========================================================================
// 1. GENOFFICE DOCS (Word — 8 Tools)
// =========================================================================
export const OFFICE_DOCS_TOOLS: ToolDefinition[] = [
    {
        name: 'get_document_context',
        description: 'Get the latest state of the current Word document: block list (index|type|content preview), full-text stats (word/character counts), and current selection.',
        parameters: { type: 'object', properties: {}, required: [] },
        metadata: { category: 'OFFICE_DOCS', mutating: false, parallelSafe: true }
    },
    {
        name: 'read_blocks',
        description: 'Read the full content of a block range (restricted HTML). Previews in block list are truncated; read full text with this tool before rewriting.',
        parameters: {
            type: 'object',
            required: ['startBlockIndex', 'endBlockIndex'],
            properties: {
                startBlockIndex: { type: 'integer', description: '0-based start block index (inclusive).' },
                endBlockIndex: { type: 'integer', description: '0-based end block index (inclusive).' },
                offset: { type: 'integer', description: 'Character offset to continue a truncated read (default 0).' }
            }
        },
        metadata: { category: 'OFFICE_DOCS', mutating: false, parallelSafe: true }
    },
    {
        name: 'insert_content',
        description: 'Insert new restricted HTML content into the active Word document at a given position (afterBlockIndex; -1 = start of document).',
        parameters: {
            type: 'object',
            required: ['html'],
            properties: {
                html: { type: 'string', description: 'Restricted HTML fragment to insert (h1-h6, p, ul, ol, li, table, pre, blockquote, formula).' },
                afterBlockIndex: { type: 'integer', description: 'Insert after this block index (-1 = start of document; omit for cursor position).' }
            }
        },
        metadata: { category: 'OFFICE_DOCS', mutating: true, parallelSafe: false }
    },
    {
        name: 'replace_blocks',
        description: 'Replace a block range (startBlockIndex..endBlockIndex) in the active Word document with new restricted HTML content.',
        parameters: {
            type: 'object',
            required: ['startBlockIndex', 'endBlockIndex', 'html'],
            properties: {
                startBlockIndex: { type: 'integer', description: '0-based start block index (inclusive).' },
                endBlockIndex: { type: 'integer', description: '0-based end block index (inclusive).' },
                html: { type: 'string', description: 'Replacement restricted HTML fragment.' }
            }
        },
        metadata: { category: 'OFFICE_DOCS', mutating: true, parallelSafe: false }
    },
    {
        name: 'apply_commands',
        description: 'Execute formatting, structure, and batch commands on the active Word document (updateTextStyle, updateParagraphStyle, setHeadingLevel, replaceAllText, deleteBlocks, moveBlocks, createParagraphBullets, deleteParagraphBullets, updateImageProperties, insertToc).',
        parameters: {
            type: 'object',
            required: ['commands'],
            properties: {
                commands: {
                    type: 'array',
                    items: { type: 'object' },
                    description: 'Array of commands executed in order; each command is a single-key object.'
                }
            }
        },
        metadata: { category: 'OFFICE_DOCS', mutating: true, parallelSafe: false }
    },
    {
        name: 'insert_image',
        description: 'Download a direct image link and insert it into the active Word document.',
        parameters: {
            type: 'object',
            required: ['url'],
            properties: {
                url: { type: 'string', description: 'Direct image URL.' },
                maxWidthPx: { type: 'integer', description: 'Maximum width in pixels (default: 480).' }
            }
        },
        metadata: { category: 'OFFICE_DOCS', mutating: true, parallelSafe: false }
    },
    {
        name: 'insert_chart',
        description: 'Insert a native Word chart into the active document (bar, line, or pie). Data must come from real document content or web_search.',
        parameters: {
            type: 'object',
            required: ['kind', 'categories', 'series'],
            properties: {
                kind: { type: 'string', enum: ['bar', 'line', 'pie'], description: 'Chart type.' },
                title: { type: 'string', description: 'Chart title.' },
                categories: { type: 'array', items: { type: 'string' }, description: 'Category (X-axis / sector) labels.' },
                series: { type: 'array', items: { type: 'object' }, description: 'Data series objects ({name, values}).' },
                afterBlockIndex: { type: 'integer', description: 'Insert after this block index (-1 = start of document).' }
            }
        },
        metadata: { category: 'OFFICE_DOCS', mutating: true, parallelSafe: false }
    },
    {
        name: 'edit_chart',
        description: 'Edit an existing chart in Docs (pass blockIndex) or Slides (pass slideIndex and sourceId): update title, category labels, series names/values, chart kind, or colorScheme.',
        parameters: {
            type: 'object',
            properties: {
                blockIndex: { type: 'integer', description: 'Docs only: 0-based block index of the chart.' },
                slideIndex: { type: 'integer', description: 'Slides only: 0-based page number.' },
                sourceId: { type: 'string', description: 'Slides only: chart element ID (type=chart).' },
                kind: { type: 'string', enum: ['bar', 'barStacked', 'line', 'area', 'pie', 'doughnut'], description: 'Slides only: change chart type.' },
                title: { type: 'string', description: 'New chart title (omit to keep).' },
                categories: { type: 'array', items: { type: 'string' }, description: 'Updated category labels.' },
                series: { type: 'array', items: { type: 'object' }, description: 'Updated series data.' },
                dataSource: { type: 'string', enum: ['user', 'document', 'search', 'sample'], description: 'Slides only: provenance of series data.' },
                colorScheme: { type: 'string', description: 'Slides only: color scheme.' }
            }
        },
        metadata: { category: 'OFFICE_SHARED', mutating: true, parallelSafe: false }
    }
];

// =========================================================================
// 2. GENOFFICE SHEETS (Excel — 7 Tools)
// =========================================================================
export const OFFICE_SHEETS_TOOLS: ToolDefinition[] = [
    {
        name: 'get_workbook_context',
        description: 'Get a workbook overview: all sheets (id/name/data-extent rows-columns), active sheet, current selection, known non-empty cell addresses, merges, and charts.',
        parameters: { type: 'object', properties: {}, required: [] },
        metadata: { category: 'OFFICE_SHEETS', mutating: false, parallelSafe: true }
    },
    {
        name: 'read_range',
        description: "Read current values and formulas by rectangular A1 range (e.g. 'A1:D20'), returning a grid with row numbers and column letters (max 2000 cells).",
        parameters: {
            type: 'object',
            required: ['range'],
            properties: {
                range: { type: 'string', description: "Range in A1 notation like 'A1:D20' or single cell 'B2'." }
            }
        },
        metadata: { category: 'OFFICE_SHEETS', mutating: false, parallelSafe: true }
    },
    {
        name: 'read_cells',
        description: 'Read current values and formulas of specific scattered cell addresses (max 100 cells).',
        parameters: {
            type: 'object',
            required: ['addresses'],
            properties: {
                addresses: { type: 'array', items: { type: 'string' }, description: "List of cell addresses (e.g. ['A1', 'B2'], max 100)." }
            }
        },
        metadata: { category: 'OFFICE_SHEETS', mutating: false, parallelSafe: true }
    },
    {
        name: 'read_formats',
        description: 'Read explicit cell formatting in a range (bold, italic, underline, colors, number format, alignment, borders; max 200 cells).',
        parameters: {
            type: 'object',
            required: ['range'],
            properties: {
                range: { type: 'string', description: "Range in A1 notation (e.g. 'A1:D20')." }
            }
        },
        metadata: { category: 'OFFICE_SHEETS', mutating: false, parallelSafe: true }
    },
    {
        name: 'read_sheet_features',
        description: 'Read a worksheet feature state: AutoFilter, conditional formatting rules, data validation rules, defined names, freeze panes, hidden/protected status, shapes/images, and page setup.',
        parameters: {
            type: 'object',
            properties: {
                sheetId: { type: 'string', description: 'Target sheet ID (reads active sheet when omitted).' }
            }
        },
        metadata: { category: 'OFFICE_SHEETS', mutating: false, parallelSafe: true }
    },
    {
        name: 'load_guide',
        description: 'Load Sheets operation guide documents into context before calling propose_operations. Available guides: writing, formatting, financial-formatting, data-attribution, layout, structure, charts, pivot, table, data.',
        parameters: {
            type: 'object',
            required: ['guides'],
            properties: {
                guides: {
                    type: 'array',
                    items: { type: 'string' },
                    description: "Guide names to load, e.g. ['writing', 'formatting', 'charts']."
                }
            }
        },
        metadata: { category: 'OFFICE_SHEETS', mutating: false, parallelSafe: true }
    },
    {
        name: 'propose_operations',
        description: 'Submit a batch of workbook change operations in the GenOffice Sheets DSL, applied immediately (set_cell, set_formula, clear_cell, set_range, clear_range, find_replace, format_range, sort_range, merge_cells, set_freeze, insert_rows, add_sheet, rename_sheet, add_chart, add_pivot, add_table, set_filter, add_conditional_format, etc.).',
        parameters: {
            type: 'object',
            required: ['operations', 'summary'],
            properties: {
                operations: {
                    type: 'array',
                    items: { type: 'object' },
                    description: 'Array of operations in the workbook DSL discriminated-union format.'
                },
                summary: { type: 'string', description: 'One-sentence summary of this batch of changes.' }
            }
        },
        metadata: { category: 'OFFICE_SHEETS', mutating: true, parallelSafe: false }
    }
];

// =========================================================================
// 3. GENOFFICE SLIDES (PowerPoint — 25 Unique Tools)
// =========================================================================
export const OFFICE_SLIDES_TOOLS: ToolDefinition[] = [
    {
        name: 'get_deck_context',
        description: 'Get the presentation deck latest outline: per-page list of text elements (element id | type | text preview) and slide count.',
        parameters: { type: 'object', properties: {}, required: [] },
        metadata: { category: 'OFFICE_SLIDES', mutating: false, parallelSafe: true }
    },
    {
        name: 'read_slide',
        description: 'Read all elements of a slide page with full untruncated text, geometry, and current hex colors (fill/text/stroke).',
        parameters: {
            type: 'object',
            required: ['slideIndex'],
            properties: {
                slideIndex: { type: 'integer', description: '0-based slide page number.' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: false, parallelSafe: true }
    },
    {
        name: 'ask_clarification',
        description: 'Shows an interactive questionnaire card with 2-4 trade-off questions (audience, scenario, tone, focus) so user choices determine the deck Core Hook and style.',
        parameters: {
            type: 'object',
            required: ['questions'],
            properties: {
                questions: {
                    type: 'array',
                    items: { type: 'object' },
                    description: 'List of 2-4 questions ({id, label, description, options, multi}).'
                }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: false, parallelSafe: false }
    },
    {
        name: 'plan_deck',
        description: 'Output a structured presentation plan before generate_deck: core_hook, unified style scheme, and per-page plan (title, type, brief, layout, image_queries).',
        parameters: {
            type: 'object',
            required: ['core_hook', 'style', 'pages'],
            properties: {
                core_hook: { type: 'string', description: 'The deck narrative anchor.' },
                style: { type: 'string', description: 'Unified design system (colors, font tone, margins, card style).' },
                pages: { type: 'array', items: { type: 'object' }, description: 'Per-page plan ({title, type, brief, layout, image_queries}).' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: false, parallelSafe: false }
    },
    {
        name: 'generate_deck',
        description: 'First choice for creating a whole new presentation deck or appending pages: self-driven pipeline with auto image search and page-by-page HTML-to-PPTX generation.',
        parameters: {
            type: 'object',
            properties: {
                topic: { type: 'string', description: 'Deck topic and requirements description.' },
                approx_pages: { type: 'integer', description: 'Expected page count.' },
                context: { type: 'string', description: 'Real material/data/questionnaire answers to ground generation.' },
                core_hook: { type: 'string', description: 'Narrative anchor.' },
                style: { type: 'string', description: 'Unified design system.' },
                pages: { type: 'array', items: { type: 'object' }, description: 'Optional explicit per-page briefs.' },
                insert_mode: { type: 'string', enum: ['replace', 'append'], description: "'replace' (new whole deck) or 'append' (add pages at end)." },
                style_template: { type: 'string', description: 'Optional saved style template name from list_style_templates.' },
                dataSource: { type: 'string', enum: ['user', 'document', 'search', 'sample'], description: 'Provenance of figures used in the deck.' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'regenerate_slide',
        description: 'Redo or redesign an existing slide page in place from a detailed brief and layout without touching other pages.',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'brief'],
            properties: {
                slideIndex: { type: 'integer', description: '0-based slide page to redo.' },
                brief: { type: 'string', description: 'Detailed content and layout brief for the redesigned slide.' },
                title: { type: 'string', description: 'Page title.' },
                layout: { type: 'string', description: 'Layout intent name.' },
                image_urls: { type: 'array', items: { type: 'string' }, description: 'Real http(s) image URLs for this page.' },
                dataSource: { type: 'string', enum: ['user', 'document', 'search', 'sample'], description: 'Provenance of figures in the brief.' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'delete_slide',
        description: 'Delete an entire slide page by its 0-based slideIndex.',
        parameters: {
            type: 'object',
            required: ['slideIndex'],
            properties: {
                slideIndex: { type: 'integer', description: '0-based slide page number to delete.' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'execute_slide_script',
        description: 'Preferred tool for editing a slide existing elements: runs a synchronous JS edit script against one slide page (els, canvas, setBox, moveBy, resizeBy, setText, setStyle, setFill, setStroke) and returns an automatic layout audit.',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'code'],
            properties: {
                slideIndex: { type: 'integer', description: '0-based slide page number.' },
                code: { type: 'string', description: 'JS script body.' },
                explanation: { type: 'string', description: 'One sentence describing what this script does.' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'insert_web_image',
        description: 'Download an image URL obtained from image_search or generate_image and insert it onto a slide at pixel coordinates (x, y, w, h).',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'url', 'x', 'y', 'w', 'h'],
            properties: {
                slideIndex: { type: 'integer', description: '0-based slide index.' },
                url: { type: 'string', description: 'Direct image URL.' },
                x: { type: 'number', description: 'Left X coordinate (px).' },
                y: { type: 'number', description: 'Top Y coordinate (px).' },
                w: { type: 'number', description: 'Width (px).' },
                h: { type: 'number', description: 'Height (px).' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'generate_image',
        description: 'AI image generation and editing (text-to-image or referenceImageUrls for background removal, upscaling, outpainting).',
        parameters: {
            type: 'object',
            required: ['prompt'],
            properties: {
                prompt: { type: 'string', description: 'Detailed English image generation prompt.' },
                model: { type: 'string', description: 'Optional special model.' },
                referenceImageUrls: { type: 'array', items: { type: 'string' }, description: 'Optional reference image URLs for editing.' },
                aspectRatio: { type: 'string', description: 'Aspect ratio: 1:1|4:3|16:9|9:16|3:4|2:3|3:2|auto.' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: false, parallelSafe: false }
    },
    {
        name: 'analyze_media',
        description: 'Analyze images, audio, or video files/URLs and extract structured key points for presentation decks.',
        parameters: {
            type: 'object',
            required: ['mediaUrls', 'requirements'],
            properties: {
                mediaUrls: { type: 'array', items: { type: 'string' }, description: 'List of media URLs or local file paths.' },
                requirements: { type: 'string', description: 'Analysis requirements and what to extract.' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: false, parallelSafe: false }
    },
    {
        name: 'save_style_template',
        description: 'Save the current presentation deck Style Skill (visual style guide) as a reusable named template.',
        parameters: {
            type: 'object',
            required: ['name'],
            properties: {
                name: { type: 'string', description: "Short template name (e.g. 'minimal-blue' or 'tech-dark')." }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'list_style_templates',
        description: 'List all saved slide style templates (name, topic, createdAt) so they can be passed to generate_deck style_template argument.',
        parameters: { type: 'object', properties: {}, required: [] },
        metadata: { category: 'OFFICE_SLIDES', mutating: false, parallelSafe: true }
    },
    {
        name: 'add_slide',
        description: 'Create a new slide page by cloning the layout (including background) of sourceIndex, inserted right after it.',
        parameters: {
            type: 'object',
            required: ['sourceIndex'],
            properties: {
                sourceIndex: { type: 'integer', description: '0-based slide page to use as layout template.' },
                clearText: { type: 'boolean', description: "Default true; false keeps the template page's text." }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'add_text_box',
        description: 'Create a new text box on a slide page at pixel coordinates (x, y, w, h). Returns the new element ID.',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'x', 'y', 'w', 'h', 'paragraphs'],
            properties: {
                slideIndex: { type: 'integer', description: '0-based slide index.' },
                x: { type: 'number', description: 'Left X coordinate (px).' },
                y: { type: 'number', description: 'Top Y coordinate (px).' },
                w: { type: 'number', description: 'Width (px).' },
                h: { type: 'number', description: 'Height (px).' },
                paragraphs: { type: 'array', items: { type: 'object' }, description: 'Paragraph list.' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'add_shape',
        description: 'Create a new OOXML preset shape on a slide page (rect, roundRect, ellipse, triangle, diamond, rightArrow, chevron, star5, etc.).',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'kind', 'x', 'y', 'w', 'h'],
            properties: {
                slideIndex: { type: 'integer', description: '0-based slide index.' },
                kind: { type: 'string', description: 'OOXML preset geometry name.' },
                x: { type: 'number' },
                y: { type: 'number' },
                w: { type: 'number' },
                h: { type: 'number' },
                fillColor: { type: 'string', description: 'Hex fill color #RRGGBB.' },
                paragraphs: { type: 'array', items: { type: 'object' } }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'add_chart',
        description: 'Insert a native editable PPTX chart on a slide page (bar, barStacked, line, area, pie, doughnut) with enforced dataSource provenance.',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'kind', 'categories', 'series', 'dataSource'],
            properties: {
                slideIndex: { type: 'integer' },
                kind: { type: 'string', enum: ['bar', 'barStacked', 'line', 'area', 'pie', 'doughnut'] },
                title: { type: 'string' },
                categories: { type: 'array', items: { type: 'string' } },
                series: { type: 'array', items: { type: 'object' } },
                dataSource: { type: 'string', enum: ['user', 'document', 'search', 'sample'] },
                x: { type: 'number' },
                y: { type: 'number' },
                w: { type: 'number' },
                h: { type: 'number' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'add_smartart',
        description: 'Insert a SmartArt-style diagram on a slide page (list, process, cycle, hierarchy, pyramid, matrix, venn).',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'layout', 'items'],
            properties: {
                slideIndex: { type: 'integer' },
                layout: { type: 'string', enum: ['list', 'process', 'cycle', 'hierarchy', 'pyramid', 'matrix', 'venn'] },
                items: { type: 'array', items: { type: 'string' }, description: 'Node texts (2-8 recommended).' },
                x: { type: 'number' },
                y: { type: 'number' },
                w: { type: 'number' },
                h: { type: 'number' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'add_table',
        description: 'Insert a native editable PPTX table on a slide page with optional pre-filled row/column cells.',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'rows', 'cols'],
            properties: {
                slideIndex: { type: 'integer' },
                rows: { type: 'integer', description: 'Row count (including header).' },
                cols: { type: 'integer', description: 'Column count.' },
                cells: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
                x: { type: 'number' },
                y: { type: 'number' },
                w: { type: 'number' },
                h: { type: 'number' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'edit_table_cell',
        description: 'Replace one PPTX table cell text on a slide page (row and col are 0-based).',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'sourceId', 'row', 'col', 'paragraphs'],
            properties: {
                slideIndex: { type: 'integer' },
                sourceId: { type: 'string', description: 'Table element ID.' },
                row: { type: 'integer', description: '0-based row index.' },
                col: { type: 'integer', description: '0-based column index.' },
                paragraphs: { type: 'array', items: { type: 'object' } }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'edit_table_structure',
        description: 'Insert or delete rows or columns in a PPTX table on a slide page (insert-row, delete-row, insert-col, delete-col).',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'sourceId', 'kind', 'index'],
            properties: {
                slideIndex: { type: 'integer' },
                sourceId: { type: 'string', description: 'Table element ID.' },
                kind: { type: 'string', enum: ['insert-row', 'delete-row', 'insert-col', 'delete-col'] },
                index: { type: 'integer', description: '0-based row/column index.' },
                before: { type: 'boolean', description: 'Set true to insert before index.' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'edit_table_style',
        description: 'Modify PPTX table styling: apply a preset or header/banding/shading/border properties.',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'sourceId'],
            properties: {
                slideIndex: { type: 'integer' },
                sourceId: { type: 'string', description: 'Table element ID.' },
                styleName: { type: 'string', description: 'Preset style name.' },
                firstRow: { type: 'boolean' },
                bandRow: { type: 'boolean' },
                shadingColor: { type: 'string' },
                borderColor: { type: 'string' },
                borderWidthPt: { type: 'number' },
                borderPreset: { type: 'string', enum: ['all', 'none'] }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'set_slide_background',
        description: 'Set a solid slide page background color (#RRGGBB). slideIndex=-1 applies to all pages.',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'color'],
            properties: {
                slideIndex: { type: 'integer', description: '0-based slide index (-1 = all pages).' },
                color: { type: 'string', description: 'Hex color #RRGGBB.' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'delete_element',
        description: 'Delete one element from a slide page by slideIndex and sourceId.',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'sourceId'],
            properties: {
                slideIndex: { type: 'integer' },
                sourceId: { type: 'string' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    },
    {
        name: 'ungroup_element',
        description: 'Ungroup a group element on a slide page, promoting its direct children to top-level page elements.',
        parameters: {
            type: 'object',
            required: ['slideIndex', 'sourceId'],
            properties: {
                slideIndex: { type: 'integer' },
                sourceId: { type: 'string', description: 'Group element ID.' }
            }
        },
        metadata: { category: 'OFFICE_SLIDES', mutating: true, parallelSafe: false }
    }
];

// =========================================================================
// 4. GENOFFICE PDF (9 Tools)
// =========================================================================
const LOCAL_PDF_PATH = { type: 'string', description: 'Local PDF path when calling from Arc IDE.' };

export const OFFICE_PDF_TOOLS: ToolDefinition[] = [
    {
        name: 'read_pages',
        description: 'Read the text content of a PDF page range (with [Page N] markers, 1-based, max 10 pages per call).',
        parameters: {
            type: 'object',
            required: ['start'],
            properties: {
                path: LOCAL_PDF_PATH,
                start: { type: 'integer', description: 'Start page number (1-based).' },
                end: { type: 'integer', description: 'End page number (1-based, inclusive; omit to read only start page).' }
            }
        },
        metadata: { category: 'OFFICE_PDF', mutating: false, parallelSafe: true }
    },
    {
        name: 'search_text',
        description: 'Search the full text of the active PDF for a string; returns page numbers and context excerpts for each hit.',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: {
                path: LOCAL_PDF_PATH,
                query: { type: 'string', description: 'Case-insensitive text to search for.' }
            }
        },
        metadata: { category: 'OFFICE_PDF', mutating: false, parallelSafe: true }
    },
    {
        name: 'goto_page',
        description: 'Scroll the PDF reading view to the given 1-based page number so the user can see it.',
        parameters: {
            type: 'object',
            required: ['page'],
            properties: {
                page: { type: 'integer', description: 'Page number (1-based).' }
            }
        },
        metadata: { category: 'OFFICE_PDF', mutating: false, parallelSafe: true }
    },
    {
        name: 'markup_text',
        description: 'Add a markup (highlight, underline, or strikeout) to a verbatim text passage on the given 1-based PDF page.',
        parameters: {
            type: 'object',
            required: ['page', 'text', 'type'],
            properties: {
                page: { type: 'integer', description: 'Page number (1-based).' },
                text: { type: 'string', description: 'Verbatim text fragment from the page.' },
                type: { type: 'string', enum: ['highlight', 'underline', 'strikeout'], description: 'Markup type.' },
                all: { type: 'boolean', description: 'Whether to mark every occurrence on the page (default false).' }
            }
        },
        metadata: { category: 'OFFICE_PDF', mutating: true, parallelSafe: false }
    },
    {
        name: 'list_form_fields',
        description: 'List all interactive form fields in the active PDF document (name, type, current value, options, page).',
        parameters: { type: 'object', properties: { path: LOCAL_PDF_PATH }, required: [] },
        metadata: { category: 'OFFICE_PDF', mutating: false, parallelSafe: true }
    },
    {
        name: 'fill_form_field',
        description: 'Fill in one interactive PDF form field by name (pass value for text/choice/radio fields, or checked for checkboxes).',
        parameters: {
            type: 'object',
            required: ['name'],
            properties: {
                name: { type: 'string', description: 'Field name (from list_form_fields).' },
                value: { type: 'string', description: 'Value for text/choice/radio fields.' },
                checked: { type: 'boolean', description: 'Checked state for checkboxes.' }
            }
        },
        metadata: { category: 'OFFICE_PDF', mutating: true, parallelSafe: false }
    },
    {
        name: 'rotate_page',
        description: "Rotate the given 1-based PDF page 90 degrees clockwise ('right') or counterclockwise ('left').",
        parameters: {
            type: 'object',
            required: ['page', 'direction'],
            properties: {
                page: { type: 'integer', description: 'Page number (1-based).' },
                direction: { type: 'string', enum: ['left', 'right'], description: "'left' = counterclockwise, 'right' = clockwise." }
            }
        },
        metadata: { category: 'OFFICE_PDF', mutating: true, parallelSafe: false }
    },
    {
        name: 'delete_page',
        description: 'Delete the given 1-based page from the active PDF document (undoable before saving).',
        parameters: {
            type: 'object',
            required: ['page'],
            properties: {
                page: { type: 'integer', description: 'Page number (1-based).' }
            }
        },
        metadata: { category: 'OFFICE_PDF', mutating: true, parallelSafe: false }
    },
    {
        name: 'get_outline',
        description: 'Read the PDF document outline (bookmarks) tree, including entry titles and target pages.',
        parameters: { type: 'object', properties: { path: LOCAL_PDF_PATH }, required: [] },
        metadata: { category: 'OFFICE_PDF', mutating: false, parallelSafe: true }
    }
];

// =========================================================================
// 5. GENOFFICE SHARED HELPERS (4 Tools)
// =========================================================================
export const OFFICE_SHARED_TOOLS: ToolDefinition[] = [
    {
        name: 'read_attachment',
        description: 'Read the extracted text content of a local file attached to the GenOffice chat conversation (paged by offset).',
        parameters: {
            type: 'object',
            required: ['index'],
            properties: {
                index: { type: 'integer', description: '0-based attachment index from the attachment list.' },
                offset: { type: 'integer', description: 'Start character offset (default 0).' }
            }
        },
        metadata: { category: 'OFFICE_SHARED', mutating: false, parallelSafe: true }
    },
    {
        name: 'web_search',
        description: 'Search the web for factual data, statistics, and references to include in GenOffice documents, sheets, or slides.',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: {
                query: { type: 'string', description: 'Search keywords.' },
                maxResults: { type: 'integer', description: 'Maximum number of results (default: 6).' }
            }
        },
        metadata: { category: 'OFFICE_SHARED', mutating: false, parallelSafe: true }
    },
    {
        name: 'image_search',
        description: 'Search for web images and return direct imageUrl links suitable for insert_image (Docs) or insert_web_image (Slides).',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: {
                query: { type: 'string', description: 'Image search keywords (English recommended).' },
                maxResults: { type: 'integer', description: 'Maximum number of results (default: 8).' }
            }
        },
        metadata: { category: 'OFFICE_SHARED', mutating: false, parallelSafe: true }
    },
    {
        name: 'run_script',
        description: 'Batch script runner for programmatically orchestrating multi-step GenOffice tool workflows in a single turn.',
        parameters: {
            type: 'object',
            required: ['script'],
            properties: {
                script: { type: 'string', description: 'JavaScript code to execute in sandbox.' },
                timeout_seconds: { type: 'integer', description: 'Timeout in seconds (default 30, max 60).' }
            }
        },
        metadata: { category: 'OFFICE_SHARED', mutating: false, parallelSafe: false }
    }
];

export const OFFICE_DEEP_SEARCH_TOOL: ToolDefinition = {
    name: 'deep_web_search',
    description: 'Consult the Grounded Technical Intelligence Engine for deep research, verified external facts, market statistics, official PDF report downloads, and YouTube presentation/technical analysis. Formulate detailed, natural language prompts with full context.',
    parameters: {
        type: 'object',
        required: ['query'],
        properties: {
            query: { type: 'string', description: 'Comprehensive natural language query detailing report requirements, statistics, or topic to research.' }
        }
    },
    metadata: { category: 'OFFICE', mutating: false, parallelSafe: true }
};

export const OFFICE_DEEP_FETCH_TOOL: ToolDefinition = {
    name: 'deep_web_fetch',
    description: 'Fetches live web articles, financial or technical publications, or reference wikis and extracts clean structured Markdown with tables and sections.',
    parameters: {
        type: 'object',
        required: ['url'],
        properties: {
            url: { type: 'string', description: 'Target HTTP(S) URL.' },
            maxLength: { type: 'number', description: 'Maximum characters (default 25000).' }
        }
    },
    metadata: { category: 'OFFICE', mutating: false, parallelSafe: true }
};

/**
 * Minimal Default Toolset for Arc Office Agent turns:
 * 4 Context inspection tools + 4 Shared helpers + tool_search + use_mcp_tool + deep research = 12 Tools.
 * Preserves 100% KV Cache hit rate while providing immediate access to all 53 tools via tool_search!
 */
export const OFFICE_MINIMAL_DEFAULT_TOOLS: ToolDefinition[] = [
    OFFICE_DOCS_TOOLS[0],   // get_document_context
    OFFICE_SHEETS_TOOLS[0], // get_workbook_context
    OFFICE_SLIDES_TOOLS[0], // get_deck_context
    OFFICE_PDF_TOOLS[0],    // read_pages
    OFFICE_SHARED_TOOLS[0], // read_attachment
    OFFICE_SHARED_TOOLS[1], // web_search
    OFFICE_SHARED_TOOLS[2], // image_search
    OFFICE_SHARED_TOOLS[3], // run_script
    OFFICE_DEEP_SEARCH_TOOL,
    OFFICE_DEEP_FETCH_TOOL,
    OFFICE_TOOL_SEARCH_TOOL,
    OFFICE_USE_MCP_TOOL
];

/**
 * Full authentic 53-tool GenOffice suite catalog matching Go backend and ToolBorrowingService.
 */
export const OFFICE_TOOLS: ToolDefinition[] = [
    ...OFFICE_DOCS_TOOLS,
    ...OFFICE_SHEETS_TOOLS,
    ...OFFICE_SLIDES_TOOLS,
    ...OFFICE_PDF_TOOLS,
    ...OFFICE_SHARED_TOOLS,
    OFFICE_DEEP_SEARCH_TOOL,
    OFFICE_DEEP_FETCH_TOOL
];
