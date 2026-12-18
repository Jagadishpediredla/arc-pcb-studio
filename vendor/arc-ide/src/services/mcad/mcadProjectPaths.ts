/**
 * mcadProjectPaths — Canonical ~/.arc/products/<product_name>/ storage & direct disk lifecycle.
 *
 * Mirrors ecadBlankTemplates.ts so Product 3D projects live in their own isolated canonical root:
 *   - Arc Code / Firmware Projects: ~/.arc/projects/<arc_name>/
 *   - Circuit / KiCad Projects:     ~/.arc/circuits/<circuit_name>/
 *   - Product 3D / MCAD Projects:   ~/.arc/products/<product_name>/
 *
 * Keeping them isolated guarantees deleting an Arc firmware project never deletes its Circuits or 3D Products.
 */
import { invoke } from '@tauri-apps/api/core';
import type { McadProjectListItem, McadProjectSummary } from '../../stores/mcadStore';

const DEFAULT_PRODUCTS_DIR_KEY = 'arc_mcad_default_products_dir';

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke)
  );
}

export function normSlash(p: string): string {
  return String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

function readStorageString(key: string): string {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) || '' : '';
  } catch {
    return '';
  }
}

function writeStorageString(key: string, val: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, val);
  } catch {}
}

export function sanitizeMcadProjectName(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.slice(0, 64);
}

export async function getDefaultMcadProjectsRoot(): Promise<string> {
  const saved = readStorageString(DEFAULT_PRODUCTS_DIR_KEY).trim();
  if (saved) return normSlash(saved);

  if (isTauriRuntime()) {
    try {
      const managedProjects = await invoke<string>('get_managed_projects_root');
      if (managedProjects) {
        const norm = normSlash(managedProjects);
        if (norm.toLowerCase().endsWith('/projects')) {
          return `${norm.slice(0, -'/projects'.length)}/products`;
        }
        return `${norm}/products`;
      }
    } catch {
      // Fall through to home dir fallback
    }
    try {
      const { homeDir } = await import('@tauri-apps/api/path');
      const h = normSlash(await homeDir());
      if (h) return `${h}/.arc/products`;
    } catch {}
  }

  return '~/.arc/products';
}

export function setDefaultMcadProjectsRoot(dir: string): void {
  const norm = normSlash(dir);
  if (norm) writeStorageString(DEFAULT_PRODUCTS_DIR_KEY, norm);
}

/**
 * Derives the isolated 3D Product directory (~/.arc/products/<arc_name>) linked to an Arc workspace project.
 */
export function deriveLinkedMcadProjectRoot(arcProjectRoot?: string | null): string | null {
  const raw = typeof arcProjectRoot === 'string' ? normSlash(arcProjectRoot) : '';
  if (!raw) return null;
  const arcName = sanitizeMcadProjectName(raw.split('/').filter(Boolean).pop() || '');
  if (!arcName) return null;

  const projectsMarker = '/projects/';
  const lower = raw.toLowerCase();
  const idx = lower.lastIndexOf(projectsMarker);
  if (idx >= 0) {
    const arcBase = raw.slice(0, idx);
    return `${arcBase}/products/${arcName}`;
  }

  const savedDir = readStorageString(DEFAULT_PRODUCTS_DIR_KEY).trim();
  if (savedDir) {
    return `${normSlash(savedDir)}/${arcName}`;
  }
  return `~/\.arc/products/${arcName}`.replace('\.', '.');
}

export function getActiveArcProjectNameSuggestion(): string {
  try {
    const activeArcPath =
      (typeof window !== 'undefined' && (window as any).__arcActiveProjectPath__) ||
      readStorageString('projectPath') ||
      '';
    const base = normSlash(String(activeArcPath)).split('/').filter(Boolean).pop() || '';
    return sanitizeMcadProjectName(base);
  } catch {
    return '';
  }
}

function manifestToSummary(projectDir: string, m: Record<string, any>): McadProjectSummary {
  const pcb = m.pcb_constraints || {};
  const datums = pcb.datums || {};
  const board = datums.board || {};
  const compObj = m.components && typeof m.components === 'object' ? m.components : {};
  const components = Object.entries(compObj).map(([cid, c]: [string, any]) => ({
    id: cid,
    name: c?.name || cid,
    role: c?.role || 'part',
    operation: c?.operation || 'part',
    enabled: c?.enabled !== false,
    dependencies: Array.isArray(c?.dependencies) ? c.dependencies : [],
    parameters: c?.parameters || {},
    dimensions_mm: c?.dimensions_mm || null,
    volume_mm3: c?.volume_mm3 ?? null,
    valid: c?.valid ?? null,
    dirty: true,
    last_built_at: c?.last_built_at || null,
  }));

  return {
    project_dir: normSlash(projectDir),
    project_id: m.project_id || sanitizeMcadProjectName(m.name || 'product'),
    name: m.name || normSlash(projectDir).split('/').pop() || 'Untitled Product',
    description: m.description || '',
    project_type: m.project_type || (pcb.pcb_path ? 'enclosure' : 'mechanical'),
    process: m.process || 'fdm_3d_print',
    material: m.material || 'PETG',
    parameters: m.parameters || {},
    pcb_summary: {
      pcb_path: pcb.pcb_path || null,
      pcb_step_path: pcb.pcb_step_path || null,
      board_mm: board.width_mm ? [board.width_mm, board.height_mm, board.thickness_mm || 1.6] : null,
      mounting_hole_count: Array.isArray(datums.mounting_holes) ? datums.mounting_holes.length : 0,
      port_count: Array.isArray(datums.perimeter_connectors || datums.port_cutouts)
        ? (datums.perimeter_connectors || datums.port_cutouts).length
        : 0,
      top_max_height_mm: datums.top_max_height_mm ?? null,
      bottom_max_height_mm: datums.bottom_max_height_mm ?? null,
    },
    system_parts: Array.isArray(m.system_parts) ? m.system_parts : [],
    components,
    dirty_components: components.map((c) => c.id),
    assembly: m.assembly || {},
    stage_state: m.stage_state || {
      current_stage: 'stage_1_requirements_pcb',
      approved_stages: [],
      awaiting_user_approval: false,
    },
    checkpoints: Array.isArray(m.checkpoints) ? m.checkpoints : [],
    active_checkpoint: m.active_checkpoint || null,
    updated_at: m.updated_at || new Date().toISOString(),
  };
}

export async function readMcadProjectManifestDirect(projectDirOrManifest: string): Promise<McadProjectSummary | null> {
  if (!isTauriRuntime()) return null;
  const norm = normSlash(projectDirOrManifest);
  const projectDir = norm.toLowerCase().endsWith('/mcad_project.json')
    ? norm.slice(0, -'/mcad_project.json'.length)
    : norm;
  const manifestPath = `${projectDir}/mcad_project.json`;
  try {
    const exists = await invoke<boolean>('file_exists', { path: manifestPath });
    if (!exists) return null;
    const raw = await invoke<string>('read_file', { path: manifestPath });
    const parsed = JSON.parse(raw);
    return manifestToSummary(projectDir, parsed);
  } catch {
    return null;
  }
}

export async function createDiskMcadProjectDirect(opts: {
  name: string;
  directory?: string;
  projectType?: 'auto' | 'enclosure' | 'mechanical' | 'assembly';
  process?: string;
  material?: string;
  pcbPath?: string | null;
}): Promise<McadProjectSummary> {
  const slug = sanitizeMcadProjectName(opts.name) || 'untitled_product';
  const baseRoot = normSlash(opts.directory || (await getDefaultMcadProjectsRoot()));
  const projectDir = `${baseRoot}/${slug}`;
  const nowIso = new Date().toISOString();
  const manifest = {
    schema_version: '3.0',
    project_id: slug,
    name: opts.name.trim() || slug,
    description: '',
    project_type: opts.projectType || (opts.pcbPath ? 'enclosure' : 'auto'),
    process: opts.process || 'fdm_3d_print',
    material: opts.material || 'PETG',
    parameters: {
      units: 'mm',
      wall_thickness_mm: null,
      corner_radius_mm: null,
      extra_height_mm: 0.0,
    },
    pcb_constraints: {
      pcb_path: opts.pcbPath || null,
      pcb_step_path: null,
      datums: {},
    },
    system_parts: [],
    components: {},
    assembly: {
      step_path: null,
      stl_path: null,
      glb_path: null,
      last_build_hash: null,
      last_built_at: null,
      dimensions_mm: null,
      valid: null,
      validation: null,
    },
    stage_state: {
      current_stage: 'stage_1_requirements_pcb',
      approved_stages: [],
      awaiting_user_approval: false,
      approval_note: null,
    },
    checkpoints: [],
    active_checkpoint: null,
    created_at: nowIso,
    updated_at: nowIso,
  };

  if (isTauriRuntime()) {
    for (const sub of ['', '/components', '/cache', '/checkpoints', '/exports']) {
      await invoke('create_directory', { path: `${projectDir}${sub}` }).catch(() => {});
    }
    await invoke('write_file', {
      path: `${projectDir}/mcad_project.json`,
      content: JSON.stringify(manifest, null, 2) + '\n',
    });
  }

  return manifestToSummary(projectDir, manifest);
}

export async function scanDefaultMcadProjectsDirect(): Promise<McadProjectListItem[]> {
  if (!isTauriRuntime()) return [];
  const root = await getDefaultMcadProjectsRoot();
  if (!root || root.startsWith('~')) return [];
  try {
    const exists = await invoke<boolean>('file_exists', { path: root });
    if (!exists) return [];
    const entries = await invoke<Array<{ name: string; path: string; is_dir?: boolean }>>('list_directory', {
      path: root,
    });
    const items: McadProjectListItem[] = [];
    for (const entry of entries || []) {
      if (entry.is_dir === false) continue;
      const dirPath = normSlash(entry.path || `${root}/${entry.name}`);
      const summary = await readMcadProjectManifestDirect(dirPath);
      if (!summary) continue;
      items.push({
        project_id: summary.project_id,
        name: summary.name,
        project_dir: summary.project_dir,
        project_type: summary.project_type,
        process: summary.process,
        material: summary.material,
        component_count: summary.components.length,
        current_stage: summary.stage_state.current_stage,
        has_pcb: Boolean(summary.pcb_summary.pcb_path),
        glb_path: summary.assembly.glb_path || null,
        step_path: summary.assembly.step_path || null,
        updated_at: summary.updated_at,
      });
    }
    items.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
    return items;
  } catch {
    return [];
  }
}
