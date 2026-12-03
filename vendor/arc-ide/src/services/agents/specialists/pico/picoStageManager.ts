/**
 * picoStageManager.ts — Dynamic 3-Level Mode & Stage Management for Pico Specialist Agent.
 *
 * Implements strict progressive disclosure between Orchestrator, Schematic, and PCB Stages 1–5:
 * - Level 1 (Orchestrator Baseline): Minimal 5-tool set to maximize KV-cache hit rate.
 * - Level 2 (Subsystem Specialist): Focused schematic or PCB domain tools on `pico_switch_mode`.
 * - Level 3 (Stage-Scoped Tools & Linters): Per-stage required tools, allowed actions, and gates.
 */

import { ToolDefinition } from '../../types';
import { RUN_SCRIPT_TOOL } from '../../orchestration/ProgrammaticSandbox';
import { ALL_SCHEMATIC_TOOLS, SCHEMATIC_STAGE_TOOLS } from './schematic/schematicTools';
import { PCB_STAGE_TOOLS, getPcbToolsForStage } from './pcb/pcbTools';
import {
    getSchematicStage,
    listSchematicStages,
    resolveSchematicStageAlias,
    SchematicStageDefinition,
    SchematicStageId,
} from './schematic/schematicStages';
import {
    getPcbStage,
    listPcbStages,
    PcbStageDefinition,
    PcbStageId,
} from './pcb/pcbStages';

export type PicoSubsystemMode = 'orchestrator' | 'schematic' | 'pcb';

export const PICO_MODE_SWITCH_TOOL: ToolDefinition = {
    name: 'pico_switch_mode',
    description:
        'Switch Pico specialist between "schematic", "pcb", or "orchestrator" subsystems (and optional stage index/ID) to load focused stage toolsets and verification gates.',
    parameters: {
        type: 'object',
        required: ['target_mode'],
        properties: {
            target_mode: {
                type: 'string',
                enum: ['schematic', 'pcb', 'orchestrator'],
                description: 'Target ECAD subsystem mode to activate.',
            },
            stage: {
                type: 'string',
                description:
                    'Optional stage ID to focus Level-3 tools (Schematic: "stage_1_ground_parts" .. "stage_3_verify_erc"; PCB: "stage_1_board_sync_dfm" .. "stage_5_verification_drc_export").',
            },
            reason: {
                type: 'string',
                description:
                    'Brief technical reason for mode switch (e.g. "Starting Stage 2 schematic compilation", "Transitioning to Stage 2 PCB floorplan").',
            },
        },
    },
    metadata: { category: 'PICO_CORE', mutating: false, parallelSafe: true },
};

export const PICO_LOAD_SKILL_TOOL: ToolDefinition = {
    name: 'pico_load_skill',
    description:
        'Load SKILL.md guidelines, empirical stage rules, LINT_001-014 rules, and hard quality gates for the active ECAD subsystem or stage.',
    parameters: {
        type: 'object',
        required: ['subsystem'],
        properties: {
            subsystem: {
                type: 'string',
                enum: ['schematic', 'pcb'],
                description: 'Subsystem SKILL.md to load.',
            },
            stage: {
                type: 'string',
                description:
                    'Optional stage ID filter (e.g. "stage_1_ground_parts", "stage_2_compile_schematic", "stage_1_board_sync_dfm").',
            },
        },
    },
    metadata: { category: 'PICO_CORE', mutating: false, parallelSafe: true },
};

export const PICO_MINIMAL_ORCHESTRATOR_TOOLS: ToolDefinition[] = [
    {
        name: 'ecad_check_dependencies',
        description:
            'Verify KiCad CLI, bundled Python pcbnew, official libraries, and arc-kicad-mcp readiness.',
        parameters: { type: 'object', properties: {} },
        metadata: { category: 'PICO_CORE', mutating: false, parallelSafe: true },
    },
    {
        name: 'ecad_workspace_state',
        description:
            'Read live Circuit UI state (opened project, active tab schematic/pcb_2d/pcb_3d, recent projects, storage folder, directory listing) or switch active Circuit tab.',
        parameters: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['get', 'switch_tab'], description: 'get (default) or switch_tab.' },
                tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'], description: 'Target Circuit tab when action=switch_tab.' },
                sheet_index: { type: 'number', description: 'Optional schematic sheet index.' },
                directory: { type: 'string', description: 'Optional directory path to list KiCad projects inside.' },
            },
        },
        metadata: { category: 'PICO_CORE', mutating: false, parallelSafe: true },
    },
    {
        name: 'ecad_create_schematic',
        description:
            'Create a new blank KiCad 9.0 project (.kicad_pro + .kicad_sch + kicad.json, optional .kicad_pcb) and load it into the Circuit UI.',
        parameters: {
            type: 'object',
            properties: {
                project_name: { type: 'string', description: 'New project name (stored under directory or default circuits folder).' },
                directory: { type: 'string', description: 'Optional parent directory path.' },
                file_path: { type: 'string', description: 'Optional explicit .kicad_sch path instead of project_name.' },
                paper: { type: 'string', enum: ['A4', 'A3'], description: 'Paper size (default A3).' },
                create_pcb: { type: 'boolean', description: 'Also create blank .kicad_pcb (default false).' },
                open_in_editor: { type: 'boolean', description: 'Open in Circuit UI immediately (default true).' },
                overwrite: { type: 'boolean', description: 'Overwrite existing file if true.' },
            },
        },
        metadata: { category: 'PICO_CORE', mutating: true, parallelSafe: false },
    },
    {
        name: 'ecad_open_project',
        description:
            'Open any KiCad project (.kicad_pro, .kicad_sch, .kicad_pcb, .glb, folder, or recent project name) directly in the Circuit UI.',
        parameters: {
            type: 'object',
            required: ['path'],
            properties: {
                path: {
                    type: 'string',
                    description: 'Path to KiCad project folder or file anywhere on disk, or recent project name.',
                },
                preferred_tab: {
                    type: 'string',
                    enum: ['schematic', 'pcb_2d', 'pcb_3d'],
                    description: 'Optional tab to focus after opening.',
                },
                sheet_index: { type: 'number', description: 'Optional schematic sheet index.' },
            },
        },
        metadata: { category: 'PICO_CORE', mutating: false, parallelSafe: false },
    },
    {
        name: 'ecad_get_summary',
        description:
            'Inspect schematic layout/health/components/nets or PCB board info with leveled token efficiency.',
        parameters: {
            type: 'object',
            properties: {
                file: { type: 'string', description: 'Path to .kicad_sch file.' },
                pcb_path: { type: 'string', description: 'Optional path to .kicad_pcb file.' },
                include_nets: {
                    type: 'boolean',
                    description: 'If true, exports and includes compact netlist connectivity.',
                },
                level: { type: 'string', enum: ['summary', 'pins', 'full'], description: 'Detail level.' },
                ref: { type: 'string', description: 'Optional reference filter (e.g. U1).' },
            },
        },
        metadata: { category: 'PICO_CORE', mutating: false, parallelSafe: true },
    },
    PICO_MODE_SWITCH_TOOL,
    PICO_LOAD_SKILL_TOOL,
    {
        name: 'tool_search',
        description:
            'Search specialized ECAD schematic, PCB (arc-pcb), 3D visualization (arc-3d), and stage tools by keyword or namespace, returning full JSON parameter schemas.',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: {
                query: {
                    type: 'string',
                    description: 'Keyword matching tool name, description, or parameters.',
                },
                namespace: {
                    type: 'string',
                    description: 'Optional filter by server/namespace (e.g. "arc-pcb", "arc-3d", "pico", "arc-stages").',
                },
                limit: { type: 'number', description: 'Max tools to return (default 8).' },
                compact: { type: 'boolean', description: 'Set true for compact summary.' },
            },
        },
        metadata: { category: 'DISCOVERY', mutating: false, parallelSafe: true },
    },
    {
        name: 'use_mcp_tool',
        description:
            'Invoke on-demand domain tools from configured servers (pico, arc-pcb, arc-3d, arc-stages, arc-mcad, kicad) without mutating root tool declarations.',
        parameters: {
            type: 'object',
            required: ['server_name', 'tool_name', 'arguments'],
            properties: {
                server_name: {
                    type: 'string',
                    enum: ['pico', 'arc-pcb', 'arc-3d', 'arc-stages', 'arc-mcad', 'kicad'],
                    description: 'Target MCP server or in-process ECAD domain gateway.',
                },
                tool_name: {
                    type: 'string',
                    description: 'Target tool name (e.g. ecad_edit_pcb, ecad_run_drc, ecad_export, ecad_apply_schematic_plan, pico_switch_mode).',
                },
                arguments: {
                    type: 'object',
                    description: 'Arguments JSON object matching the target tool schema.',
                },
            },
        },
        metadata: { category: 'MCP_GATEWAY', mutating: true, parallelSafe: false },
    },
    {
        name: 'read_file',
        description: 'Read a project file (such as others/circuit/kicad.json, SCHEMATIC_SPEC.md, or firmware pin definitions).',
        parameters: {
            type: 'object',
            required: ['path'],
            properties: {
                path: { type: 'string', description: 'Workspace-relative or absolute file path.' },
                start_line: { type: 'number' },
                end_line: { type: 'number' },
                full_file: { type: 'boolean' },
            },
        },
        metadata: { category: 'PICO_CORE', mutating: false, parallelSafe: true },
    },
    {
        name: 'write_file',
        description: 'Write a project file. Writing others/circuit/kicad.json automatically triggers the Rust pre-compile linter and atomic .kicad_sch compiler.',
        parameters: {
            type: 'object',
            required: ['path', 'content'],
            properties: {
                path: { type: 'string', description: 'Target file path (e.g. others/circuit/kicad.json).' },
                content: { type: 'string', description: 'Complete file contents.' },
                overwrite: { type: 'boolean', description: 'Set true to overwrite an existing file.' },
            },
        },
        metadata: { category: 'PICO_CORE', mutating: true, parallelSafe: false },
    },
    {
        name: 'edit_file',
        description: 'Surgically edit an existing file. Editing others/circuit/kicad.json automatically runs the Rust pre-compile linter and compiles .kicad_sch.',
        parameters: {
            type: 'object',
            required: ['path'],
            properties: {
                path: { type: 'string', description: 'Target file path (e.g. others/circuit/kicad.json).' },
                old_str: { type: 'string' },
                new_str: { type: 'string' },
                edits: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: { old_str: { type: 'string' }, new_str: { type: 'string' } },
                    },
                },
            },
        },
        metadata: { category: 'PICO_CORE', mutating: true, parallelSafe: false },
    },
    RUN_SCRIPT_TOOL,
];

export interface PicoLifecycleMeta {
    source: 'system' | 'agent' | 'user';
    reason: string | null;
    projectKey: string | null;
    blockedReason: string | null;
    updatedAt: number;
}

export class PicoStageManager {
    private currentMode: PicoSubsystemMode = 'orchestrator';
    private activeSchematicStage: SchematicStageId = 'stage_1_ground_parts';
    private activePcbStage: PcbStageId = 'stage_1_board_sync_dfm';
    private lifecycleMeta: PicoLifecycleMeta = {
        source: 'system',
        reason: null,
        projectKey: null,
        blockedReason: null,
        updatedAt: Date.now(),
    };
    private version = 0;
    private listeners = new Set<() => void>();

    private emitChange(): void {
        this.version += 1;
        for (const listener of this.listeners) {
            try {
                listener();
            } catch {
                // Isolate subscriber errors
            }
        }
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    getVersion(): number {
        return this.version;
    }

    getLifecycleMeta(): PicoLifecycleMeta {
        return { ...this.lifecycleMeta };
    }

    applyLifecycleUpdate(patch: {
        mode?: PicoSubsystemMode;
        schematicStage?: SchematicStageId | string;
        pcbStage?: PcbStageId;
        source?: 'system' | 'agent' | 'user';
        reason?: string | null;
        projectKey?: string | null;
        blockedReason?: string | null;
    }): void {
        if (patch.mode !== undefined) this.currentMode = patch.mode;
        if (patch.schematicStage !== undefined) {
            this.activeSchematicStage = resolveSchematicStageAlias(patch.schematicStage) ?? 'stage_1_ground_parts';
        }
        if (patch.pcbStage !== undefined) this.activePcbStage = patch.pcbStage;
        if (patch.source !== undefined) this.lifecycleMeta.source = patch.source;
        if (patch.reason !== undefined) this.lifecycleMeta.reason = patch.reason;
        if (patch.projectKey !== undefined) this.lifecycleMeta.projectKey = patch.projectKey;
        if (patch.blockedReason !== undefined) this.lifecycleMeta.blockedReason = patch.blockedReason;
        this.lifecycleMeta.updatedAt = Date.now();
        this.emitChange();
    }

    getMode(): PicoSubsystemMode {
        return this.currentMode;
    }

    setMode(mode: PicoSubsystemMode): void {
        this.currentMode = mode;
        this.lifecycleMeta.updatedAt = Date.now();
        this.emitChange();
    }

    getActiveSchematicStage(): SchematicStageId {
        return this.activeSchematicStage;
    }

    setSchematicStage(stage: SchematicStageId | string): void {
        this.activeSchematicStage = resolveSchematicStageAlias(stage) ?? 'stage_1_ground_parts';
        this.lifecycleMeta.updatedAt = Date.now();
        this.emitChange();
    }

    getActivePcbStage(): PcbStageId {
        return this.activePcbStage;
    }

    setPcbStage(stage: PcbStageId): void {
        this.activePcbStage = stage;
        this.lifecycleMeta.updatedAt = Date.now();
        this.emitChange();
    }

    getCurrentPcbStageDefinition(): PcbStageDefinition | undefined {
        return getPcbStage(this.activePcbStage);
    }

    getCurrentSchematicStageDefinition(): SchematicStageDefinition | undefined {
        return getSchematicStage(this.activeSchematicStage);
    }

    getToolsForPcbStage(stageId: PcbStageId): ToolDefinition[] {
        const def = getPcbStage(stageId);
        if (!def) return [...PICO_MINIMAL_ORCHESTRATOR_TOOLS, ...PCB_STAGE_TOOLS];
        const allowed = new Set(def.requiredTools);
        const stageTools = new Map([...PCB_STAGE_TOOLS, ...ALL_SCHEMATIC_TOOLS].map((tool) => [tool.name, tool]));
        return [
            ...PICO_MINIMAL_ORCHESTRATOR_TOOLS,
            ...Array.from(stageTools.values()).filter((t) => allowed.has(t.name)),
        ];
    }

    getToolsForSchematicStage(stageId: SchematicStageId | string): ToolDefinition[] {
        const def = getSchematicStage(stageId);
        if (!def) return [...PICO_MINIMAL_ORCHESTRATOR_TOOLS, ...SCHEMATIC_STAGE_TOOLS];
        const allowed = new Set(def.requiredTools);
        const stageTools = new Map([...ALL_SCHEMATIC_TOOLS, ...PCB_STAGE_TOOLS].map(tool => [tool.name, tool]));
        return [
            ...PICO_MINIMAL_ORCHESTRATOR_TOOLS,
            ...Array.from(stageTools.values()).filter((t) => allowed.has(t.name)),
        ];
    }

    getActiveTools(stageScoped = false): ToolDefinition[] {
        switch (this.currentMode) {
            case 'schematic':
                return stageScoped
                    ? this.getToolsForSchematicStage(this.activeSchematicStage)
                    : [...PICO_MINIMAL_ORCHESTRATOR_TOOLS, ...SCHEMATIC_STAGE_TOOLS];
            case 'pcb':
                return stageScoped
                    ? this.getToolsForPcbStage(this.activePcbStage)
                    : [...PICO_MINIMAL_ORCHESTRATOR_TOOLS, ...PCB_STAGE_TOOLS];
            case 'orchestrator':
            default:
                return PICO_MINIMAL_ORCHESTRATOR_TOOLS;
        }
    }

    getStatusSummary() {
        return {
            mode: this.currentMode,
            active_schematic_stage: this.activeSchematicStage,
            active_pcb_stage: this.activePcbStage,
            source: this.lifecycleMeta.source,
            reason: this.lifecycleMeta.reason,
            pcb_stages: listPcbStages().map((s) => s.id),
            schematic_stages: listSchematicStages().map((s) => s.id),
        };
    }

    getAllTools(): ToolDefinition[] {
        return [...PICO_MINIMAL_ORCHESTRATOR_TOOLS, ...SCHEMATIC_STAGE_TOOLS, ...PCB_STAGE_TOOLS];
    }
}

export const sharedPicoStageManager = new PicoStageManager();
