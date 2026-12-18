/**
 * ecadProjectManager.ts — Unified Circuit Project Management Service
 *
 * Single source of truth shared identically by:
 *   1. Circuit UI (EcadToolbar dropdown, NewKicadProjectModal, EcadWorkspace)
 *   2. Pico AI Tools (ecad_create_schematic, ecad_open_project, ecad_workspace_state)
 */

import { isTauriRuntime, tauriInvoke } from '../ipc/tauriClient';
import { mcpClientManager } from '../mcp/mcpClientManager';
import type { EcadActiveTab, EcadProjectInfo, RecentEcadFile } from '../../stores/ecad/ecadTypes';
import {
    buildBlankKiCad9Pcb,
    buildBlankKiCad9Project,
    buildBlankKiCad9Schematic,
    generateUuidV4,
    getDefaultCircuitProjectsRoot,
    inferPreferredTabForPath,
    normSlash,
    sanitizeKicadProjectName,
    setDefaultCircuitProjectsRoot,
} from './ecadBlankTemplates';

export {
    getDefaultCircuitProjectsRoot,
    inferPreferredTabForPath,
    sanitizeKicadProjectName,
    setDefaultCircuitProjectsRoot,
};

export interface CreateKicadProjectOptions {
    name?: string;
    directory?: string;
    filePath?: string;
    paper?: 'A4' | 'A3';
    overwrite?: boolean;
    createProject?: boolean;
    createPcb?: boolean;
    boardWidthMm?: number;
    boardHeightMm?: number;
    openInEditor?: boolean;
    preferredTab?: EcadActiveTab;
}

export interface CreateKicadProjectResult {
    ok: boolean;
    name: string;
    project_root: string;
    pro_path: string | null;
    root_sch_path: string;
    pcb_path: string | null;
    kicad_json_path: string | null;
    active_tab: EcadActiveTab;
    loaded_in_ui: boolean;
    project_info?: EcadProjectInfo | null;
    error?: string;
}

export interface OpenKicadProjectOptions {
    preferredTab?: EcadActiveTab;
    preferredSheetIndex?: number;
    silent?: boolean;
}

export interface DiscoveredCircuitProject {
    name: string;
    path: string;
    kind: 'folder' | 'project' | 'schematic' | 'pcb';
}

export interface LiveEcadWorkspaceState {
    has_project: boolean;
    project_name: string | null;
    project_root: string | null;
    pro_path: string | null;
    root_sch_path: string | null;
    pcb_path: string | null;
    sheets: string[];
    active_sheet_index: number;
    active_sheet: string | null;
    active_tab: EcadActiveTab;
    selected_ref: string | null;
    selected_net: string | null;
    component_count: number;
    net_count: number;
    erc_status: string;
    drc_status: string;
    default_projects_dir: string;
    recent_projects: Array<{ name: string; path: string; kind?: string }>;
    directory_projects?: DiscoveredCircuitProject[];
    auto_layout: {
        running: boolean;
        stage: number | null;
        total_stages: number | null;
        label: string | null;
        elapsed_ms: number | null;
        stage_elapsed_ms: number | null;
        last_duration_sec: number | null;
        last_timings: {
            total_ms: number;
            board_width_mm?: number;
            board_height_mm?: number;
            copper_layers?: number;
            stages: Array<{ stage: number; label: string; duration_ms: number; detail?: string | null }>;
        } | null;
        config: {
            side_mode: string;
            density_mode: string;
            copper_layers_mode: string;
        };
    };
}

export async function openKicadProjectInUi(
    rawPath: string,
    options?: OpenKicadProjectOptions
): Promise<{ ok: boolean; info: EcadProjectInfo | null; active_tab: EcadActiveTab; error?: string }> {
    const cleanPath = String(rawPath || '').trim();
    if (!cleanPath) {
        return { ok: false, info: null, active_tab: 'schematic', error: 'path is required.' };
    }
    if (!isTauriRuntime()) {
        return { ok: false, info: null, active_tab: 'schematic', error: 'Opening KiCad projects requires Arc IDE desktop runtime.' };
    }

    const { useEcadStore } = await import('../../stores/ecadStore');
    const preferredTab = inferPreferredTabForPath(cleanPath, options?.preferredTab);
    const info = await useEcadStore.getState().openProject(cleanPath, {
        preferredTab,
        preferredSheetIndex: options?.preferredSheetIndex,
        silent: options?.silent,
    });

    if (!info) {
        const err = useEcadStore.getState().lastError || `Failed to open KiCad project at ${cleanPath}`;
        return { ok: false, info: null, active_tab: useEcadStore.getState().activeTab, error: err };
    }

    if (typeof window !== 'undefined' && info?.project_root) {
        const normRoot = normSlash(info.project_root);
        (window as any).__arcEcadProjectRoot__ = normRoot;
        (window as any).__arcActiveProjectPath__ = normRoot;
        try {
            localStorage.setItem('projectPath', normRoot);
            localStorage.setItem('arc-active-project', normRoot);
        } catch {}
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('app-ui-navigate', { detail: { view: 'circuit', mode: 'circuit' } }));
    }

    return {
        ok: true,
        info,
        active_tab: useEcadStore.getState().activeTab,
    };
}

export async function createBlankKicadProject(
    options: CreateKicadProjectOptions
): Promise<CreateKicadProjectResult> {
    const paper: 'A4' | 'A3' = options.paper === 'A4' ? 'A4' : 'A3';
    const overwrite = Boolean(options.overwrite);
    const createProjectFile = options.createProject !== false;
    const createPcb = options.createPcb !== false;
    const openInEditor = options.openInEditor !== false;

    let projectName = '';
    let projectRoot = '';
    let schPath = '';
    let proPath: string | null = null;
    let pcbPath: string | null = null;

    if (options.filePath && options.filePath.trim()) {
        const normFile = normSlash(options.filePath.trim());
        const fileName = normFile.split('/').pop() || 'untitled.kicad_sch';
        const stem = sanitizeKicadProjectName(fileName) || 'untitled';
        const hasExt = /\.(kicad_sch|kicad_pro|kicad_pcb)$/i.test(normFile);
        if (hasExt) {
            const parent = normFile.slice(0, normFile.lastIndexOf('/')) || '.';
            projectName = stem;
            projectRoot = parent;
            schPath = `${parent}/${stem}.kicad_sch`;
        } else {
            projectName = stem;
            projectRoot = normFile;
            schPath = `${normFile}/${stem}.kicad_sch`;
        }
    } else {
        const safeName = sanitizeKicadProjectName(options.name || '');
        if (!safeName) {
            return {
                ok: false,
                name: '',
                project_root: '',
                pro_path: null,
                root_sch_path: '',
                pcb_path: null,
                kicad_json_path: null,
                active_tab: 'schematic',
                loaded_in_ui: false,
                error: 'Project name is required (letters, numbers, hyphens, or underscores).',
            };
        }
        const baseDir = normSlash(options.directory?.trim() || (await getDefaultCircuitProjectsRoot()));
        if (!baseDir) {
            return {
                ok: false,
                name: safeName,
                project_root: '',
                pro_path: null,
                root_sch_path: '',
                pcb_path: null,
                kicad_json_path: null,
                active_tab: 'schematic',
                loaded_in_ui: false,
                error: 'Could not resolve a target directory for the new KiCad project.',
            };
        }
        projectName = safeName;
        projectRoot = `${baseDir}/${safeName}`;
        schPath = `${projectRoot}/${safeName}.kicad_sch`;
    }

    proPath = createProjectFile ? `${projectRoot}/${projectName}.kicad_pro` : null;

    if (!isTauriRuntime()) {
        return {
            ok: false,
            name: projectName,
            project_root: projectRoot,
            pro_path: proPath,
            root_sch_path: schPath,
            pcb_path: null,
            kicad_json_path: null,
            active_tab: 'schematic',
            loaded_in_ui: false,
            error: 'Creating KiCad projects requires Arc IDE desktop runtime.',
        };
    }

    if (!overwrite) {
        const exists = await tauriInvoke<boolean>('file_exists', { path: schPath }).catch(() => false);
        if (exists) {
            return {
                ok: false,
                name: projectName,
                project_root: projectRoot,
                pro_path: proPath,
                root_sch_path: schPath,
                pcb_path: null,
                kicad_json_path: null,
                active_tab: 'schematic',
                loaded_in_ui: false,
                error: `A KiCad schematic already exists at ${schPath}. Choose another name or enable overwrite.`,
            };
        }
    }

    let createdViaMcp = false;
    try {
        const mcpRes = await mcpClientManager.callTool('kicad', 'kicad_create_schematic', {
            file_path: schPath,
            paper,
            overwrite,
            create_project: createProjectFile,
            create_pcb: createPcb,
            board_width_mm: options.boardWidthMm,
            board_height_mm: options.boardHeightMm,
        });
        if (!mcpRes.isError && mcpRes.content) {
            const parsed = typeof mcpRes.content === 'string' ? JSON.parse(mcpRes.content) : mcpRes.content;
            if (parsed?.schematic) {
                schPath = normSlash(String(parsed.schematic));
                proPath = parsed.project ? normSlash(String(parsed.project)) : proPath;
                pcbPath = parsed.pcb ? normSlash(String(parsed.pcb)) : null;
                createdViaMcp = true;
            }
        }
    } catch {
        // Direct atomic creation fallback below
    }

    if (!createdViaMcp) {
        const sheetUuid = generateUuidV4();
        const schContent = buildBlankKiCad9Schematic(paper, sheetUuid, projectName);
        await tauriInvoke('write_file', { path: schPath, content: schContent });
        if (createProjectFile && proPath) {
            const proContent = buildBlankKiCad9Project(projectName, sheetUuid);
            await tauriInvoke('write_file', { path: proPath, content: proContent });
        }
        if (createPcb) {
            const targetPcb = `${projectRoot}/${projectName}.kicad_pcb`;
            const blankPcbContent = buildBlankKiCad9Pcb(
                projectName,
                options.boardWidthMm ?? 80,
                options.boardHeightMm ?? 60,
                sheetUuid
            );
            await tauriInvoke('write_file', { path: targetPcb, content: blankPcbContent });
            pcbPath = targetPcb;
        }
    } else if (createPcb && !pcbPath) {
        const targetPcb = `${projectRoot}/${projectName}.kicad_pcb`;
        const blankPcbContent = buildBlankKiCad9Pcb(
            projectName,
            options.boardWidthMm ?? 80,
            options.boardHeightMm ?? 60
        );
        await tauriInvoke('write_file', { path: targetPcb, content: blankPcbContent }).catch(() => {});
        pcbPath = targetPcb;
    }

    let kicadJsonPath: string | null = `${projectRoot}/kicad.json`;
    try {
        await tauriInvoke('ecad_ensure_kicad_json', { path: schPath, projectName });
    } catch {
        kicadJsonPath = null;
    }

    let loadedInUi = false;
    let projectInfo: EcadProjectInfo | null = null;
    let activeTab: EcadActiveTab = options.preferredTab || 'schematic';

    if (openInEditor) {
        const opened = await openKicadProjectInUi(proPath || schPath, { preferredTab: activeTab });
        if (!opened.ok || !opened.info) {
            return {
                ok: false,
                name: projectName,
                project_root: projectRoot,
                pro_path: proPath,
                root_sch_path: schPath,
                pcb_path: pcbPath,
                kicad_json_path: kicadJsonPath,
                active_tab: activeTab,
                loaded_in_ui: false,
                error: opened.error || 'Project files were created, but Circuit could not open them.',
            };
        }
        loadedInUi = true;
        projectInfo = opened.info;
        activeTab = opened.active_tab;
        proPath = opened.info.pro_path ? normSlash(opened.info.pro_path) : proPath;
        schPath = opened.info.root_sch_path ? normSlash(opened.info.root_sch_path) : schPath;
        pcbPath = opened.info.pcb_path ? normSlash(opened.info.pcb_path) : pcbPath;
    }

    return {
        ok: true,
        name: projectName,
        project_root: projectRoot,
        pro_path: proPath,
        root_sch_path: schPath,
        pcb_path: pcbPath,
        kicad_json_path: kicadJsonPath,
        active_tab: activeTab,
        loaded_in_ui: loadedInUi,
        project_info: projectInfo,
    };
}

export async function switchEcadUiTab(
    tab: EcadActiveTab,
    sheetIndex?: number
): Promise<{ ok: boolean; active_tab: EcadActiveTab; active_sheet_index: number; error?: string }> {
    const { useEcadStore } = await import('../../stores/ecadStore');
    const state = useEcadStore.getState();
    if (!state.project) {
        return {
            ok: false,
            active_tab: state.activeTab,
            active_sheet_index: state.activeSheetIndex,
            error: 'No KiCad project is currently open in Circuit.',
        };
    }
    if (typeof sheetIndex === 'number' && sheetIndex >= 0 && sheetIndex < (state.project.sheets?.length || 1)) {
        state.setActiveSheetIndex(sheetIndex);
    }
    state.setActiveTab(tab);
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('app-ui-navigate', { detail: { view: 'circuit', mode: 'circuit' } }));
    }
    const next = useEcadStore.getState();
    return { ok: true, active_tab: next.activeTab, active_sheet_index: next.activeSheetIndex };
}

async function listProjectsInDir(dirPath: string): Promise<DiscoveredCircuitProject[]> {
    if (!isTauriRuntime() || !dirPath) return [];
    try {
        const nodes = await tauriInvoke<Array<{ name: string; path: string; is_dir?: boolean; type?: string }>>(
            'expand_folder',
            { path: dirPath }
        );
        if (!Array.isArray(nodes)) return [];
        const out: DiscoveredCircuitProject[] = [];
        for (const node of nodes) {
            if (!node?.name || node.name.startsWith('.')) continue;
            const lower = node.name.toLowerCase();
            if (node.is_dir || node.type === 'folder') {
                out.push({ name: node.name, path: normSlash(node.path), kind: 'folder' });
            } else if (lower.endsWith('.kicad_pro')) {
                out.push({ name: node.name, path: normSlash(node.path), kind: 'project' });
            } else if (lower.endsWith('.kicad_sch')) {
                out.push({ name: node.name, path: normSlash(node.path), kind: 'schematic' });
            } else if (lower.endsWith('.kicad_pcb')) {
                out.push({ name: node.name, path: normSlash(node.path), kind: 'pcb' });
            }
        }
        return out.slice(0, 40);
    } catch {
        return [];
    }
}

export async function getLiveEcadWorkspaceState(listDirectory?: string): Promise<LiveEcadWorkspaceState> {
    const { useEcadStore } = await import('../../stores/ecadStore');
    const state = useEcadStore.getState();
    const proj = state.project;
    const defaultDir = await getDefaultCircuitProjectsRoot();

    const ercStatus = state.ercReport
        ? `${state.ercReport.passed ? 'PASS' : 'FAIL'} (${state.ercReport.error_count}E/${state.ercReport.warning_count}W)`
        : 'not_run';
    const drcStatus = state.drcReport
        ? `${state.drcReport.passed ? 'PASS' : 'FAIL'} (${state.drcReport.error_count}E/${state.drcReport.warning_count}W)`
        : 'not_run';

    const recentProjects = (state.recentFiles || []).slice(0, 12).map((r: RecentEcadFile) => ({
        name: r.name,
        path: normSlash(r.path),
        kind: r.kind,
    }));

    const scanDir = listDirectory?.trim() ? normSlash(listDirectory.trim()) : defaultDir;
    const directoryProjects = scanDir ? await listProjectsInDir(scanDir) : [];

    return {
        has_project: Boolean(proj),
        project_name: proj?.name || null,
        project_root: proj?.project_root ? normSlash(proj.project_root) : null,
        pro_path: proj?.pro_path ? normSlash(proj.pro_path) : null,
        root_sch_path: proj?.root_sch_path ? normSlash(proj.root_sch_path) : null,
        pcb_path: proj?.pcb_path ? normSlash(proj.pcb_path) : null,
        sheets: (proj?.sheets || []).map(normSlash),
        active_sheet_index: state.activeSheetIndex,
        active_sheet: proj?.sheets?.[state.activeSheetIndex]
            ? normSlash(proj.sheets[state.activeSheetIndex])
            : proj?.root_sch_path
            ? normSlash(proj.root_sch_path)
            : null,
        active_tab: state.activeTab,
        selected_ref: state.selectedRef,
        selected_net: state.selectedNet,
        component_count: state.netlist?.components?.length ?? proj?.sch_symbols?.length ?? 0,
        net_count: state.netlist?.nets?.length ?? 0,
        erc_status: ercStatus,
        drc_status: drcStatus,
        default_projects_dir: defaultDir,
        recent_projects: recentProjects,
        directory_projects: directoryProjects,
        auto_layout: {
            running: Boolean(state.autoLayoutProgress),
            stage: state.autoLayoutProgress?.stage ?? null,
            total_stages: state.autoLayoutProgress?.totalStages ?? null,
            label: state.autoLayoutProgress?.label ?? null,
            elapsed_ms: state.autoLayoutProgress
                ? Math.max(0, state.autoLayoutProgress.backendElapsedMs ?? Date.now() - state.autoLayoutProgress.startedAtMs)
                : null,
            stage_elapsed_ms: state.autoLayoutProgress?.stageStartedAtMs
                ? Math.max(0, Date.now() - state.autoLayoutProgress.stageStartedAtMs)
                : null,
            last_duration_sec: state.lastAutoLayoutDurationSec ?? null,
            last_timings: state.lastAutoLayoutTimings
                ? {
                      total_ms: state.lastAutoLayoutTimings.totalMs,
                      board_width_mm: state.lastAutoLayoutTimings.boardWidthMm,
                      board_height_mm: state.lastAutoLayoutTimings.boardHeightMm,
                      copper_layers: state.lastAutoLayoutTimings.copperLayers,
                      stages: (state.lastAutoLayoutTimings.stages || []).map((st) => ({
                          stage: st.stage,
                          label: st.label,
                          duration_ms: st.durationMs,
                          detail: st.detail ?? null,
                      })),
                  }
                : null,
            config: {
                side_mode: state.pcbPlacementSideMode,
                density_mode: state.pcbPlacementDensityMode,
                copper_layers_mode: state.pcbCopperLayersMode,
            },
        },
    };
}
