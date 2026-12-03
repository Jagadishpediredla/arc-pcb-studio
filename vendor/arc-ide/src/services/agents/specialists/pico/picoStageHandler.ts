/**
 * picoStageHandler.ts — Real In-Process Execution Handler for `pico_switch_mode` & `pico_load_skill`
 *
 * Bridges the 3-level progressive tool architecture cleanly to runtime execution
 * with 100% KV-cache invariance (append-only tool responses; zero root tools[] mutation):
 * - Level 1: Combined minimal orchestrator baseline (inspect/modify existing schematics & PCBs)
 * - Level 2: Singular subsystem switch (`schematic` | `pcb`)
 * - Level 3: Stage-scoped toolset schemas, 3 focused sub-skills per subsystem, gatekeeper readiness,
 *            explicit stage-to-stage advance commands, and back-propagation paths.
 */

import rawPcbSkill from './pcb/SKILL.md?raw';
import rawPcbRoutingSkill from './pcb/SKILL_ROUTING.md?raw';
import rawPcbVerifySkill from './pcb/SKILL_VERIFICATION_3D.md?raw';
import rawSchematicSkill from './schematic/SKILL.md?raw';
import rawSchematicBuildSkill from './schematic/SKILL_BLOCK_BUILD.md?raw';
import rawSchematicVerifySkill from './schematic/SKILL_VERIFICATION.md?raw';
import rawStage1 from '../../../../../docs/pico_pcb/STAGE_1_BOARD_SYNC_DFM.md?raw';
import rawStage2 from '../../../../../docs/pico_pcb/STAGE_2_FLOORPLAN_PLACEMENT.md?raw';
import rawStage3 from '../../../../../docs/pico_pcb/STAGE_3_POWER_RETURN_PLANES.md?raw';
import rawStage4 from '../../../../../docs/pico_pcb/STAGE_4_SIGNAL_ROUTING.md?raw';
import rawStage5 from '../../../../../docs/pico_pcb/STAGE_5_VERIFICATION_DRC_EXPORT.md?raw';
import rawCorpusPriors from '../../../../../docs/pico_pcb/CORPUS_STAGE_PRIORS.md?raw';
import rawSchStage1 from '../../../../../docs/pico_schematic/STAGE_1_SPECS_ARCHITECTURE.md?raw';
import rawSchStage2 from '../../../../../docs/pico_schematic/STAGE_3_PLACEMENT_LAYOUT.md?raw';
import rawSchStage3 from '../../../../../docs/pico_schematic/STAGE_5_VERIFICATION_ERC_GATE.md?raw';

import {
    PicoStageManager,
    PicoSubsystemMode,
    sharedPicoStageManager,
} from './picoStageManager';
import { getPcbStage, listPcbStages, PcbStageId } from './pcb/pcbStages';
import { getPicoPcbPrompt, getPicoSchematicPrompt } from '../prompts/pico_prompt';
import {
    getSchematicStage,
    listSchematicStages,
    resolveSchematicStageAlias,
    SchematicStageId,
} from './schematic/schematicStages';
import { ToolDefinition } from '../../types';
import { computePicoWorkspaceSnapshot } from './picoWorkspaceContext';
import { evaluateSchematicStageTransition } from './schematic/schematicStageGatekeeper';
import { evaluatePcbStageTransition } from './pcb/pcbStageGatekeeper';
import { getPicoLifecycleState, setPicoLifecycleManually, getActiveProjectKey } from './picoLifecycleState';
import { describeToolsetGroups, getDesignMemory, setOperatingMode, setToolsetGroups } from './picoDesignMemory';

const STAGE_DOC_MAP: Record<PcbStageId, string> = {
    stage_1_board_sync_dfm: rawStage1,
    stage_2_floorplan_placement: rawStage2,
    stage_3_power_return_planes: rawStage3,
    stage_4_signal_routing: rawStage4,
    stage_5_verification_drc_export: rawStage5,
};

const SCHEMATIC_STAGE_DOC_MAP: Record<SchematicStageId, string> = {
    stage_1_ground_parts: rawSchStage1,
    stage_2_compile_schematic: rawSchStage2,
    stage_3_verify_erc: rawSchStage3,
};

function inferMcpServerForTool(toolName: string): 'arc-pcb' | 'arc-3d' | 'arc-stages' | 'pico' {
    if (['ecad_search_footprints', 'ecad_edit_pcb', 'ecad_run_drc', 'ecad_export'].includes(toolName)) {
        return 'arc-pcb';
    }
    if (['ecad_visualize', 'snip_ui', 'ecad_mcp_call'].includes(toolName)) {
        return 'arc-3d';
    }
    if (
        [
            'pico_switch_mode',
            'pico_load_skill',
            'ecad_lookup_library',
            'ecad_research_supporting_components',
            'ecad_verify_schematic_parts',
            'ecad_calculate_power_envelope',
            'ecad_get_schematic_ast',
            'ecad_size_schematic_blocks',
            'ecad_verify_subcircuit_vectors',
            'ecad_lint_and_repair_schematic',
            'ecad_plan_schematic_sheet',
            'ecad_list_schematic_blocks',
            'ecad_plan_hierarchical_sheets',
            'ecad_build_schematic_block',
            'ecad_apply_schematic_plan',
            'ecad_edit_schematic_sexpr',
            'ecad_optimize_schematic_labels',
            'ecad_audit_hierarchical_sheets',
            'ecad_snip_view',
            'ecad_nets',
            'ecad_manage_component',
            'ecad_manage_layout',
        ].includes(toolName)
    ) {
        return 'arc-stages';
    }
    return 'pico';
}

function stageToolIndex(tools: ToolDefinition[]) {
    return tools.map(tool => ({ name: tool.name, server_name: inferMcpServerForTool(tool.name) }));
}

function resolvePcbStageId(raw?: string): PcbStageId | undefined {
    if (typeof raw !== 'string' || !raw) return undefined;
    const clean = raw.trim().toLowerCase();
    const list = listPcbStages();
    for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (s.id === clean || clean === `stage_${i + 1}` || clean === String(i + 1)) {
            return s.id;
        }
    }
    return undefined;
}

function resolveSchematicStageId(raw?: string): SchematicStageId | undefined {
    if (typeof raw !== 'string' || !raw) return undefined;
    return resolveSchematicStageAlias(raw);
}

function buildSchematicStageTransition(stageId: SchematicStageId, activeFile?: string | null) {
    const def = getSchematicStage(stageId);
    const prereq = evaluateSchematicStageTransition(stageId, activeFile);
    const nextStage = def?.nextStage;
    const advanceCommand =
        nextStage === 'pcb_stage_1'
            ? `pico_switch_mode({ target_mode: "pcb", stage: "stage_1_board_sync_dfm", reason: "Schematic Stage 3 ERC passed (0 errors)" })`
            : nextStage
              ? `pico_switch_mode({ target_mode: "schematic", stage: "${nextStage}", reason: "${def?.name || stageId} exit gate satisfied" })`
              : null;
    const focusedSkillMd =
        stageId === 'stage_2_compile_schematic'
            ? rawSchematicBuildSkill
            : stageId === 'stage_3_verify_erc'
              ? rawSchematicVerifySkill
              : rawSchematicSkill;
    return {
        focusedSkillMd,
        stage_transition: {
            current_stage: stageId,
            stage_order: `${def?.order ?? 1}/3`,
            prerequisite_check: prereq,
            exit_gate: def?.exitGate ?? def?.verificationGates?.join(' | ') ?? null,
            next_stage: nextStage ?? null,
            advance_command: advanceCommand,
            backprop_command: null as string | null,
        },
    };
}

function buildPcbStageTransition(stageId: PcbStageId, activePcbPath?: string | null) {
    const def = getPcbStage(stageId);
    const prereq = evaluatePcbStageTransition(stageId, activePcbPath);
    const nextStage = def?.nextStage;
    const advanceCommand =
        nextStage === 'complete'
            ? null
            : nextStage
              ? `pico_switch_mode({ target_mode: "pcb", stage: "${nextStage}", reason: "${def?.name || stageId} exit gate satisfied" })`
              : null;
    const backpropCommand = def?.backpropTarget
        ? `pico_switch_mode({ target_mode: "pcb", stage: "${def.backpropTarget}", reason: "Back-propagating to resolve congestion/placement/3D issue" })`
        : null;
    const focusedSkillMd =
        stageId === 'stage_3_power_return_planes' || stageId === 'stage_4_signal_routing'
            ? rawPcbRoutingSkill
            : stageId === 'stage_5_verification_drc_export'
              ? rawPcbVerifySkill
              : rawPcbSkill;
    return {
        focusedSkillMd,
        stage_transition: {
            current_stage: stageId,
            stage_order: `${def?.order ?? 1}/5`,
            prerequisite_check: prereq,
            exit_gate: def?.exitGate ?? def?.verificationGates?.join(' | ') ?? null,
            next_stage: nextStage ?? null,
            advance_command: advanceCommand,
            backprop_command: backpropCommand,
        },
    };
}

export function handlePicoSwitchMode(
    args: Record<string, any>,
    manager: PicoStageManager = sharedPicoStageManager
): string {
    const rawMode = String(args?.target_mode || args?.mode || '').trim().toLowerCase();
    if (rawMode !== 'schematic' && rawMode !== 'pcb' && rawMode !== 'orchestrator') {
        return `Error: pico_switch_mode requires target_mode in ["schematic", "pcb", "orchestrator"], got "${rawMode}".`;
    }
    const targetMode = rawMode as PicoSubsystemMode;
    if (args?.stage && targetMode !== 'orchestrator') {
        const stage = targetMode === 'schematic' ? resolveSchematicStageId(args.stage) : resolvePcbStageId(args.stage);
        const maxStage = targetMode === 'schematic' ? 3 : 5;
        if (!stage) return `Error: Unknown ${targetMode} stage. Use a stage ID or a number from 1 to ${maxStage}.`;
    }
    const snap = computePicoWorkspaceSnapshot();
    if (targetMode === 'schematic') {
        const stage = resolveSchematicStageId(args?.stage) ?? manager.getActiveSchematicStage();
        const prerequisite = evaluateSchematicStageTransition(stage, snap.rootSchPath);
        if (!prerequisite.ok) {
            return JSON.stringify({ ok: false, error: prerequisite.recommended_action, prerequisite_check: prerequisite });
        }
    }
    const resolvedSchStage = targetMode === 'schematic' ? resolveSchematicStageId(args?.stage) : undefined;
    const resolvedPcbStage = targetMode === 'pcb' ? resolvePcbStageId(args?.stage) : undefined;
    const switchSource = args?._source === 'user' ? 'user' : args?._source === 'system' ? 'system' : 'agent';
    setPicoLifecycleManually(
        targetMode,
        targetMode === 'schematic' ? resolvedSchStage : targetMode === 'pcb' ? resolvedPcbStage : null,
        switchSource,
        args?.reason || null,
        manager
    );

    let activeStageId: string | undefined;
    let stageMeta: Record<string, any> | undefined;

    if (targetMode === 'pcb') {
        activeStageId = manager.getActivePcbStage();
        const def = getPcbStage(manager.getActivePcbStage());
        if (def) {
            stageMeta = {
                stage_id: def.id,
                name: def.name,
                required_tools: def.requiredTools,
                allowed_actions: def.allowedActions,
                lint_rules: def.lintRules,
                verification_gates: def.verificationGates,
                doc_path: def.docPath,
            };
        }
    } else if (targetMode === 'schematic') {
        activeStageId = manager.getActiveSchematicStage();
        const def = getSchematicStage(manager.getActiveSchematicStage());
        if (def) {
            stageMeta = {
                stage_id: def.id,
                name: def.name,
                required_tools: def.requiredTools,
                linters: def.linters,
                verification_gates: def.verificationGates,
            };
        }
    }

    const scopeToStage = Boolean(args?.stage) || targetMode === 'schematic' || targetMode === 'pcb';
    const activeToolDefs = manager.getActiveTools(scopeToStage);
    const activeTools = activeToolDefs.map((t) => t.name);
    const stageToolSchemas = stageToolIndex(activeToolDefs);

    const stagePack =
        targetMode === 'schematic'
            ? buildSchematicStageTransition(manager.getActiveSchematicStage(), snap.rootSchPath)
            : targetMode === 'pcb'
              ? buildPcbStageTransition(manager.getActivePcbStage(), snap.pcbPath)
              : null;
    const projKey = getActiveProjectKey();
    if (args?.operating_mode === 'write' || args?.operating_mode === 'readonly' || args?.operating_mode === 'manufacturing') {
        setOperatingMode(projKey, args.operating_mode);
    }
    if (Array.isArray(args?.enable_toolsets) || Array.isArray(args?.disable_toolsets)) {
        setToolsetGroups(projKey, args?.enable_toolsets, args?.disable_toolsets);
    }
    const designMemory = getDesignMemory(projKey);
    const lifecycle = getPicoLifecycleState(manager);

    return JSON.stringify({
        ok: true,
        mode: targetMode,
        operating_mode: designMemory.operatingMode,
        enabled_toolsets: designMemory.enabledToolsets,
        toolset_docs: describeToolsetGroups(designMemory.enabledToolsets),
        active_stage: activeStageId ?? null,
        lifecycle: {
            mode: lifecycle.mode,
            stage: lifecycle.stageId,
            order: lifecycle.stageOrder,
            label: lifecycle.stageShortLabel,
            status: lifecycle.status,
            source: lifecycle.source,
            next: lifecycle.nextStageId,
        },
        reason: args?.reason || null,
        subsystem_prompt:
            targetMode === 'pcb'
                ? getPicoPcbPrompt()
                : targetMode === 'schematic'
                  ? getPicoSchematicPrompt()
                  : null,
        active_tools: activeTools,
        stage_tool_schemas: stageToolSchemas,
        stage_details: stageMeta ?? null,
        stage_transition: stagePack?.stage_transition ?? null,
        workspace_snapshot: snap,
        execution_protocol:
            'Subsystem rules loaded in `subsystem_prompt`. Batch operations via `batch` / `run_script` / `run_pcb_script`. Use `tool_search` -> `use_mcp_tool` only for extra tools not yet in your declared `tools[]`.',
        next_step:
            targetMode === 'orchestrator'
                ? 'Combined Schematic+PCB minimal orchestrator baseline active. Inspect/modify loaded files directly or enter deep stage mode via pico_switch_mode.'
                : stagePack?.stage_transition.advance_command
                  ? `Complete this stage's exit_gate, then advance via: ${stagePack.stage_transition.advance_command}`
                  : targetMode === 'schematic'
                    ? 'Run ERC on the populated schematic, inspect the full sheet and blocks, and report schematic sign-off.'
                    : 'Complete final PCB verification with DRC and 3D views, then report PCB sign-off.',
    });
}

export function handlePicoLoadSkill(
    args: Record<string, any>,
    manager: PicoStageManager = sharedPicoStageManager
): string {
    const subsystem = String(args?.subsystem || '').trim().toLowerCase();
    if (subsystem !== 'schematic' && subsystem !== 'pcb') {
        return `Error: pico_load_skill requires subsystem "schematic" or "pcb", got "${subsystem}".`;
    }
    const snap = computePicoWorkspaceSnapshot();

    if (subsystem === 'pcb') {
        const stageId = resolvePcbStageId(args?.stage);
        if (args?.stage && !stageId) return 'Error: Unknown PCB stage. Use a stage ID or a number from 1 to 5.';
        const activePcbStage = stageId ?? manager.getActivePcbStage();
        const def = getPcbStage(activePcbStage);
        const { focusedSkillMd, stage_transition } = buildPcbStageTransition(activePcbStage, snap.pcbPath);
        const compactPriors = rawCorpusPriors.split('\n').slice(0, 28).join('\n');
        return JSON.stringify({
            ok: true,
            subsystem: 'pcb',
            stage: activePcbStage,
            skill_md: focusedSkillMd,
            stage_definition: def ?? null,
            stage_transition,
            stage_tool_schemas: stageToolIndex(manager.getToolsForPcbStage(activePcbStage)),
            stage_manual_md: args?.stage ? (STAGE_DOC_MAP[activePcbStage] || focusedSkillMd) : undefined,
            corpus_priors_excerpt: compactPriors,
            stages: listPcbStages().map((s) => ({
                id: s.id,
                order: s.order,
                name: s.name,
                exit_gate: s.exitGate,
                next_stage: s.nextStage,
                backprop_target: s.backpropTarget ?? null,
                required_tools: s.requiredTools,
                allowed_actions: s.allowedActions,
            })),
        });
    }

    const schStageId = resolveSchematicStageId(args?.stage);
    if (args?.stage && !schStageId) return 'Error: Unknown schematic stage. Use a stage ID or a number from 1 to 3.';
    const activeSchStage = schStageId ?? manager.getActiveSchematicStage();
    const { focusedSkillMd, stage_transition } = buildSchematicStageTransition(activeSchStage, snap.rootSchPath);
    return JSON.stringify({
        ok: true,
        subsystem: 'schematic',
        stage: activeSchStage,
        skill_md: focusedSkillMd,
        stage_definition: getSchematicStage(activeSchStage) ?? null,
        stage_transition,
        stage_manual_md: args?.stage && SCHEMATIC_STAGE_DOC_MAP[activeSchStage] !== focusedSkillMd
            ? SCHEMATIC_STAGE_DOC_MAP[activeSchStage] : undefined,
        stage_tool_schemas: stageToolIndex(manager.getToolsForSchematicStage(activeSchStage)),
        stages: listSchematicStages().map((s) => ({
            id: s.id,
            order: s.order,
            name: s.name,
            exit_gate: s.exitGate,
            next_stage: s.nextStage,
            required_tools: s.requiredTools,
        })),
    });
}
