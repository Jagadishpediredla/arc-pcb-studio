import { SPECIALIST_TOOL_CATALOG } from './specialistToolCatalog';
/**
 * PicoAgent — Arc ECAD & KiCad Specialist (`PICO` / `arc-pico`)
 *
 * Powered by the Native Rust `arc-kicad-mcp` server, official `kicad-cli`,
 * and KiCad bundled Python `pcbnew` API.
 *
 * Implements KV-cache stabilized tool partitioning:
 * - Default runtime toolset: Schematic Design & Verification Engine + `use_mcp_tool` gateway.
 * - On-Demand MCP servers: `arc-pcb` (Layout/DRC/Export) and `arc-3d` (Visual inspection).
 */

import {
    AfterToolCallbackContext,
    SpecialistTurnResult,
    ToolDefinition,
    ToolExecutionOutcome,
} from '../types';
import { BaseSpecialistAgent, SpecialistAgentConfig } from './BaseSpecialistAgent';
import { getPicoSystemPrompt, PICO_SYSTEM_PROMPT } from './prompts/pico_prompt';
import {
    PICO_TOOLS,
    PICO_DEFAULT_SCHEMATIC_TOOLS,
    PICO_SCHEMATIC_TOOLS,
    PICO_PCB_TOOLS,
    PICO_3D_TOOLS,
    PICO_TOOL_SEARCH_TOOL,
    PICO_USE_MCP_TOOL,
    PICO_MCP_SERVERS,
    PICO_MINIMAL_ORCHESTRATOR_TOOLS,
    PicoStageManager,
    sharedPicoStageManager,
    PicoSubsystemMode,
    resolveSchematicStageAlias,
} from './picoTools';

export {
    PICO_TOOLS,
    PICO_DEFAULT_SCHEMATIC_TOOLS,
    PICO_SCHEMATIC_TOOLS,
    PICO_PCB_TOOLS,
    PICO_3D_TOOLS,
    PICO_TOOL_SEARCH_TOOL,
    PICO_USE_MCP_TOOL,
    PICO_MCP_SERVERS,
    PICO_MINIMAL_ORCHESTRATOR_TOOLS,
    PicoStageManager
} from './picoTools';
export type { PicoSubsystemMode };

export interface PicoAgentConfig extends SpecialistAgentConfig {
    turnToolMode?: 'orchestrator_minimal' | 'schematic_default' | 'all';
}

const SCHEMATIC_MUTATING_TOOLS = new Set([
    'ecad_apply_schematic_plan',
    'ecad_lint_and_repair_schematic',
    'ecad_manage_component',
    'ecad_manage_layout',
    'ecad_create_schematic',
    'ecad_plan_schematic_sheet',
    'ecad_plan_hierarchical_sheets',
    'ecad_build_schematic_block',
    'ecad_optimize_schematic_labels',
    'ecad_place_component',
    'ecad_edit_component',
    'ecad_connect_wire',
]);

const PCB_MUTATING_TOOLS = new Set(['ecad_edit_pcb']);

export class PicoAgent extends BaseSpecialistAgent {
    readonly name: string = 'Pico Specialist';
    readonly sessionNamespace: string = 'arc-pico';
    readonly stageManager: PicoStageManager = new PicoStageManager();
    private readonly touchedSchematics: Set<string>;
    private readonly touchedPcbs: Set<string>;
    private readonly turnToolMode: 'orchestrator_minimal' | 'schematic_default' | 'all';

    constructor(config: PicoAgentConfig = {}) {
        const userHooks = config.hooks;
        const touchedSchematics = new Set<string>();
        const touchedPcbs = new Set<string>();
        super({
            ...config,
            maxLoops: config.maxLoops ?? 48,
            maxToolCalls: config.maxToolCalls ?? 180,
            hooks: {
                // Root tools[] are NEVER mutated mid-session so the LLM KV-cache prefix stays 100% valid.
                beforeModelCallback: userHooks?.beforeModelCallback
                    ? async (ctx) => await userHooks.beforeModelCallback!(ctx)
                    : undefined,
                stopHooks: userHooks?.stopHooks,
                afterToolCallback: async (ctx: AfterToolCallbackContext): Promise<ToolExecutionOutcome | void> => {
                    const effectiveTool = ctx.toolName === 'use_mcp_tool' || ctx.toolName === 'external_tool_run'
                        ? (ctx.args?.tool_name || ctx.args?.tool || '')
                        : ctx.toolName;
                    const effectiveArgs = ctx.toolName === 'use_mcp_tool' || ctx.toolName === 'external_tool_run'
                        ? (ctx.args?.arguments || ctx.args?.args || {})
                        : ctx.args;

                    if (SCHEMATIC_MUTATING_TOOLS.has(effectiveTool) && ctx.outcome?.status !== 'error') {
                        const target = effectiveArgs?.file || effectiveArgs?.file_path || effectiveArgs?.sch_path;
                        if (typeof target === 'string' && target.toLowerCase().endsWith('.kicad_sch')) {
                            touchedSchematics.add(target);
                        }
                    }
                    if ((effectiveTool === 'write_file' || effectiveTool === 'edit_file') && ctx.outcome?.status !== 'error') {
                        const rawTarget = String(effectiveArgs?.path || effectiveArgs?.file_path || '');
                        const base = rawTarget.replace(/\\/g, '/').split('/').pop()?.toLowerCase() || '';
                        if (base === 'kicad.json' || base.endsWith('.kicad.json')) {
                            const outText = ctx.outcome?.rawOutput ?? ctx.outcome?.message ?? '';
                            const rootMatch = outText.match(/\(root:\s*([^)]+\.kicad_sch)\)/i);
                            if (rootMatch?.[1]) {
                                touchedSchematics.add(rootMatch[1].trim());
                            }
                        }
                    }
                    if (PCB_MUTATING_TOOLS.has(effectiveTool) && ctx.outcome?.status !== 'error') {
                        const pcbTarget = effectiveArgs?.pcb_path || effectiveArgs?.file;
                        if (typeof pcbTarget === 'string' && pcbTarget.toLowerCase().endsWith('.kicad_pcb')) {
                            touchedPcbs.add(pcbTarget);
                        }
                    }
                    if (
                        effectiveTool === 'pico_switch_mode' &&
                        ctx.outcome?.status !== 'error'
                    ) {
                        this.applyStageTransitionFromArgs(effectiveTool, effectiveArgs);
                    }
                    if (userHooks?.afterToolCallback) {
                        return await userHooks.afterToolCallback(ctx);
                    }
                },
                postCompletionHook: async (result: SpecialistTurnResult): Promise<void> => {
                    if (userHooks?.postCompletionHook) {
                        await userHooks.postCompletionHook(result);
                    }
                    await this.runSystemEcadAudits(result);
                },
            },
        });
        this.touchedSchematics = touchedSchematics;
        this.touchedPcbs = touchedPcbs;
        this.turnToolMode = config.turnToolMode ?? 'schematic_default';
    }

    private applyStageTransitionFromArgs(toolName: string, args: Record<string, any>): void {
        const rawMode = String(
            toolName === 'pico_load_skill'
                ? args?.subsystem || this.stageManager.getMode()
                : args?.target_mode || args?.mode || ''
        )
            .trim()
            .toLowerCase();

        if (rawMode === 'orchestrator' || rawMode === 'schematic' || rawMode === 'pcb') {
            this.stageManager.setMode(rawMode);
            sharedPicoStageManager.setMode(rawMode);
        }
        const rawStage = typeof args?.stage === 'string' ? args.stage.trim().toLowerCase() : '';
        if (!rawStage) return;

        if (rawMode === 'pcb' || this.stageManager.getMode() === 'pcb') {
            const pcbMap: Record<string, any> = {
                '1': 'stage_1_board_sync_dfm',
                stage_1: 'stage_1_board_sync_dfm',
                stage_1_board_sync_dfm: 'stage_1_board_sync_dfm',
                '2': 'stage_2_floorplan_placement',
                stage_2: 'stage_2_floorplan_placement',
                stage_2_floorplan_placement: 'stage_2_floorplan_placement',
                '3': 'stage_3_power_return_planes',
                stage_3: 'stage_3_power_return_planes',
                stage_3_power_return_planes: 'stage_3_power_return_planes',
                '4': 'stage_4_signal_routing',
                stage_4: 'stage_4_signal_routing',
                stage_4_signal_routing: 'stage_4_signal_routing',
                '5': 'stage_5_verification_drc_export',
                stage_5: 'stage_5_verification_drc_export',
                stage_5_verification_drc_export: 'stage_5_verification_drc_export',
            };
            if (pcbMap[rawStage]) {
                this.stageManager.setPcbStage(pcbMap[rawStage]);
                sharedPicoStageManager.setPcbStage(pcbMap[rawStage]);
            }
        } else if (rawMode === 'schematic' || this.stageManager.getMode() === 'schematic') {
            const resolved = resolveSchematicStageAlias(rawStage);
            if (resolved) {
                this.stageManager.setSchematicStage(resolved);
                sharedPicoStageManager.setSchematicStage(resolved);
            }
        }
    }

    private async runSystemEcadAudits(result: SpecialistTurnResult): Promise<void> {
        const schFiles = Array.from(this.touchedSchematics);
        const pcbFiles = Array.from(this.touchedPcbs);
        this.touchedSchematics.clear();
        this.touchedPcbs.clear();
        if (schFiles.length === 0 && pcbFiles.length === 0) return;

        try {
            const [{ flushWorkspaceRefresh, handleEcadTool }, { runPicoPostTurnAudits }] =
                await Promise.all([
                    import('../../tools/executor/handlers/ecadTools'),
                    import('../../ecad/ecadHandlerHelpers'),
                ]);
            const { schematicSection, pcbSection } = await runPicoPostTurnAudits(
                schFiles,
                pcbFiles,
                handleEcadTool,
                flushWorkspaceRefresh
            );
            if (result.status === 'completed') {
                const sections = [schematicSection, pcbSection].filter(Boolean);
                if (sections.length > 0) {
                    result.response = `${result.response}\n\n${sections.join('\n\n')}`;
                }
            }
        } catch {
            // Skip audit silently when headless test harness mocks ECAD runtime
        }
    }

    getSystemPrompt(): string {
        return getPicoSystemPrompt() || PICO_SYSTEM_PROMPT;
    }

    getToolDefinitions(mode?: 'all' | 'schematic_default' | 'orchestrator_minimal', stageScoped = false): ToolDefinition[] {
        if (mode === 'orchestrator_minimal') {
            return this.stageManager.getActiveTools(stageScoped);
        }
        if (mode === 'schematic_default') {
            return PICO_DEFAULT_SCHEMATIC_TOOLS;
        }
        if (mode === 'all') {
            return SPECIALIST_TOOL_CATALOG.PICO;
        }
        return PICO_TOOLS;
    }

    getStageScopedTools(): ToolDefinition[] {
        return this.stageManager.getActiveTools(true);
    }

    protected override getActiveTurnTools(): ToolDefinition[] {
        if (this.turnToolMode === 'orchestrator_minimal') {
            return PICO_MINIMAL_ORCHESTRATOR_TOOLS;
        }
        if (this.turnToolMode === 'schematic_default') {
            return PICO_DEFAULT_SCHEMATIC_TOOLS;
        }
        return SPECIALIST_TOOL_CATALOG.PICO;
    }

    static getSchematicDefaultTools(): ToolDefinition[] {
        return PICO_DEFAULT_SCHEMATIC_TOOLS;
    }

    static getPcbTools(): ToolDefinition[] {
        return PICO_PCB_TOOLS;
    }

    static get3DTools(): ToolDefinition[] {
        return PICO_3D_TOOLS;
    }

    static getMcpServers(): typeof PICO_MCP_SERVERS {
        return PICO_MCP_SERVERS;
    }
}
