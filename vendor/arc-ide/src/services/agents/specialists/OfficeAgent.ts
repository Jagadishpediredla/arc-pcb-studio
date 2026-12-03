import { SPECIALIST_TOOL_CATALOG } from './specialistToolCatalog';
/**
 * OfficeAgent — GenOffice Full-Suite Specialist (Docs, Sheets, Slides, PDF)
 *
 * Implements KV-cache stabilized tool partitioning:
 * - Default runtime toolset: Context readers + Shared helpers + tool_search + use_mcp_tool (10 tools).
 * - Specialized pillar tools: Discovered on demand via `tool_search` and executed via `use_mcp_tool` (or direct call).
 */

import { ToolDefinition } from '../types';
import { BaseSpecialistAgent, SpecialistAgentConfig } from './BaseSpecialistAgent';
import { getOfficeSystemPrompt, OFFICE_SYSTEM_PROMPT } from './prompts/office_prompt';
import {
    OFFICE_MINIMAL_DEFAULT_TOOLS,
    OFFICE_DOCS_TOOLS,
    OFFICE_SHEETS_TOOLS,
    OFFICE_SLIDES_TOOLS,
    OFFICE_PDF_TOOLS,
    OFFICE_SHARED_TOOLS,
    OFFICE_TOOL_SEARCH_TOOL,
    OFFICE_USE_MCP_TOOL
} from './officeTools';

export {
    OFFICE_TOOLS,
    OFFICE_MINIMAL_DEFAULT_TOOLS,
    OFFICE_DOCS_TOOLS,
    OFFICE_SHEETS_TOOLS,
    OFFICE_SLIDES_TOOLS,
    OFFICE_PDF_TOOLS,
    OFFICE_SHARED_TOOLS,
    OFFICE_TOOL_SEARCH_TOOL,
    OFFICE_USE_MCP_TOOL
} from './officeTools';

export interface OfficeAgentConfig extends SpecialistAgentConfig {
    turnToolMode?: 'minimal_default' | 'all';
}

export class OfficeAgent extends BaseSpecialistAgent {
    readonly name: string = 'Office Specialist';
    readonly sessionNamespace: string = 'arc-office';
    private readonly turnToolMode: 'minimal_default' | 'all';

    constructor(config: OfficeAgentConfig = {}) {
        super(config);
        this.turnToolMode = config.turnToolMode ?? 'minimal_default';
    }

    getSystemPrompt(): string {
        return getOfficeSystemPrompt() || OFFICE_SYSTEM_PROMPT;
    }

    getToolDefinitions(mode?: 'all' | 'minimal_default'): ToolDefinition[] {
        if (mode === 'minimal_default') {
            return OFFICE_MINIMAL_DEFAULT_TOOLS;
        }
        return SPECIALIST_TOOL_CATALOG.OFFICE;
    }

    protected override getActiveTurnTools(): ToolDefinition[] {
        if (this.turnToolMode === 'minimal_default') {
            return OFFICE_MINIMAL_DEFAULT_TOOLS;
        }
        return SPECIALIST_TOOL_CATALOG.OFFICE;
    }

    static getMinimalDefaultTools(): ToolDefinition[] {
        return OFFICE_MINIMAL_DEFAULT_TOOLS;
    }

    static getDocsTools(): ToolDefinition[] {
        return OFFICE_DOCS_TOOLS;
    }

    static getSheetsTools(): ToolDefinition[] {
        return OFFICE_SHEETS_TOOLS;
    }

    static getSlidesTools(): ToolDefinition[] {
        return OFFICE_SLIDES_TOOLS;
    }

    static getPdfTools(): ToolDefinition[] {
        return OFFICE_PDF_TOOLS;
    }

    static getSharedTools(): ToolDefinition[] {
        return OFFICE_SHARED_TOOLS;
    }
}
