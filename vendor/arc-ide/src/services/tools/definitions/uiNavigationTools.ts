import { ToolRegistry, ToolResult, ICopilotTool, JSONSchema } from "../toolRegistry";
import { ToolName } from "../toolNames";
import { executeTool } from "../../tool_executor";

export class SearchUITool implements ICopilotTool {
    readonly toolName = ToolName.SearchUI;
    readonly description = "Discover ARC IDE UI tiles, tabs, modals, settings, and live interactive @eN DOM controls.";
    readonly inputSchema: JSONSchema = {
        type: "object",
        properties: {
            title: { type: "string", description: "2-5 word action label." },
            query: { type: "string", description: "Filter controls, tiles, or settings by keyword." },
            category: { type: "string", enum: ["all", "workspace_panes", "subcomponents", "modals", "settings", "chat_controls", "live_dom"], description: "Category filter." },
            scope: { type: "string", description: "Scope: active, all, header, sidebar, dock, tile:<id>, pane:<id>, modal, workspace, or CSS selector." },
            include_background: { type: "boolean", description: "Include inactive/unmounted background tiles." },
            include_locations: { type: "boolean", description: "Include breadcrumb locations." },
            include_actions: { type: "boolean", description: "Include ready-to-run ui_action payloads." },
            limit: { type: "integer", description: "Max controls returned (default 15, max 60)." }
        },
        required: ["title"]
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            const raw = await executeTool("search_ui", input);
            return { content: raw };
        } catch (err: any) {
            return { content: JSON.stringify({ error: err?.message || String(err) }), isError: true };
        }
    }
}

export class UIActionTool implements ICopilotTool {
    readonly toolName = ToolName.UIAction;
    readonly description = "Navigate IDE tiles/modals, open files, or click/fill/select live @eN controls in one or batched steps.";
    readonly inputSchema: JSONSchema = {
        type: "object",
        properties: {
            title: { type: "string", description: "2-5 word action label." },
            target: { type: "string", description: "Target ID/alias (code, terminal, control, circuit, hardware, board_manager, settings-hardware)." },
            sub_component: { type: "string", description: "Subcomponent (arc_browser, ecad_pcb_3d, serial_tab, control_panel_select)." },
            action: { type: "string", description: "Action: navigate, locate, highlight, open, click, toggle, fill, set, select, focus." },
            ref: { type: "string", description: "@eN control ref from search_ui." },
            selector: { type: "string", description: "CSS selector (supports iframe >>> inner)." },
            label: { type: "string", description: "Control label fallback." },
            location: { type: "string", description: "UI location breadcrumb." },
            value: { type: "string", description: "Input/select/tab value." },
            panel: { type: "string", description: "Control panel HTML filename." },
            tab: { type: "string", description: "Tab name to activate." },
            open_file: { type: "string", description: "Workspace file path to open in editor." },
            line: { type: "integer", description: "1-indexed line to focus." },
            highlight: { type: "boolean", description: "Spotlight-highlight control." },
            silent: { type: "boolean", description: "Mount/act in background without switching active tab." },
            snapshot: { type: "boolean", description: "Append refreshed LIVE_UI (@eN) snapshot after executing." },
            limit: { type: "integer", description: "Max controls in post-action snapshot (default 12)." },
            steps: {
                type: "array",
                description: "Optional batch of UI action steps executed sequentially in one turn.",
                items: { type: "object" }
            }
        },
        required: ["title"]
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            const raw = await executeTool("ui_action", input);
            return { content: raw };
        } catch (err: any) {
            return { content: JSON.stringify({ error: err?.message || String(err) }), isError: true };
        }
    }
}

ToolRegistry.registerTool(new SearchUITool());
ToolRegistry.registerTool(new UIActionTool());
