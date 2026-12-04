import { invoke } from '@tauri-apps/api/core';

export interface KicadJsonLintIssue {
    rule_id: string;
    severity: string;
    location?: string | null;
    path?: string | null;
    component?: string | null;
    message: string;
    remediation?: string | null;
    suggestions?: string[];
    valid_pins?: Array<string | { num: string; name?: string; type?: string }>;
}

export interface KicadJsonLintReport {
    ok: boolean;
    error_count: number;
    warning_count: number;
    elapsed_ms: number;
    component_count: number;
    sheet_count: number;
    block_count: number;
    issues: KicadJsonLintIssue[];
}

export interface KicadJsonSyncResult {
    status: 'COMPILED' | 'LINT_ONLY' | 'LINT_REJECTED' | 'COMPILE_ERROR' | string;
    json_path: string;
    root_sch_path?: string | null;
    compiled_files?: string[];
    component_count?: number;
    uuids_synced?: number;
    lint: KicadJsonLintReport;
    compile_error?: string | null;
}

/**
 * Matches ONLY `kicad.json` or `*.kicad.json` (never `circuit.json` or other JSON files).
 */
export function isPcbJsonPath(filePath: string): boolean {
    if (!filePath || typeof filePath !== 'string') return false;
    const base = filePath.replace(/\\/g, '/').split('/').pop()?.toLowerCase() || '';
    return base === 'pcb.json' || base.endsWith('.pcb.json');
}

export function isKicadJsonPath(filePath: string): boolean {
    if (!filePath || typeof filePath !== 'string') return false;
    const base = filePath.replace(/\\/g, '/').split('/').pop()?.toLowerCase() || '';
    return base === 'kicad.json' || base.endsWith('.kicad.json') || isPcbJsonPath(filePath);
}

function formatIssueLine(issue: KicadJsonLintIssue): string {
    const comp = issue.component ? ` [${issue.component}]` : '';
    const locVal = issue.location || issue.path;
    const loc = locVal ? ` @ ${locVal}` : '';
    const extras: string[] = [];
    if (issue.valid_pins && issue.valid_pins.length > 0) {
        const pinLabels = issue.valid_pins.map((p) =>
            typeof p === 'string' ? p : `${p.num}${p.name ? `(${p.name})` : ''}`
        );
        extras.push(`valid_pins=[${pinLabels.join(', ')}]`);
    }
    if (issue.suggestions && issue.suggestions.length > 0) {
        extras.push(`suggestions=[${issue.suggestions.join(', ')}]`);
    }
    if (issue.remediation) {
        extras.push(`fix: ${issue.remediation}`);
    }
    const suffix = extras.length > 0 ? ` | ${extras.join(' | ')}` : '';
    return `- ${issue.severity.toUpperCase()} ${issue.rule_id}${comp}${loc}: ${issue.message}${suffix}`;
}


function isPowerRailNetName(netName: string): boolean {
    const clean = (netName || "").trim().toUpperCase();
    return /^(\+\d+(\.\d+)?V\d*|\+\d+V\d+|VCC|VDD|VDDA|VDDD|VBUS|VIN|VBAT|VSYS|AVDD|DVDD|3V3|5V|12V|24V)$/i.test(clean);
}

function isGroundRailNetName(netName: string): boolean {
    const clean = (netName || "").trim().toUpperCase();
    return /^(GND|AGND|DGND|PGND|GNDA|GNDD|GNDREF|VSS|VSSA|EARTH|CHASSIS)$/i.test(clean);
}

export function lintKicadJsonDirectElectricalRules(rawJsonText: string): KicadJsonLintIssue[] {
    const issues: KicadJsonLintIssue[] = [];
    if (!rawJsonText || typeof rawJsonText !== "string") return issues;
    let parsed: any;
    try {
        parsed = JSON.parse(rawJsonText);
    } catch {
        return issues;
    }

    const inspectBlock = (blk: any, scope: string) => {
        const comps = Array.isArray(blk?.components) ? blk.components : [];
        for (const comp of comps) {
            const ref = String(comp?.ref || "").trim();
            const val = String(comp?.val || comp?.value || "").trim();
            const lib = String(comp?.lib || "").trim();
            const pinsObj = comp?.pins && typeof comp.pins === "object" ? comp.pins : {};
            const pinEntries = Object.entries(pinsObj)
                .map(([k, v]) => [String(k).trim(), String(v ?? "").trim()] as const)
                .filter(([, net]) => net.length > 0 && net.toUpperCase() !== "NC");

            // Check 1: Direct combined Power+Ground net name (e.g. "+3V3/GND" or "VCC_GND")
            for (const [pinKey, net] of pinEntries) {
                if (/(^|[\/_-])(GND|AGND|DGND|PGND|VSS)($|[\/_-])/i.test(net) &&
                    /(^|[\/_+-])(\+?3V3|\+?5V|\+?12V|\+?24V|VCC|VDD|VBUS|VBAT)($|[\/_-])/i.test(net)) {
                    issues.push({
                        rule_id: "LINT_KJ_009",
                        severity: "error",
                        location: scope,
                        component: ref,
                        message: `Pin ${ref}.${pinKey} assigns combined power-and-ground net name "${net}". Power and ground rails must never be merged into one net.`,
                        remediation: `Separate the power supply net (e.g. "+3V3" or "+5V") and ground net ("GND") on ${ref}.`,
                    });
                }
            }

            // Check 2: 2-pin passive component (R, C, L, FB, D, LED, J, JP) with both pins tied to the exact same net
            if (pinEntries.length === 2 && /^(R|C|L|FB|D|LED|JP|F)\d+$/i.test(ref)) {
                const netA = pinEntries[0][1];
                const netB = pinEntries[1][1];
                if (netA === netB) {
                    issues.push({
                        rule_id: "LINT_KJ_010",
                        severity: "error",
                        location: scope,
                        component: ref,
                        message: `2-pin passive component ${ref} (${val || lib}) has both pins (${pinEntries[0][0]}, ${pinEntries[1][0]}) shorted to the exact same net "${netA}".`,
                        remediation: `Connect the two terminals of ${ref} to their distinct nets (e.g. signal/rail and GND).`,
                    });
                }

                // Check 3: 0-ohm resistor, jumper, or inductor/ferrite bead directly shorting a power rail to GND or two distinct power rails together
                const isZeroOhmOrDirectBridge =
                    /^(L|FB|JP|F)\d+$/i.test(ref) ||
                    (/^(R)\d+$/i.test(ref) && /^(0|0R|0\.0|0\s*OHM|0Ω|JUMPER)$/i.test(val));
                if (isZeroOhmOrDirectBridge) {
                    const aPwr = isPowerRailNetName(netA);
                    const bPwr = isPowerRailNetName(netB);
                    const aGnd = isGroundRailNetName(netA);
                    const bGnd = isGroundRailNetName(netB);
                    if ((aPwr && bGnd) || (aGnd && bPwr)) {
                        issues.push({
                            rule_id: "LINT_KJ_009",
                            severity: "error",
                            location: scope,
                            component: ref,
                            message: `CRITICAL SHORT: ${ref} (${val || lib}) directly shorts power rail "${aPwr ? netA : netB}" to ground "${aGnd ? netA : netB}".`,
                            remediation: `Remove the direct bridge between power and ground on ${ref} or replace with a decoupling capacitor.`,
                        });
                    }
                }
            }
        }
    };

    if (Array.isArray(parsed?.blocks)) {
        parsed.blocks.forEach((b: any, i: number) => inspectBlock(b, `blocks[${i}](${b?.id || ""})`));
    }
    if (Array.isArray(parsed?.sheets)) {
        parsed.sheets.forEach((s: any, si: number) => {
            if (Array.isArray(s?.blocks)) {
                s.blocks.forEach((b: any, bi: number) => inspectBlock(b, `sheets[${si}](${s?.id || ""}).blocks[${bi}](${b?.id || ""})`));
            }
        });
    }
    return issues;
}

async function runPostCompileSchematicAudit(compiledFiles: string[]): Promise<string[]> {
    const auditLines: string[] = [];
    if (!Array.isArray(compiledFiles) || compiledFiles.length === 0) return auditLines;
    try {
        const { lintKicadSchematicSExpr } = await import(
            "../../agents/specialists/pico/schematic/harness/kicadSchSExprLinter"
        );
        for (const schFile of compiledFiles) {
            if (!schFile || !schFile.toLowerCase().endsWith(".kicad_sch")) continue;
            let sexpText = "";
            try {
                sexpText = await invoke<string>("read_file", { path: schFile });
            } catch {
                continue;
            }
            if (!sexpText) continue;

            let report = lintKicadSchematicSExpr(sexpText);
            const hasLabelCollision = report.violations.some((v) => v.ruleId === "SCH_LINT_020");
            if (hasLabelCollision) {
                try {
                    await invoke("ecad_optimize_schematic_labels", { schPath: schFile });
                    sexpText = await invoke<string>("read_file", { path: schFile });
                    report = lintKicadSchematicSExpr(sexpText);
                } catch {}
            }

            const criticalRules = new Set([
                "SCH_LINT_004",
                "SCH_LINT_020",
                "ERC-POWER-SHORT",
                "ERC-NET-LABEL-COLLISION",
                "ERC-MAINS-GND-MIXING",
                "ERC-COMPONENT-SHORTED",
                "ERC-PIN-CONTENTION",
                "SCH_LINT_006",
            ]);
            const relevant = report.violations.filter(
                (v) => v.severity === "ERROR" || criticalRules.has(v.ruleId)
            );
            const sheetName = schFile.replace(/\\/g, "/").split("/").pop() || schFile;
            for (const v of relevant.slice(0, 12)) {
                const coords = typeof v.x === "number" && typeof v.y === "number" ? ` @ (${v.x}, ${v.y})mm` : "";
                const refTag = v.ref ? ` [${v.ref}]` : "";
                auditLines.push(
                    `- ${v.severity} ${v.ruleId}${refTag} (${sheetName}${coords}): ${v.message} | fix: ${v.remediation}`
                );
            }
        }
    } catch {}
    return auditLines;
}

async function triggerEcadCanvasSync(
    rootSchPath?: string | null,
    compiledFiles?: string[],
): Promise<void> {
    if (!rootSchPath || typeof window === 'undefined') return;
    try {
        const { useEcadStore } = await import('../../../stores/ecadStore');
        const store = useEcadStore.getState();
        const curRoot = store.project?.root_sch_path?.replace(/\\/g, '/').toLowerCase();
        const nextRoot = rootSchPath.replace(/\\/g, '/').toLowerCase();
        if (!curRoot || curRoot !== nextRoot) {
            void store.openProject(rootSchPath, { preferredTab: 'schematic', silent: true });
        } else {
            const changed = compiledFiles && compiledFiles.length > 0 ? compiledFiles : [rootSchPath];
            store.scheduleRefresh(140, changed);
        }
    } catch {
        // Store sync is best-effort in headless/non-UI contexts
    }
}

async function notifySchematicGatekeeperCompiled(
    rootSchPath?: string | null,
    componentCount = 0,
    blockCount = 0,
): Promise<void> {
    if (!rootSchPath) return;
    try {
        const { recordKicadJsonCompiled } = await import(
            '../../agents/specialists/pico/schematic/schematicStageGatekeeper'
        );
        recordKicadJsonCompiled(rootSchPath, componentCount, blockCount);
    } catch {
        // Best-effort lifecycle sync
    }
}

/**
 * Post-write/edit hook invoked ONLY when `kicad.json` is written or edited.
 * Runs the native Rust pre-compile linter and atomic `.kicad_sch` compiler,
 * returning immediate structured feedback inside the `write_file`/`edit_file` tool response.
 */
export async function runKicadJsonPostWriteHook(resolvedPath: string): Promise<string> {
    if (!isKicadJsonPath(resolvedPath)) return '';
    if (isPcbJsonPath(resolvedPath)) {
        try {
            const res = await invoke<any>('ecad_lint_and_sync_pcb_json', {
                jsonPath: resolvedPath,
                autoPlace: false,
                autoroute: false,
                runVerify: false,
            });
            const lint = res?.lint || {};
            if (res?.pcb_path && typeof window !== 'undefined') {
                try {
                    const { useEcadStore } = await import('../../../stores/ecadStore');
                    useEcadStore.getState().scheduleRefresh(120, [res.pcb_path]);
                } catch {}
            }
            if (res?.status === 'LINT_REJECTED') {
                const errs = (lint.issues || []).filter((i: any) => i.severity === 'error').slice(0, 12).map(formatIssueLine);
                return [`[PCB.JSON LINTER REJECTED | ${lint.error_count || 0} error(s) — .kicad_pcb NOT updated]`, ...errs].join('\n');
            }
            if (res?.status === 'COMPILE_ERROR') {
                return `[PCB.JSON SYNC FAILED]: ${res?.compile_error || 'Unknown pcb.json sync error'}`;
            }
            return `[PCB.JSON LINT PASSED & SYNCED | ${res?.placement_count ?? lint.placement_count ?? 0} footprint(s) applied to ${res?.pcb_path || '.kicad_pcb'} in ${lint.elapsed_ms ?? 0}ms]`;
        } catch (err: any) {
            return `[PCB.JSON SYNC ERROR]: ${err?.message || String(err)}`;
        }
    }
    let choreoMod: typeof import("../../../stores/ecad/ecadChoreographyStore") | null = null;
    if (typeof window !== "undefined") {
        try {
            choreoMod = await import("../../../stores/ecad/ecadChoreographyStore");
            choreoMod.useEcadChoreographyStore.getState().beginEcadToolRun();
            await choreoMod.useEcadChoreographyStore.getState().capturePreMutationSnapshot({ force: false });
        } catch {
            choreoMod = null;
        }
    }
    try {
        let directElectricalIssues: KicadJsonLintIssue[] = [];
        try {
            const rawJsonText = await invoke<string>('read_file', { path: resolvedPath });
            directElectricalIssues = lintKicadJsonDirectElectricalRules(rawJsonText);
        } catch {}

        const hasDirectErrors = directElectricalIssues.some((i) => i.severity === 'error');
        const res = await invoke<KicadJsonSyncResult>('ecad_lint_and_sync_kicad_json', {
            path: resolvedPath,
            compile: !hasDirectErrors,
        });
        if (directElectricalIssues.length > 0) {
            res.lint.issues = [...directElectricalIssues, ...(res.lint.issues || [])];
            res.lint.error_count = (res.lint.error_count || 0) + directElectricalIssues.filter((i) => i.severity === 'error').length;
            if (hasDirectErrors) {
                res.status = 'LINT_REJECTED';
            }
        }

        const { lint } = res;
        if (res.status !== 'COMPILED' && res.root_sch_path) {
            void triggerEcadCanvasSync(res.root_sch_path, []);
        }
        if (res.status === 'LINT_REJECTED') {
            const errors = lint.issues.filter(i => i.severity === 'error');
            const warnings = lint.issues.filter(i => i.severity !== 'error');
            const lines = [
                `[KICAD.JSON LINTER REJECTED | ${lint.error_count} error(s), ${lint.warning_count} warning(s) in ${lint.elapsed_ms}ms — .kicad_sch NOT updated]`,
                ...errors.slice(0, 18).map(formatIssueLine),
            ];
            if (errors.length > 18) {
                lines.push(`- ... and ${errors.length - 18} more error(s).`);
            }
            if (warnings.length > 0) {
                lines.push(...warnings.slice(0, 6).map(formatIssueLine));
            }
            if (res.compile_error) {
                lines.push(`- COMPILE_ERROR: ${res.compile_error}`);
            }
            lines.push('Action: Fix the reported errors in kicad.json via edit_file; re-compile runs automatically.');
            return lines.join('\n');
        }

        if (res.status === 'COMPILE_ERROR') {
            return [
                `[KICAD.JSON COMPILE FAILED | lint ok (${lint.elapsed_ms}ms) — previous .kicad_sch preserved]`,
                `- COMPILE_ERROR: ${res.compile_error || 'Unknown schematic compilation failure.'}`,
                'Action: Adjust block layout/bounds or pin connections in kicad.json via edit_file; re-compile runs automatically.',
            ].join('\n');
        }

        if (res.status === 'COMPILED') {
            const compiledFiles = Array.isArray(res.compiled_files) ? res.compiled_files : [];
            const compCount = typeof res.component_count === 'number' ? res.component_count : lint.component_count;
            const uuidsSynced = typeof res.uuids_synced === 'number' ? res.uuids_synced : 0;
            try {
                choreoMod?.useEcadChoreographyStore.getState().recordMutationIntent({
                    scope: 'sch',
                    action: 'kicad_json_compile',
                    label: 'Arranging schematic blocks',
                });
            } catch {}
            void triggerEcadCanvasSync(res.root_sch_path, compiledFiles);
            void notifySchematicGatekeeperCompiled(res.root_sch_path, compCount, lint.block_count ?? 0);
            const warnLines = lint.issues
                .filter(i => i.severity !== 'error')
                .slice(0, 6)
                .map(formatIssueLine);
            const sheetsStr = compiledFiles.length > 0
                ? compiledFiles.map(p => p.replace(/\\/g, '/').split('/').pop()).join(', ')
                : '(none)';
            const elapsedMs = typeof lint.elapsed_ms === 'number' ? lint.elapsed_ms : 0;
            const blockCount = typeof lint.block_count === 'number' ? lint.block_count : 0;
            const postCompileAuditLines = await runPostCompileSchematicAudit(
                compiledFiles.length > 0 ? compiledFiles : res.root_sch_path ? [res.root_sch_path] : []
            );
            const allWarnAndAudit = [...warnLines, ...postCompileAuditLines];
            const header = postCompileAuditLines.length > 0
                ? `[KICAD.JSON COMPILED WITH ${postCompileAuditLines.length} SCHEMATIC LINT ISSUE(S) | ${compCount} component(s), ${blockCount} block(s), ${lint.sheet_count} sheet(s) in ${elapsedMs}ms]`
                : `[KICAD.JSON LINT PASSED & COMPILED | ${compCount} component(s), ${blockCount} block(s), ${lint.sheet_count} sheet(s) in ${elapsedMs}ms]`;
            const detail = `Synced KiCad schematic(s): ${sheetsStr}${res.root_sch_path ? ` (root: ${res.root_sch_path})` : ''}. Permanent UUIDs & footprints synced (${uuidsSynced} updated in kicad.json).`;
            const scaleWarning = compCount > 0 && compCount < 30
                ? `\n[SCALE REQUIREMENT WARNING]: Compiled schematic only has ${compCount} components (ARC Circuit requires >= 30 components minimum — never create small 5-15 component circuits!). Immediately expand kicad.json via write_file/edit_file with complete power/protection, MCU/clock/debug, transceiver, and multi-channel I/O blocks so total components >= 30 before finishing.`
                : '';
            return (allWarnAndAudit.length > 0
                ? `${header}\n${detail}\nPost-Compile Linter & Warnings (${allWarnAndAudit.length}):\n${allWarnAndAudit.join('\n')}\nAction: Resolve any collision (SCH_LINT_004/020) or power/ground short (ERC-POWER-SHORT/ERC-NET-LABEL-COLLISION) in kicad.json or via ecad_manage_layout.`
                : `${header}\n${detail}`) + scaleWarning;
        }

        return `[KICAD.JSON LINT ${res.status} | ${lint.error_count} error(s), ${lint.warning_count} warning(s) in ${lint.elapsed_ms}ms]`;
    } catch (err: any) {
        const msg = err?.message || String(err || 'Unknown kicad.json linter error');
        return `[KICAD.JSON LINTER ERROR]: ${msg}`;
    }
}

async function resolveDefaultKicadEntryPath(
    rawFile: string | undefined,
    resolveEcadPath: (p?: string) => string | undefined,
): Promise<string | undefined> {
    if (rawFile && rawFile.trim()) {
        return resolveEcadPath(rawFile.trim());
    }
    try {
        const { useEcadStore } = await import('../../../stores/ecadStore');
        const proj = useEcadStore.getState().project;
        if (proj?.root_sch_path) return proj.root_sch_path;
        if (proj?.project_root) return `${proj.project_root.replace(/\\/g, '/')}/kicad.json`;
    } catch {}
    return resolveEcadPath('others/circuit/kicad.json');
}

/**
 * Dispatches `ecad_manage_component` and `ecad_manage_layout` to native Rust Tauri commands
 * and keeps the ECAD workspace UI synchronized on mutations.
 */
export async function executeKicadJsonEcadTool(
    toolName: 'ecad_manage_component' | 'ecad_manage_layout',
    args: Record<string, any>,
    resolveEcadPath: (p?: string) => string | undefined,
    scheduleWorkspaceRefresh: (path?: string, delayMs?: number) => Promise<void> | void,
): Promise<string> {
    const file = await resolveDefaultKicadEntryPath(args?.file || args?.sch_path || args?.path, resolveEcadPath);
    if (!file) {
        return JSON.stringify({
            ok: false,
            error: `${toolName} requires a 'file' path (e.g. others/circuit/kicad.json or .kicad_sch) or an open KiCad project.`,
        });
    }

    const action = String(args?.action || '').trim();
    if (!action) {
        return JSON.stringify({ ok: false, error: `${toolName} requires an 'action' argument.` });
    }

    try {
        if (toolName === 'ecad_manage_component') {
            const rawPatch = args?.patch ?? {};
            const patch = {
                reference: args?.ref ?? args?.reference ?? rawPatch.reference ?? rawPatch.ref,
                value: args?.value ?? rawPatch.value,
                footprint: args?.footprint ?? rawPatch.footprint,
                datasheet: args?.datasheet ?? rawPatch.datasheet,
                description: args?.description ?? rawPatch.description,
                at_mm: args?.at_mm ?? rawPatch.at_mm,
                dx_grid: typeof (args?.dx_grid ?? rawPatch.dx_grid) === 'number' ? (args?.dx_grid ?? rawPatch.dx_grid) : null,
                dy_grid: typeof (args?.dy_grid ?? rawPatch.dy_grid) === 'number' ? (args?.dy_grid ?? rawPatch.dy_grid) : null,
                dx_mm: typeof (args?.dx_mm ?? rawPatch.dx_mm) === 'number' ? (args?.dx_mm ?? rawPatch.dx_mm) : null,
                dy_mm: typeof (args?.dy_mm ?? rawPatch.dy_mm) === 'number' ? (args?.dy_mm ?? rawPatch.dy_mm) : null,
                angle: typeof (args?.angle ?? rawPatch.angle) === 'number' ? (args?.angle ?? rawPatch.angle) : null,
                rotate_deg: typeof (args?.rotate_deg ?? rawPatch.rotate_deg) === 'number' ? (args?.rotate_deg ?? rawPatch.rotate_deg) : null,
                mirror: args?.mirror ?? rawPatch.mirror,
                unit: args?.unit ?? rawPatch.unit,
                in_bom: args?.in_bom ?? rawPatch.in_bom,
                on_board: args?.on_board ?? rawPatch.on_board,
                dnp: args?.dnp ?? rawPatch.dnp,
                exclude_from_sim: args?.exclude_from_sim ?? rawPatch.exclude_from_sim,
                fields_autoplaced: args?.fields_autoplaced ?? rawPatch.fields_autoplaced,
                move_wires: args?.move_wires ?? rawPatch.move_wires,
                properties: args?.properties ?? rawPatch.properties,
                remove_properties: args?.remove_properties ?? rawPatch.remove_properties,
            };
            const res = await invoke<any>('ecad_manage_component', {
                file,
                action,
                target: args?.target ?? args?.id ?? args?.uuid ?? args?.ref ?? null,
                targets: Array.isArray(args?.targets) ? args.targets : null,
                patch: ['write', 'update', 'set'].includes(action.toLowerCase()) ? patch : null,
                updates: Array.isArray(args?.updates) ? args.updates : null,
            });
            if (!['fetch', 'batch_fetch', 'get', 'inspect'].includes(action.toLowerCase())) {
                void scheduleWorkspaceRefresh(res?.sheet_file || file, 180);
            }
            return JSON.stringify(res);
        }

        const res = await invoke<any>('ecad_manage_layout', {
            file,
            action,
            refs: Array.isArray(args?.refs) ? args.refs : null,
            blockId: args?.block_id ?? null,
            newBlockId: args?.new_block_id ?? null,
            dxMm: typeof args?.dx_mm === 'number' ? args.dx_mm : null,
            dyMm: typeof args?.dy_mm === 'number' ? args.dy_mm : null,
            dxGrid: typeof args?.dx_grid === 'number' ? args.dx_grid : null,
            dyGrid: typeof args?.dy_grid === 'number' ? args.dy_grid : null,
            netName: args?.net_name ?? null,
            labelText: args?.label_text ?? args?.label ?? null,
            atMm: Array.isArray(args?.at_mm) ? args.at_mm : null,
            angle: typeof args?.angle === 'number' ? args.angle : null,
            sheetId: args?.sheet_id ?? null,
            newSheetId: args?.new_sheet_id ?? null,
            targetSheetId: args?.target_sheet_id ?? null,
            title: args?.title ?? null,
            filename: args?.filename ?? null,
            paper: args?.paper ?? null,
            row: typeof args?.row === 'number' ? args.row : null,
            ports: Array.isArray(args?.ports) ? args.ports : null,
            addPorts: Array.isArray(args?.add_ports) ? args.add_ports : null,
            removePorts: Array.isArray(args?.remove_ports) ? args.remove_ports : null,
            bounds: Array.isArray(args?.bounds) ? args.bounds : null,
            powerFlags: Array.isArray(args?.power_flags) ? args.power_flags : null,
            notes: Array.isArray(args?.notes) ? args.notes : null,
            moveBlocksTo: args?.move_blocks_to ?? null,
            operations: Array.isArray(args?.operations) ? args.operations : null,
        });
        if (!['list_structure', 'inspect_layout', 'get_spatial_info', 'spatial_info'].includes(action.toLowerCase())) {
            void scheduleWorkspaceRefresh(res?.root_sch_path || res?.sheet_file || file, 200);
        }
        return JSON.stringify(res);
    } catch (err: any) {
        return JSON.stringify({
            ok: false,
            tool: toolName,
            action,
            error: err?.message || String(err),
        });
    }
}
