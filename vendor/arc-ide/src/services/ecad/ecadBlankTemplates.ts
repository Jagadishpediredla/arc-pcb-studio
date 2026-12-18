/**
 * ecadBlankTemplates.ts — KiCad 9.0 Blank Project Generators & Path Helpers
 */

import { isTauriRuntime, tauriInvoke } from '../ipc/tauriClient';
import { readStorageString, writeStorageString } from '../storage/workspaceStorage';
import type { EcadActiveTab } from '../../stores/ecad/ecadTypes';

const DEFAULT_CIRCUIT_DIR_KEY = 'arc_ecad_default_projects_dir';

export function normSlash(p: string): string {
    return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
}

export function sanitizeKicadProjectName(raw: string): string {
    const cleaned = String(raw || '')
        .trim()
        .replace(/\.(kicad_pro|kicad_sch|kicad_pcb)$/i, '')
        .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
        .replace(/\s+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^[._]+|[._]+$/g, '');
    return cleaned.slice(0, 80);
}

export function generateUuidV4(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === 'x' ? r : (r & 0x3) | 0x8;
        return v.toString(16);
    });
}

export function buildBlankKiCad9Schematic(paper: 'A4' | 'A3', sheetUuid: string, projectName: string): string {
    const today = new Date().toISOString().slice(0, 10);
    return `(kicad_sch
\t(version 20250114)
\t(generator "arc-ide")
\t(generator_version "9.0")
\t(uuid "${sheetUuid}")
\t(paper "${paper}")
\t(title_block
\t\t(title "${projectName.replace(/"/g, '\\"')}")
\t\t(date "${today}")
\t)
\t(lib_symbols)
\t(sheet_instances
\t\t(path "/"
\t\t\t(page "1")
\t\t)
\t)
\t(embedded_fonts no)
)
`;
}

export function buildBlankKiCad9Pcb(
    projectName: string,
    widthMm = 80,
    heightMm = 60,
    boardUuid = generateUuidV4()
): string {
    const w = Math.max(10, Number.isFinite(widthMm) ? Number(widthMm) : 80);
    const h = Math.max(10, Number.isFinite(heightMm) ? Number(heightMm) : 60);
    const r = Math.min(2.0, Math.min(w, h) * 0.2);
    const k = Number((r * (1 - Math.SQRT1_2)).toFixed(4));
    const wr = Number((w - r).toFixed(4));
    const hr = Number((h - r).toFixed(4));
    const wk = Number((w - k).toFixed(4));
    const hk = Number((h - k).toFixed(4));
    const today = new Date().toISOString().slice(0, 10);
    const strokeBlock = `(stroke (width 0.12) (type default)) (layer "Edge.Cuts")`;
    const edgeCuts = [
        `\t(gr_line (start ${r} 0) (end ${wr} 0) ${strokeBlock} (uuid "${generateUuidV4()}"))`,
        `\t(gr_arc (start ${wr} 0) (mid ${wk} ${k}) (end ${w} ${r}) ${strokeBlock} (uuid "${generateUuidV4()}"))`,
        `\t(gr_line (start ${w} ${r}) (end ${w} ${hr}) ${strokeBlock} (uuid "${generateUuidV4()}"))`,
        `\t(gr_arc (start ${w} ${hr}) (mid ${wk} ${hk}) (end ${wr} ${h}) ${strokeBlock} (uuid "${generateUuidV4()}"))`,
        `\t(gr_line (start ${wr} ${h}) (end ${r} ${h}) ${strokeBlock} (uuid "${generateUuidV4()}"))`,
        `\t(gr_arc (start ${r} ${h}) (mid ${k} ${hk}) (end 0 ${hr}) ${strokeBlock} (uuid "${generateUuidV4()}"))`,
        `\t(gr_line (start 0 ${hr}) (end 0 ${r}) ${strokeBlock} (uuid "${generateUuidV4()}"))`,
        `\t(gr_arc (start 0 ${r}) (mid ${k} ${k}) (end ${r} 0) ${strokeBlock} (uuid "${ boardUuid || generateUuidV4()}"))`,
    ].join('\n');
    return `(kicad_pcb
	(version 20241229)
	(generator "arc-ide")
	(generator_version "9.0")
	(general
		(thickness 1.6)
		(legacy_teardrops no)
	)
	(paper "A4")
	(title_block
		(title "${projectName.replace(/"/g, "\\\"")}")
		(date "${today}")
	)
	(layers
		(0 "F.Cu" signal)
		(31 "B.Cu" signal)
		(32 "B.Adhes" user "B.Adhesive")
		(33 "F.Adhes" user "F.Adhesive")
		(34 "B.Paste" user)
		(35 "F.Paste" user)
		(36 "B.SilkS" user "B.Silkscreen")
		(37 "F.SilkS" user "F.Silkscreen")
		(38 "B.Mask" user)
		(39 "F.Mask" user)
		(40 "Dwgs.User" user "User.Drawings")
		(41 "Cmts.User" user "User.Comments")
		(42 "Eco1.User" user "User.Eco1")
		(43 "Eco2.User" user "User.Eco2")
		(44 "Edge.Cuts" user)
		(45 "Margin" user)
		(46 "B.CrtYd" user "B.Courtyard")
		(47 "F.CrtYd" user "F.Courtyard")
		(48 "B.Fab" user)
		(49 "F.Fab" user)
	)
	(setup
		(pad_to_mask_clearance 0)
		(allow_soldermask_bridges_in_footprints no)
	)
	(net 0 "")
${edgeCuts}
)
`;
}

export function buildBlankKiCad9Project(projectName: string, sheetUuid: string): string {
    return (
        JSON.stringify(
            {
                board: {
                    '3dviewports': [],
                    design_settings: {
                        defaults: {
                            board_outline_line_width: 0.1,
                            copper_line_width: 0.2,
                            copper_text_size_h: 1.5,
                            copper_text_size_v: 1.5,
                            copper_text_thickness: 0.3,
                            silk_line_width: 0.12,
                            silk_text_size_h: 1.0,
                            silk_text_size_v: 1.0,
                            silk_text_thickness: 0.15,
                        },
                        rules: {
                            min_clearance: 0.2,
                            min_track_width: 0.2,
                            min_via_annular_width: 0.1,
                            min_via_diameter: 0.4,
                        },
                    },
                    layer_presets: [],
                },
                meta: {
                    filename: `${projectName}.kicad_pro`,
                    version: 3,
                },
                net_settings: {
                    classes: [
                        {
                            clearance: 0.2,
                            name: 'Default',
                            track_width: 0.25,
                            via_diameter: 0.6,
                            via_drill: 0.3,
                        },
                    ],
                    meta: { version: 4 },
                },
                schematic: {
                    drawing: {
                        default_line_thickness: 6.0,
                        default_text_size: 50.0,
                    },
                    meta: { version: 1 },
                },
                sheets: [[sheetUuid, '']],
            },
            null,
            2
        ) + '\n'
    );
}

export async function getDefaultCircuitProjectsRoot(): Promise<string> {
    const saved = readStorageString(DEFAULT_CIRCUIT_DIR_KEY).trim();
    if (saved) return normSlash(saved);

    if (isTauriRuntime()) {
        try {
            const managedProjects = await tauriInvoke<string>('get_managed_projects_root');
            if (managedProjects) {
                const norm = normSlash(managedProjects);
                if (norm.toLowerCase().endsWith('/projects')) {
                    return `${norm.slice(0, -'/projects'.length)}/circuits`;
                }
                return `${norm}/circuits`;
            }
        } catch {
            // Fall through to active workspace fallback
        }
    }

    const activeWs =
        (typeof window !== 'undefined' && (window as any).__arcActiveProjectPath__) ||
        readStorageString('projectPath') ||
        '';
    if (activeWs) {
        return `${normSlash(String(activeWs))}/others/circuit`;
    }
    return '';
}

/**
 * Derives the isolated circuit directory (~/.arc/circuits/<arc_name>) linked to an Arc workspace project.
 * Keeps circuits separate from ~/.arc/projects/<arc_name> so deleting an Arc project never deletes its circuits.
 */
export function deriveLinkedCircuitProjectRoot(arcProjectRoot?: string | null): string | null {
    const raw = typeof arcProjectRoot === 'string' ? normSlash(arcProjectRoot) : '';
    if (!raw) return null;
    const arcName = sanitizeKicadProjectName(raw.split('/').filter(Boolean).pop() || '');
    if (!arcName) return null;

    const projectsMarker = '/projects/';
    const lower = raw.toLowerCase();
    if (lower.includes('/circuits/') || lower.includes('/pcb-studio-projects/') || lower.endsWith('/others/circuit')) {
        return raw;
    }
    const idx = lower.lastIndexOf(projectsMarker);
    if (idx >= 0) {
        const arcBase = raw.slice(0, idx);
        return `${arcBase}/circuits/${arcName}`;
    }

    const savedDir = readStorageString(DEFAULT_CIRCUIT_DIR_KEY).trim();
    if (savedDir) {
        return `${normSlash(savedDir)}/${arcName}`;
    }
    return `${raw}/others/circuit`;
}

export function setDefaultCircuitProjectsRoot(dir: string): void {
    const norm = normSlash(dir);
    if (norm) {
        writeStorageString(DEFAULT_CIRCUIT_DIR_KEY, norm);
    }
}

export function inferPreferredTabForPath(path: string, explicit?: EcadActiveTab): EcadActiveTab | undefined {
    if (explicit) return explicit;
    const lower = path.trim().toLowerCase();
    if (lower.endsWith('.kicad_pcb')) return 'pcb_2d';
    if (lower.endsWith('.glb') || lower.endsWith('.gltf')) return 'pcb_3d';
    if (lower.endsWith('.kicad_sch')) return 'schematic';
    return undefined;
}
