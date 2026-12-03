/**
 * VisualContextService
 * 
 * Lightweight singleton for "On-Demand Contextual Harvesting".
 * Does NOT poll or use intervals. 
 * Allows UI components (Word, Slides, Sheets) to register context providers
 * that are only called when the user asks a question or triggers a snapshot.
 */

export interface VisualContext {
    app: 'Word' | 'Sheets' | 'Slides' | 'Unknown';
    appType?: 'word' | 'sheets' | 'slides' | 'general';
    docTitle: string;
    docPath?: string;
    visualContext: string; // "Page 1", "Slide 3", etc.
    selection?: string;
    metadata?: Record<string, any>;
    thumbnail?: string;    // DataURL or image path
}

export type ContextProvider = () => VisualContext | null;

class VisualContextService {
    private providers: Map<string, ContextProvider> = new Map();
    private activeApp: string | null = null;

    /**
     * Register a provider for a specific application/view
     */
    registerProvider(appId: string, provider: ContextProvider): () => void {
        this.providers.set(appId, provider);
        return () => {
            this.providers.delete(appId);
        };
    }

    /**
     * Set which app is currently "Active" for context harvesting
     */
    setActiveApp(appId: string | null): void {
        this.activeApp = appId;
    }

    /**
     * HARVEST: Grab current state from the active provider.
     * Only called on-demand (e.g. when Send is clicked).
     */
    harvest(): VisualContext | null {
        if (!this.activeApp) return null;
        const provider = this.providers.get(this.activeApp);
        return provider ? provider() : null;
    }

    /**
     * Get the currently active app name (null if not in an Office context)
     */
    getActiveApp(): string | null {
        return this.activeApp;
    }

    /**
     * Get scenario-specific guidance rules (Silent)
     */
    getScenarioGuidance(ctx: VisualContext): string {
        const rules: Record<string, string> = {
            word: "As you are in Word, focus on documentation flow, semantic clarity, and structural consistency.",
            sheets: "As you are in Sheets, focus on calculation accuracy, data integrity, and structured analysis.",
            slides: "As you are in Slides, focus on visual impact, concise messaging, and professional layout design.",
            general: "Provide professional office assistance."
        };
        const app = ctx.appType || (ctx.app.toLowerCase() as any);
        return rules[app] || rules.general;
    }

    /**
     * Format context for AI prompt
     */
    formatForPrompt(ctx: VisualContext): string {
        let prompt = `### ARC OFFICE SCENARIO [${ctx.app}]\n`;
        prompt += `- Active Document: "${ctx.docTitle}"\n`;
        prompt += `- File Path: ${ctx.docPath || 'active_workspace'}\n`;
        prompt += `- Focus Area: ${ctx.visualContext}\n`;
        if (ctx.selection) {
            prompt += `- Current Selection: "${ctx.selection}"\n`;
        }
        prompt += `\nINSTRUCTION: ${this.getScenarioGuidance(ctx)}\n`;
        
        if (ctx.metadata) {
            prompt += `\n### METADATA\n`;
            Object.entries(ctx.metadata).forEach(([k, v]) => {
                prompt += `- ${k}: ${JSON.stringify(v)}\n`;
            });
        }
        return prompt;
    }
}

// Global singleton
export const visualContextService = new VisualContextService();

// For easy access in browser console or global scripts
(window as any).__ARC_VISUAL_CONTEXT__ = visualContextService;
