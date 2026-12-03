/**
 * schematicStageGatekeeper.ts — 3-Stage Schematic Workflow State & Guard
 *
 * Tracks single-sheet AND multi-sheet hierarchical schematic progress per project/file:
 *   Stage 1 (`stage_1_ground_parts`): Specs, companion passives/power sizing, & library verification
 *   Stage 2 (`stage_2_compile_schematic`): Declarative `kicad.json` authoring (auto-linted & compiled to `.kicad_sch`) + `ecad_manage_component` / `ecad_manage_layout`
 *   Stage 3 (`stage_3_verify_erc`): Unified Lint/Repair + KiCad 9 ERC Hard Gate + Visual Snip
 */

import { resolveSchematicStageAlias } from './schematicStages';

export interface TrackedBlockState {
    id: string;
    title: string;
    built: boolean;
}

export interface TrackedChildSheet {
    name: string;
    filename: string;
    childPath: string;
    ports: string[];
}

export interface SchematicWorkflowState {
    filePath: string;
    sheetCreated: boolean;
    isMultiSheetRoot: boolean;
    childSheets: TrackedChildSheet[];
    sheetPlanned: boolean;
    allocatedBlocks: TrackedBlockState[];
    symbolsVerifiedCount: number;
    labelsOptimized: boolean;
    hierarchyAudited: boolean;
    hierarchyPassed: boolean;
    ercRun: boolean;
    ercPassed: boolean;
    updatedAt: number;
}

const workflowMap = new Map<string, SchematicWorkflowState>();

function normPath(p: string): string {
    return (p || '').trim().replace(/\\/g, '/').toLowerCase();
}

function getOrCreate(filePath: string): SchematicWorkflowState {
    const key = normPath(filePath);
    let state = workflowMap.get(key);
    if (!state) {
        state = {
            filePath,
            sheetCreated: false,
            isMultiSheetRoot: false,
            childSheets: [],
            sheetPlanned: false,
            allocatedBlocks: [],
            symbolsVerifiedCount: 0,
            labelsOptimized: false,
            hierarchyAudited: false,
            hierarchyPassed: false,
            ercRun: false,
            ercPassed: false,
            updatedAt: Date.now(),
        };
        workflowMap.set(key, state);
    }
    state.updatedAt = Date.now();
    return state;
}

export function recordSchematicSheetCreated(filePath: string): void {
    if (!filePath) return;
    const s = getOrCreate(filePath);
    s.sheetCreated = true;
}

export function recordHierarchicalSheetsPlanned(
    rootPath: string,
    sheets: Array<{ name: string; filename: string; child_path?: string; childPath?: string; ports?: string[] }>
): void {
    if (!rootPath) return;
    const s = getOrCreate(rootPath);
    s.sheetCreated = true;
    s.isMultiSheetRoot = true;
    s.sheetPlanned = true;
    s.childSheets = (sheets || []).map((sh) => ({
        name: sh.name,
        filename: sh.filename,
        childPath: sh.child_path || sh.childPath || sh.filename,
        ports: Array.isArray(sh.ports) ? sh.ports : [],
    }));
    for (const child of s.childSheets) {
        if (child.childPath) {
            recordSchematicSheetCreated(child.childPath);
        }
    }
}

export function recordSchematicSheetPlanned(
    filePath: string,
    blocks: Array<{ id?: string; title?: string }>
): void {
    if (!filePath) return;
    const s = getOrCreate(filePath);
    s.sheetCreated = true;
    s.sheetPlanned = true;
    const existingBuilt = new Set(
        s.allocatedBlocks.filter((b) => b.built).map((b) => b.id.toLowerCase())
    );
    s.allocatedBlocks = (blocks || []).map((b, idx) => {
        const id = String(b.id || `block_${idx + 1}`);
        const title = String(b.title || id);
        return { id, title, built: existingBuilt.has(id.toLowerCase()) };
    });
}

export function recordSchematicBlockBuilt(filePath: string, blockIdOrTitle?: string, labelsClear = true): void {
    if (!filePath) return;
    const s = getOrCreate(filePath);
    s.sheetCreated = true;
    s.sheetPlanned = true;
    s.labelsOptimized = labelsClear;
    s.ercPassed = false;
    const q = (blockIdOrTitle || '').trim().toLowerCase();
    if (!q) return;
    const match = s.allocatedBlocks.find(
        (b) =>
            b.id.toLowerCase() === q ||
            b.title.toLowerCase() === q ||
            b.title.toLowerCase().includes(q) ||
            q.includes(b.id.toLowerCase())
    );
    if (match) {
        match.built = true;
    } else {
        s.allocatedBlocks.push({ id: q, title: blockIdOrTitle || q, built: true });
    }
}

export function recordKicadJsonCompiled(
    filePath: string,
    componentCount = 0,
    blockCount = 0,
): void {
    if (!filePath) return;
    const s = getOrCreate(filePath);
    s.sheetCreated = true;
    s.sheetPlanned = true;
    s.labelsOptimized = true;
    s.ercPassed = false;
    if (componentCount > 0 && s.symbolsVerifiedCount === 0) {
        s.symbolsVerifiedCount = componentCount;
    }
    if (s.allocatedBlocks.length === 0) {
        const count = Math.max(1, blockCount);
        for (let i = 0; i < count; i++) {
            s.allocatedBlocks.push({ id: `kicad_json_block_${i + 1}`, title: `Block ${i + 1}`, built: true });
        }
    } else {
        for (const b of s.allocatedBlocks) {
            b.built = true;
        }
    }
}

export function recordLabelsOptimized(filePath: string, labelsClear = true): void {
    if (!filePath) return;
    const s = getOrCreate(filePath);
    s.labelsOptimized = labelsClear;
}

export function recordHierarchyAudited(filePath: string, passed: boolean): void {
    if (!filePath) return;
    const s = getOrCreate(filePath);
    s.hierarchyAudited = true;
    s.hierarchyPassed = passed;
}

export function recordSchematicErcResult(filePath: string, passed: boolean): void {
    if (!filePath) return;
    const s = getOrCreate(filePath);
    s.ercRun = true;
    s.ercPassed = passed;
}

export function getSchematicWorkflowState(filePath?: string | null): SchematicWorkflowState | undefined {
    if (filePath) {
        return workflowMap.get(normPath(filePath));
    }
    let latest: SchematicWorkflowState | undefined;
    for (const st of workflowMap.values()) {
        if (!latest || st.updatedAt > latest.updatedAt) {
            latest = st;
        }
    }
    return latest;
}

/**
 * Legacy manual placement guard: gently directs raw single-part placement toward
 * the atomic `ecad_apply_schematic_plan` compiler when no plan has been compiled yet.
 */
export function checkSchematicPlacementGuard(
    filePath: string | undefined
): { shouldNudge: boolean; guidance?: string } {
    if (!filePath) return { shouldNudge: false };
    const s = workflowMap.get(normPath(filePath));
    if (s && s.sheetCreated && !s.sheetPlanned && s.allocatedBlocks.length === 0) {
        return {
            shouldNudge: true,
            guidance:
                'WORKFLOW HINT: Prefer editing kicad.json via write_file/edit_file (auto-linted & compiled with grid-aligned auto-placement and pin-side power routing) or ecad_manage_component / ecad_manage_layout.',
        };
    }
    return { shouldNudge: false };
}

/**
 * Formats a compact (<120 tokens) 3-stage progress checklist injected into <pico_workspace_status>.
 */
export function formatSchematicGatekeeperChecklist(activeFilePath?: string | null): string | null {
    const state = getSchematicWorkflowState(activeFilePath);
    if (!state) return null;

    const pendingBlocks = state.allocatedBlocks.filter((b) => !b.built);
    const builtCount = state.allocatedBlocks.length - pendingBlocks.length;

    let nextStep = '';
    if (state.allocatedBlocks.length === 0 && !state.isMultiSheetRoot) {
        if (state.symbolsVerifiedCount === 0) {
            nextStep =
                'Step 1->2: Run deep_web_search({ mode: "circuit_design", query: "..." }) once, then write others/circuit/kicad.json directly via write_file/edit_file (system auto-checks all symbols, pins & footprints in parallel).';
        } else {
            nextStep =
                'Stage 2: Write/edit kicad.json via write_file/edit_file to auto-lint and compile all blocks/sheets onto the active .kicad_sch.';
        }
    } else if (state.isMultiSheetRoot && state.childSheets.length > 0 && pendingBlocks.length === 0) {
        const unbuiltChild = state.childSheets.find((c) => {
            const cs = workflowMap.get(normPath(c.childPath));
            return !cs || cs.allocatedBlocks.length === 0;
        });
        if (unbuiltChild) {
            nextStep = `Stage 2 (Child Sheet "${unbuiltChild.name}"): Populate sheet "${unbuiltChild.filename}" inside kicad.json via edit_file.`;
        } else if (!state.ercPassed) {
            nextStep = `Stage 3: Run ecad_lint_and_repair_schematic({ sch_path: "${state.filePath}", auto_repair: true }), ecad_run_erc, and ecad_snip_view.`;
        } else {
            nextStep = 'All 3 schematic stages & multi-sheet ERC PASS (0 errors).';
        }
    } else if (pendingBlocks.length > 0) {
        nextStep = `Stage 2: Complete remaining ${pendingBlocks.length} block(s) in kicad.json (${builtCount}/${state.allocatedBlocks.length} built).`;
    } else if (!state.ercPassed) {
        nextStep = `Stage 3: Run ecad_lint_and_repair_schematic({ sch_path: "${state.filePath}", auto_repair: true }), ecad_run_erc (0 errors), and ecad_snip_view.`;
    } else {
        nextStep = 'All 3 schematic stages & ERC PASS (0 errors).';
    }

    const lines = [
        `  schematic_pipeline_file: ${state.filePath}`,
        `  schematic_stage_progress: verified=${state.symbolsVerifiedCount} | compiled_blocks=${builtCount}/${state.allocatedBlocks.length} | multi_sheet=${state.isMultiSheetRoot ? state.childSheets.length : 0} | labels_opt=${state.labelsOptimized ? 'YES' : 'NO'} | erc=${state.ercPassed ? 'PASS' : state.ercRun ? 'FAIL' : 'PENDING'}`,
        `  schematic_next_step: ${nextStep}`,
    ];
    if (pendingBlocks.length > 0) {
        lines.push(
            `  pending_blocks: [${pendingBlocks.map((b) => `${b.id}:"${b.title}"`).join(', ')}]`
        );
    }
    return lines.join('\n');
}

export function recordSymbolVerified(filePath?: string | null): void {
    const state = getSchematicWorkflowState(filePath);
    if (state) {
        state.symbolsVerifiedCount += 1;
        state.updatedAt = Date.now();
    }
}

export function evaluateSchematicStageTransition(
    targetStage: string,
    activeFilePath?: string | null
): { ok: boolean; missing_prerequisites: string[]; recommended_action?: string } {
    const state = getSchematicWorkflowState(activeFilePath);
    if (!state) {
        return { ok: true, missing_prerequisites: [] };
    }
    const resolved = resolveSchematicStageAlias(targetStage) ?? targetStage;
    const missing: string[] = [];
    if (resolved === 'stage_3_verify_erc') {
        const unbuilt = state.allocatedBlocks.filter((b) => !b.built);
        if (unbuilt.length > 0) {
            missing.push(
                `${unbuilt.length} planned block(s) still unbuilt: [${unbuilt.map((b) => b.id).join(', ')}]. Compile them via kicad.json before Stage 3 verification.`
            );
        }
    }
    return {
        ok: missing.length === 0,
        missing_prerequisites: missing,
        recommended_action: missing[0],
    };
}
