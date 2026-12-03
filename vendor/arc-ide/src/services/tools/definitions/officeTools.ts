/**
 * Office Tools - Professional Power Toolkit
 * 
 * Minimal but powerful tools for the Office Agent.
 * Uses the OfficeActionBridge for instant UI mutations.
 */

import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { officeActionBridge, type OfficeAction } from '../../ai/officeActionBridge';
import { invoke } from '@tauri-apps/api/core';

function dispatchOfficeAction(
    action: Omit<OfficeAction, 'id' | 'timestamp'>,
    successMessage: string
): ToolResult {
    const delivered = officeActionBridge.dispatch(action);
    if (!delivered) {
        return {
            content: `Error: No active ${action.app} document editor is open to handle '${action.type}'. Open a document in Arc Office first (or use GenOffice tools such as get_document_context, get_workbook_context, get_deck_context).`,
            isError: true,
        };
    }
    return { content: successMessage };
}

// =============================================================================
// 1. OFFICE APPLY (Layouts, Formulas, Formatting)
// =============================================================================
export class OfficeApplyTool implements ICopilotTool<{ 
    app: 'Word' | 'Slides' | 'Sheets',
    action_type: 'layout' | 'formula' | 'format',
    target: string, // Slide ID, Range (A1:B2), or Section Header
    value: string,  // Layout Name, Formula string, or JSON format
    explanation?: string 
}> {
    readonly toolName = ToolName.OfficeApply;
    readonly description = 'Apply a visual or logical change to the active office document. Use this to change slide layouts, apply spreadsheet formulas, or format text ranges.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            app: { type: 'string', enum: ['Word', 'Slides', 'Sheets'], description: 'The target office application' },
            action_type: { type: 'string', enum: ['layout', 'formula', 'format'], description: 'The type of action to perform' },
            target: { type: 'string', description: 'The target element ID or range (e.g. "slide_01" or "A1:C10")' },
            value: { type: 'string', description: 'The value to apply: layout name (TITLE_ONLY, SPLIT), formula (=SUM...), or hex color/style.' },
            explanation: { type: 'string', description: 'Why this change is being made' }
        },
        required: ['app', 'action_type', 'target', 'value']
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            return dispatchOfficeAction(
                {
                    app: input.app,
                    type: input.action_type === 'layout' ? 'apply_layout' : (input.action_type === 'formula' ? 'apply_formula' : 'format_range'),
                    payload: {
                        target: input.target,
                        value: input.value,
                        explanation: input.explanation
                    }
                },
                `✓ Action dispatched: ${input.action_type} applied to ${input.target}`
            );
        } catch (e: any) {
            return { content: `Error: ${e.message}`, isError: true };
        }
    }
}

// =============================================================================
// 2. OFFICE SCAN (Semantic / Structural Overview)
// =============================================================================
export class OfficeScanTool implements ICopilotTool<{ 
    app: 'Word' | 'Slides' | 'Sheets',
    depth?: 'full' | 'summary',
    explanation?: string 
}> {
    readonly toolName = ToolName.OfficeScan;
    readonly description = 'Perform a high-density semantic and structural scan of the active document. Returns the current outline, concepts, and key data points.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            app: { type: 'string', enum: ['Word', 'Slides', 'Sheets'], description: 'The target office application' },
            depth: { type: 'string', enum: ['full', 'summary'], description: 'The depth of the scan (default: summary)' },
            explanation: { type: 'string', description: 'Reason for the scan' }
        },
        required: ['app']
    };

    async invoke(input: any): Promise<ToolResult> {
        const depth = input.depth || 'summary';
        return dispatchOfficeAction(
            {
                app: input.app,
                type: 'semantic_scan',
                payload: { depth, explanation: input.explanation }
            },
            `Scanning ${input.app} document (${depth})... Result: Semantic map updated in agent context.`
        );
    }
}

// =============================================================================
// 3. OFFICE SET MARGINS (Industrial Document Control)
// =============================================================================
export class OfficeSetMarginsTool implements ICopilotTool<{
    app: 'Word',
    width: number,
    position: 'left' | 'right' | 'top' | 'bottom',
    distance: number,
    type: 'normal' | 'narrow' | 'moderate' | 'wide',
    explanation?: string
}> {
    readonly toolName = ToolName.OfficeSetMargins;
    readonly description = 'Configure high-fidelity document margins. Supports width, position, and OOXML-compliant margin types.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            app: { type: 'string', enum: ['Word'], description: 'The target office application' },
            width: { type: 'number', description: 'Margin width in points or inches' },
            position: { type: 'string', enum: ['left', 'right', 'top', 'bottom'], description: 'Which margin to set' },
            distance: { type: 'number', description: 'Distance from edge' },
            type: { type: 'string', enum: ['normal', 'narrow', 'moderate', 'wide'], description: 'Standard margin preset' },
            explanation: { type: 'string', description: 'Why these margins are being set' }
        },
        required: ['app', 'type']
    };

    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            {
                app: input.app,
                type: 'set_margins',
                payload: input
            },
            `✓ Margins set to ${input.type} (Position: ${input.position || 'all'})`
        );
    }
}

// =============================================================================
// 4. OFFICE SET PAGE NUMBERS
// =============================================================================
export class OfficeSetPageNumbersTool implements ICopilotTool<{
    app: 'Word',
    position: 'top' | 'bottom',
    alignment: 'left' | 'center' | 'right',
    style: 'plain' | 'accent' | 'page_x_of_y',
    explanation?: string
}> {
    readonly toolName = ToolName.OfficeSetPageNumbers;
    readonly description = 'Enable and configure page numbering in headers or footers.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            app: { type: 'string', enum: ['Word'], description: 'The target office application' },
            position: { type: 'string', enum: ['top', 'bottom'], description: 'Position of the page number' },
            alignment: { type: 'string', enum: ['left', 'center', 'right'], description: 'Horizontal alignment' },
            style: { type: 'string', enum: ['plain', 'accent', 'page_x_of_y'], description: 'Numbering style' },
            explanation: { type: 'string', description: 'Reason for adding page numbers' }
        },
        required: ['app', 'position', 'alignment']
    };

    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            {
                app: input.app,
                type: 'set_page_numbers',
                payload: input
            },
            `✓ Page numbering enabled: ${input.position} ${input.alignment}`
        );
    }
}

// =============================================================================
// 5. WORD: Structural & Content Manipulation
// =============================================================================

export class WordGetOutlineTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.WordGetOutline;
    readonly description = 'Retrieve the hierarchical outline of the current Word document (Headings, Sections).';
    readonly inputSchema: JSONSchema = { type: 'object', properties: {} };
    async invoke(): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Word', type: 'word_get_outline', payload: {} },
            '✓ Word outline requested.'
        );
    }
}

export class WordNavigateToPageTool implements ICopilotTool<{ pageNumber: number }> {
    readonly toolName = ToolName.WordNavigateToPage;
    readonly description = 'Navigate the Word canvas to a specific page number.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: { pageNumber: { type: 'number', description: 'The page number to navigate to' } },
        required: ['pageNumber']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Word', type: 'word_navigate', payload: input },
            `✓ Navigating to page ${input.pageNumber}`
        );
    }
}

export class WordReadPageTool implements ICopilotTool<{ pageNumber: number }> {
    readonly toolName = ToolName.WordReadPage;
    readonly description = 'Read the raw text and structural content of a specific page in Word.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: { pageNumber: { type: 'number', description: 'The page number to read' } },
        required: ['pageNumber']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Word', type: 'word_read_page', payload: input },
            `✓ Reading page ${input.pageNumber}... Content synced to context.`
        );
    }
}

export class WordEditPageTool implements ICopilotTool<{ pageNumber: number, content: string, explanation?: string }> {
    readonly toolName = ToolName.WordEditPage;
    readonly description = 'Apply edits to the Markdown source of a specific page in the Word document.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            pageNumber: { type: 'number', description: 'The page number to edit' },
            content: { type: 'string', description: 'New Markdown content for the page' },
            explanation: { type: 'string', description: 'Reason for the edit' }
        },
        required: ['pageNumber', 'content']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Word', type: 'word_edit_page', payload: input },
            `✓ Page ${input.pageNumber} edits dispatched.`
        );
    }
}

export class WordAddPageTool implements ICopilotTool<{ afterPage?: number, content?: string }> {
    readonly toolName = ToolName.WordAddPage;
    readonly description = 'Insert a new page into the Word document.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            afterPage: { type: 'number', description: 'Optional: Insert after this page number' },
            content: { type: 'string', description: 'Optional: Initial Markdown content' }
        }
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Word', type: 'word_add_page', payload: input },
            '✓ New page added to document.'
        );
    }
}

export class WordExportDocxTool implements ICopilotTool<{ filename?: string, explanation?: string }> {
    readonly toolName = ToolName.WordExportDocx;
    readonly description = 'Export the current Markdown document as a high-fidelity Microsoft Word (.docx) file.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            filename: { type: 'string', description: 'Optional custom filename (default: document.docx)' },
            explanation: { type: 'string', description: 'Reason for exporting' }
        }
    };
    async invoke(input: any): Promise<ToolResult> {
        try {
            const { resolveActiveProjectRoot } = await import('../../agents/specialists/picoFirmwareContext');
            const projectRoot = resolveActiveProjectRoot();
            let targetPath = input.filename || 'document.docx';
            if (projectRoot && !targetPath.includes('/') && !targetPath.includes('\\')) {
                targetPath = `${projectRoot}/others/office/docs/${targetPath}`;
            }
            // This tool specifically maps to the backend industrial OOXML export engine
            const result = await invoke<string>('export_office_to_docx', { 
                filename: targetPath 
            });
            return { content: `✓ Export successful: ${result}` };
        } catch (e: any) {
            return { content: `Export failed: ${e.message || String(e)}`, isError: true };
        }
    }
}

// =============================================================================
// 6. SLIDES: Agentic Collaborative PPT Editing Tools
// =============================================================================

export class PptGetOutlineTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.PptGetOutline;
    readonly description = 'Retrieve the hierarchical outline and metadata of the current presentation (Slides, Themes, Active Index).';
    readonly inputSchema: JSONSchema = { type: 'object', properties: {} };
    async invoke(): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Slides', type: 'semantic_scan', payload: { target: 'outline' } },
            '✓ PPT outline requested.'
        );
    }
}

export class PptAddSlideTool implements ICopilotTool<{ layout?: string, targetIndex?: number, title?: string }> {
    readonly toolName = ToolName.PptAddSlide;
    readonly description = 'Add a new slide to the presentation.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            layout: { type: 'string', description: 'Layout type (TITLE, BLANK, TWO_COLUMN, IMAGE_RIGHT)' },
            targetIndex: { type: 'number', description: 'Where to insert the slide' },
            title: { type: 'string', description: 'Optional initial title' }
        }
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Slides', type: 'ppt_add_slide', payload: input },
            '✓ New slide added.'
        );
    }
}

export class PptDeleteSlideTool implements ICopilotTool<{ id: string }> {
    readonly toolName = ToolName.PptDeleteSlide;
    readonly description = 'Delete a specific slide from the presentation.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: { id: { type: 'string', description: 'ID of the slide to delete' } },
        required: ['id']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Slides', type: 'ppt_delete_slide', payload: input },
            `✓ Slide ${input.id} deleted.`
        );
    }
}

export class PptUpdateSlideTool implements ICopilotTool<{ id: string, updates: any }> {
    readonly toolName = ToolName.PptUpdateSlide;
    readonly description = 'Update slide-level properties (background, transition, notes).';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            id: { type: 'string', description: 'ID of the slide' },
            updates: { type: 'object', description: 'Partial updates (e.g. { backgroundImage: "..." })' }
        },
        required: ['id', 'updates']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Slides', type: 'ppt_update_slide', payload: input },
            `✓ Slide ${input.id} updated.`
        );
    }
}

export class PptAddComponentTool implements ICopilotTool<{ slideId: string, component: any }> {
    readonly toolName = ToolName.PptAddComponent;
    readonly description = 'Add a component (text, image, shape, chart, table) to a specific slide.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            slideId: { type: 'string', description: 'ID of the target slide' },
            component: { type: 'object', description: 'Full component definition' }
        },
        required: ['slideId', 'component']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Slides', type: 'ppt_add_component', payload: input },
            '✓ Component added to slide.'
        );
    }
}

export class PptUpdateComponentTool implements ICopilotTool<{ slideId: string, componentId: string, updates: any }> {
    readonly toolName = ToolName.PptUpdateComponent;
    readonly description = 'Update a specific component on a slide (position, size, style, content).';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            slideId: { type: 'string', description: 'ID of the slide' },
            componentId: { type: 'string', description: 'ID of the component' },
            updates: { type: 'object', description: 'Partial updates' }
        },
        required: ['slideId', 'componentId', 'updates']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Slides', type: 'ppt_update_component', payload: input },
            '✓ Component updated.'
        );
    }
}

export class PptDeleteComponentTool implements ICopilotTool<{ slideId: string, componentId: string }> {
    readonly toolName = ToolName.PptDeleteComponent;
    readonly description = 'Delete a component from a slide.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            slideId: { type: 'string', description: 'ID of the slide' },
            componentId: { type: 'string', description: 'ID of the component' }
        },
        required: ['slideId', 'componentId']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Slides', type: 'ppt_delete_component', payload: input },
            '✓ Component deleted.'
        );
    }
}

export class PptApplyThemeTool implements ICopilotTool<{ colors?: any, fonts?: any, designSystemId?: string }> {
    readonly toolName = ToolName.PptApplyTheme;
    readonly description = 'Apply a global theme or design system to the entire presentation.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            colors: { type: 'object', description: 'Theme colors (primary, secondary, background, text)' },
            fonts: { type: 'object', description: 'Theme fonts (heading, body)' },
            designSystemId: { type: 'string', description: 'ID of the design system preset' }
        }
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Slides', type: 'ppt_apply_theme', payload: input },
            '✓ Theme applied to presentation.'
        );
    }
}

// =============================================================================
// REGISTER ALL OFFICE TOOLS
// =============================================================================
ToolRegistry.registerTool(new OfficeApplyTool());
ToolRegistry.registerTool(new OfficeScanTool());
ToolRegistry.registerTool(new OfficeSetMarginsTool());
ToolRegistry.registerTool(new OfficeSetPageNumbersTool());
ToolRegistry.registerTool(new WordGetOutlineTool());
ToolRegistry.registerTool(new WordNavigateToPageTool());
ToolRegistry.registerTool(new WordReadPageTool());
ToolRegistry.registerTool(new WordEditPageTool());
ToolRegistry.registerTool(new WordAddPageTool());
ToolRegistry.registerTool(new WordExportDocxTool());

ToolRegistry.registerTool(new PptGetOutlineTool());
ToolRegistry.registerTool(new PptAddSlideTool());
ToolRegistry.registerTool(new PptDeleteSlideTool());
ToolRegistry.registerTool(new PptUpdateSlideTool());
ToolRegistry.registerTool(new PptAddComponentTool());
ToolRegistry.registerTool(new PptUpdateComponentTool());
ToolRegistry.registerTool(new PptDeleteComponentTool());
ToolRegistry.registerTool(new PptApplyThemeTool());

// =============================================================================
// 7. SHEETS: Data Manipulation & Tab Management
// =============================================================================

export class SheetsReadRangeTool implements ICopilotTool<{ range: string, tab?: string }> {
    readonly toolName = ToolName.SheetsReadRange;
    readonly description = 'Read the values from a specific cell range in a spreadsheet.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            range: { type: 'string', description: 'The range to read (e.g. "A1:B10")' },
            tab: { type: 'string', description: 'Optional tab name' }
        },
        required: ['range']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Sheets', type: 'sheets_read_range', payload: input },
            `✓ Reading range ${input.range}... Data synced to context.`
        );
    }
}

export class SheetsEditRangeTool implements ICopilotTool<{ range: string, values: any[][], tab?: string }> {
    readonly toolName = ToolName.SheetsEditRange;
    readonly description = 'Update the values in a specific cell range.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            range: { type: 'string', description: 'The range to edit' },
            values: { type: 'array', items: { type: 'array', description: 'Row data' }, description: '2D array of new values' },
            tab: { type: 'string', description: 'Optional tab name' }
        },
        required: ['range', 'values']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Sheets', type: 'sheets_edit_range', payload: input },
            `✓ Range ${input.range} updated.`
        );
    }
}

export class SheetsGetTabsTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.SheetsGetTabs;
    readonly description = 'List all tabs in the current spreadsheet.';
    readonly inputSchema: JSONSchema = { type: 'object', properties: {} };
    async invoke(): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Sheets', type: 'sheets_get_tabs', payload: {} },
            '✓ Sheets tabs requested.'
        );
    }
}

export class SheetsAddTabTool implements ICopilotTool<{ name: string }> {
    readonly toolName = ToolName.SheetsAddTab;
    readonly description = 'Create a new tab in the spreadsheet.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: { name: { type: 'string', description: 'Name of the new tab' } },
        required: ['name']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Sheets', type: 'sheets_add_tab', payload: input },
            `✓ New tab "${input.name}" added.`
        );
    }
}

export class SheetsDeleteTabTool implements ICopilotTool<{ name: string }> {
    readonly toolName = ToolName.SheetsDeleteTab;
    readonly description = 'Delete a tab from the spreadsheet.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: { name: { type: 'string', description: 'Name of the tab to delete' } },
        required: ['name']
    };
    async invoke(input: any): Promise<ToolResult> {
        return dispatchOfficeAction(
            { app: 'Sheets', type: 'sheets_delete_tab', payload: input },
            `✓ Tab "${input.name}" deleted.`
        );
    }
}

ToolRegistry.registerTool(new SheetsReadRangeTool());
ToolRegistry.registerTool(new SheetsEditRangeTool());
ToolRegistry.registerTool(new SheetsGetTabsTool());
ToolRegistry.registerTool(new SheetsAddTabTool());
ToolRegistry.registerTool(new SheetsDeleteTabTool());
