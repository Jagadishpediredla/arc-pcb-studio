/**
 * ShoppeeAgent — Arc Electronics Procurement & Component Discovery Specialist
 * 
 * Strict portability constraint:
 * Pure TypeScript using standard Web APIs.
 * Zero Node/Electron native dependencies — ready for immediate use in arc-ide and arc-mobile.
 * 
 * Ported from: ArcCloud/internal/agent/shoppee_assistant.go & ArcCloud/internal/tools/shoppee_tools.go
 * Session Namespace: "arc-shoppee"
 * Core Tools (9 Lean, Zero-Duplicate):
 *   1. search_products
 *   2. get_product_details
 *   3. compare_products
 *   4. manage_cart (Main Cart + Owned Inventory)
 *   5. manage_bom
 *   6. show_ui_modal
 *   7. manage_orders (in_transit + history + all)
 *   8. web_research (search + fetch)
 *   9. run_script
 */

import type { ToolDefinition } from '../types';
import { SHOPPEE_TOOLS } from './shoppeeTools';
import { BaseSpecialistAgent, SpecialistAgentConfig } from './BaseSpecialistAgent';
import { SHOPPEE_SYSTEM_PROMPT } from './prompts/shoppee_prompt';

export { SHOPPEE_TOOLS } from './shoppeeTools';

export interface ShoppeeAgentConfig extends SpecialistAgentConfig {
    activePanel?: 'storefront' | 'cart' | 'bom' | 'orders' | 'inventory' | 'all';
}

export class ShoppeeAgent extends BaseSpecialistAgent {
    readonly name: string = 'Shoppee Agent';
    readonly sessionNamespace: string = 'arc-shoppee';
    private activePanel: string = 'all';

    constructor(config: ShoppeeAgentConfig = {}) {
        super(config);
        if (config.activePanel) {
            this.activePanel = config.activePanel;
        }
    }

    /**
     * Dynamically sets or switches the opened storefront panel for context awareness.
     */
    setActivePanel(panel: 'storefront' | 'cart' | 'bom' | 'orders' | 'inventory' | 'all'): void {
        this.activePanel = panel;
    }

    getSystemPrompt(): string {
        return SHOPPEE_SYSTEM_PROMPT;
    }

    override async runTurn(
        userMessage: string,
        history: import('../types').ModelMessage[] = [],
        onProgress?: (event: import('../types').AgentProgressEvent) => void,
        attachments: Array<{ content?: string; path?: string; mimeType?: string; name?: string }> = [],
        options?: { signal?: AbortSignal }
    ): Promise<import('../types').SpecialistTurnResult> {
        const effectiveMessage = (this.activePanel && this.activePanel !== 'all')
            ? `[ACTIVE STOREFRONT PANEL: ${this.activePanel.toUpperCase()}]\n${userMessage}`
            : userMessage;
        return super.runTurn(effectiveMessage, history, onProgress, attachments, options);
    }

    getToolDefinitions(): ToolDefinition[] {
        return SHOPPEE_TOOLS;
    }
}
