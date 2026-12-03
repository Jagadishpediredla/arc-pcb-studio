/**
 * mcadStore — Official Zustand Store for 3D Product Projects (ARC MCAD v3.0).
 *
 * Mirrors ecadStore.ts lifecycle with canonical isolated storage:
 *   - Arc Code / Firmware: ~/.arc/projects/<arc_name>/
 *   - Circuit / KiCad:     ~/.arc/circuits/<circuit_name>/
 *   - Product 3D / MCAD:   ~/.arc/products/<product_name>/
 */
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { handleMcpMcadTool } from '../services/tools/executor/mcp/mcpMcadTools';
import { arcToast } from '../utils/toast';
import {
  createDiskMcadProjectDirect,
  isTauriRuntime,
  normSlash,
  readMcadProjectManifestDirect,
  scanDefaultMcadProjectsDirect,
} from '../services/mcad/mcadProjectPaths';

export interface McadComponentSummary {
  id: string;
  name: string;
  role: string;
  operation: 'part' | 'fuse' | 'cut' | 'intersect' | string;
  enabled: boolean;
  dependencies: string[];
  parameters: Record<string, any>;
  dimensions_mm?: { x: number; y: number; z: number } | null;
  volume_mm3?: number | null;
  valid?: boolean | null;
  dirty?: boolean;
  last_built_at?: string | null;
}

export interface McadPcbBrief {
  pcb_path?: string | null;
  pcb_step_path?: string | null;
  board_mm?: [number, number, number] | null;
  mounting_hole_count: number;
  port_count: number;
  top_max_height_mm?: number | null;
  bottom_max_height_mm?: number | null;
}

export interface McadCheckpointEntry {
  id: string;
  label: string;
  created_at: string;
  component_count: number;
  stage?: string | null;
}

export interface McadStageState {
  current_stage: string;
  approved_stages: string[];
  awaiting_user_approval: boolean;
  approval_note?: string | null;
}

export interface McadProjectSummary {
  project_dir: string;
  project_id: string;
  name: string;
  description?: string;
  project_type?: 'auto' | 'enclosure' | 'mechanical' | 'assembly' | string;
  process: 'fdm_3d_print' | 'sla_resin' | 'cnc_aluminum' | 'injection_mold' | string;
  material: string;
  parameters: Record<string, any>;
  pcb_summary: McadPcbBrief;
  system_parts: Array<Record<string, any>>;
  components: McadComponentSummary[];
  dirty_components: string[];
  assembly: {
    step_path?: string | null;
    stl_path?: string | null;
    glb_path?: string | null;
    last_build_hash?: string | null;
    last_built_at?: string | null;
    dimensions_mm?: { x: number; y: number; z: number } | null;
    valid?: boolean | null;
    validation?: {
      passed: boolean;
      score?: number | null;
      error_count: number;
      warning_count: number;
    } | null;
  };
  stage_state: McadStageState;
  checkpoints: McadCheckpointEntry[];
  active_checkpoint?: string | null;
  updated_at?: string;
}

export interface McadProjectListItem {
  project_id: string;
  name: string;
  project_dir: string;
  project_type?: string;
  process?: string;
  material?: string;
  component_count: number;
  current_stage?: string;
  has_pcb: boolean;
  glb_path?: string | null;
  step_path?: string | null;
  updated_at?: string;
}

export interface McadRecentItem {
  name: string;
  path: string;
  kind: 'project' | 'model';
  openedAt: number;
}

const RECENT_KEY_V2 = 'arc_mcad_recent_projects_v2';
const LEGACY_RECENT_KEY = 'arc_mcad_recent_files';
const LAST_SESSION_KEY = 'arc_mcad_last_session_v1';

function loadSavedRecentItems(): McadRecentItem[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const rawV2 = localStorage.getItem(RECENT_KEY_V2);
    if (rawV2) {
      const parsed = JSON.parse(rawV2);
      if (Array.isArray(parsed)) {
        return parsed.filter((x) => x && typeof x.path === 'string' && x.path.trim());
      }
    }
    const rawLegacy = localStorage.getItem(LEGACY_RECENT_KEY);
    if (rawLegacy) {
      const legacy = JSON.parse(rawLegacy);
      if (Array.isArray(legacy)) {
        const migrated: McadRecentItem[] = legacy
          .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          .map((p, idx) => ({
            name: normSlash(p).split('/').pop() || p,
            path: normSlash(p),
            kind: p.toLowerCase().endsWith('mcad_project.json') ? 'project' : 'model',
            openedAt: Date.now() - idx * 60_000,
          }));
        localStorage.setItem(RECENT_KEY_V2, JSON.stringify(migrated));
        return migrated;
      }
    }
  } catch {}
  return [];
}

function saveRecentItems(items: McadRecentItem[]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(RECENT_KEY_V2, JSON.stringify(items.slice(0, 20)));
    }
  } catch {}
}

function saveLastSession(session: { kind: 'project' | 'model'; path: string } | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!session) localStorage.removeItem(LAST_SESSION_KEY);
    else localStorage.setItem(LAST_SESSION_KEY, JSON.stringify(session));
  } catch {}
}

export function getSavedMcadSession(): { kind: 'project' | 'model'; path: string } | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.path === 'string' && (parsed.kind === 'project' || parsed.kind === 'model')) {
      return parsed;
    }
  } catch {}
  return null;
}

interface McadStoreState {
  projects: McadProjectListItem[];
  activeProject: McadProjectSummary | null;
  activeModelPath: string | null;
  recentItems: McadRecentItem[];
  loading: boolean;
  building: boolean;
  error: string | null;
  lastError: string | null;

  refreshProjects: (projectsRoot?: string) => Promise<McadProjectListItem[]>;
  createProject: (opts: {
    name: string;
    directory?: string;
    projectDir?: string;
    projectType?: 'auto' | 'enclosure' | 'mechanical' | 'assembly';
    process?: string;
    material?: string;
    pcbPath?: string | null;
    pcb_path?: string | null;
    systemParts?: Array<Record<string, any>>;
  }) => Promise<McadProjectSummary | null>;
  openProject: (projectDir: string) => Promise<McadProjectSummary | null>;
  openStandaloneModel: (filePath: string) => void;
  closeProject: () => void;
  refreshActiveProject: () => Promise<McadProjectSummary | null>;
  linkPcbToActiveProject: (pcbPath?: string) => Promise<McadProjectSummary | null>;
  linkActivePcb: (pcbPath?: string) => Promise<McadProjectSummary | null>;
  buildActiveProject: (opts?: { componentIds?: string[]; force?: boolean }) => Promise<Record<string, any> | null>;
  rebuildActiveProject: (opts?: { componentIds?: string[]; force?: boolean }) => Promise<Record<string, any> | null>;
  createCheckpoint: (label?: string) => Promise<void>;
  restoreCheckpoint: (checkpointId: string) => Promise<void>;
  approveCurrentStage: (note?: string) => Promise<void>;
  addRecentItem: (item: McadRecentItem) => void;
  removeRecentItem: (path: string) => void;
  clearRecentItems: () => void;
  syncRecentItems: () => Promise<void>;
  revealRecentItem: (path: string) => Promise<void>;
  deleteRecentItem: (path: string) => Promise<void>;
  syncFromEventPayload: (payload: Record<string, any>) => void;
  setActiveProjectFromEvent: (payload: Record<string, any>) => void;
  setActiveModelPath: (path: string | null) => void;
  clearError: () => void;
}

function parseToolJson(raw: string): Record<string, any> | null {
  try {
    if (!raw || raw.startsWith('Error:')) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function extractSummary(payload: Record<string, any> | null): McadProjectSummary | null {
  if (!payload) return null;
  if (payload.project_dir && payload.stage_state && Array.isArray(payload.components)) {
    return payload as McadProjectSummary;
  }
  if (payload.summary && payload.summary.project_dir) {
    return payload.summary as McadProjectSummary;
  }
  return null;
}

let recentSyncPromise: Promise<void> | undefined;

export const useMcadStore = create<McadStoreState>((rawSet, get) => {
  const set: typeof rawSet = (partial, replace) => {
    if (typeof partial === 'object' && partial !== null && 'error' in partial) {
      const next = { ...partial, lastError: (partial as Partial<McadStoreState>).error ?? null };
      return rawSet(next as any, replace as any);
    }
    return rawSet(partial as any, replace as any);
  };
  return {
  projects: [],
  activeProject: null,
  activeModelPath: null,
  recentItems: loadSavedRecentItems(),
  loading: false,
  building: false,
  error: null,
  lastError: null,

  setActiveModelPath: (path) => set({ activeModelPath: path }),
  clearError: () => set({ error: null }),

  addRecentItem: (item) => {
    if (!item?.path) return;
    const norm = normSlash(item.path);
    const filtered = get().recentItems.filter((r) => normSlash(r.path).toLowerCase() !== norm.toLowerCase());
    const updated = [{ ...item, path: norm, openedAt: item.openedAt || Date.now() }, ...filtered].slice(0, 20);
    saveRecentItems(updated);
    set({ recentItems: updated });
  },

  removeRecentItem: (path) => {
    const norm = normSlash(path).toLowerCase();
    const updated = get().recentItems.filter((r) => normSlash(r.path).toLowerCase() !== norm);
    saveRecentItems(updated);
    set({ recentItems: updated });
  },

  clearRecentItems: () => {
    saveRecentItems([]);
    set({ recentItems: [] });
  },

  syncRecentItems: async () => {
    if (!isTauriRuntime()) return;
    recentSyncPromise ??= (async () => {
      const entries = get().recentItems;
      const results = await Promise.allSettled(
        entries.map(({ path }) => invoke<boolean>('file_exists', { path }))
      );
      for (let i = 0; i < results.length; i++) {
        const res = results[i];
        const entry = entries[i];
        if (res.status === 'fulfilled' && !res.value) {
          get().removeRecentItem(entry.path);
        }
      }
    })().finally(() => {
      recentSyncPromise = undefined;
    });
    return recentSyncPromise;
  },

  revealRecentItem: async (path) => {
    if (!isTauriRuntime()) return;
    try {
      await invoke('reveal_in_explorer', { path });
    } catch (err) {
      await get().syncRecentItems();
      set({ error: String(err) });
      arcToast.error('Could not reveal path in file explorer');
    }
  },

  deleteRecentItem: async (path) => {
    const norm = normSlash(path);
    const label = norm.split('/').pop() || norm;
    const isManifest = norm.toLowerCase().endsWith('/mcad_project.json');
    const targetDir = isManifest ? norm.slice(0, -'/mcad_project.json'.length) : norm;

    try {
      let deletedViaMcp = false;
      // If it looks like a managed MCAD project folder, prefer safe MCP delete first
      if (isManifest || !/\.(step|stp|stl|glb|gltf|obj|3mf)$/i.test(norm)) {
        const raw = await handleMcpMcadTool('mcad_project', { action: 'delete', project_dir: targetDir });
        if (!raw.startsWith('Error:')) {
          deletedViaMcp = true;
        }
      }
      if (!deletedViaMcp && isTauriRuntime()) {
        await invoke('delete_file', { path: targetDir });
      }
    } catch (err) {
      arcToast.error(`Failed to delete ${label}`);
      throw err;
    }

    // Remove matching recent entries & projects
    const targetLower = targetDir.toLowerCase();
    const updatedRecents = get().recentItems.filter((r) => {
      const rNorm = normSlash(r.path).toLowerCase();
      return rNorm !== targetLower && !rNorm.startsWith(`${targetLower}/`);
    });
    saveRecentItems(updatedRecents);

    const active = get().activeProject;
    const activeMatches = active && normSlash(active.project_dir).toLowerCase() === targetLower;
    const activeModelMatches =
      get().activeModelPath && normSlash(get().activeModelPath!).toLowerCase().startsWith(targetLower);

    if (activeMatches || activeModelMatches) {
      saveLastSession(null);
      set({
        activeProject: null,
        activeModelPath: null,
        recentItems: updatedRecents,
        projects: get().projects.filter((p) => normSlash(p.project_dir).toLowerCase() !== targetLower),
      });
    } else {
      set({
        recentItems: updatedRecents,
        projects: get().projects.filter((p) => normSlash(p.project_dir).toLowerCase() !== targetLower),
      });
    }
    arcToast.success(`Deleted ${label} from disk`);
  },

  refreshProjects: async (projectsRoot) => {
    set({ loading: true, error: null });
    try {
      const [diskItems, mcpRaw] = await Promise.all([
        scanDefaultMcadProjectsDirect(),
        handleMcpMcadTool('mcad_project', {
          action: 'list',
          ...(projectsRoot ? { projects_root: projectsRoot } : {}),
        }).catch(() => 'Error: offline'),
      ]);
      const parsed = parseToolJson(mcpRaw);
      const mcpItems: McadProjectListItem[] = Array.isArray(parsed?.projects) ? parsed!.projects : [];
      const mergedMap = new Map<string, McadProjectListItem>();
      for (const item of [...mcpItems, ...diskItems]) {
        const key = normSlash(item.project_dir).toLowerCase();
        if (!mergedMap.has(key)) mergedMap.set(key, { ...item, project_dir: normSlash(item.project_dir) });
      }
      const projects = Array.from(mergedMap.values()).sort((a, b) =>
        String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
      );
      set({ projects, loading: false });
      return projects;
    } catch (err: any) {
      set({ loading: false, error: err?.message || String(err) });
      return get().projects;
    }
  },

  createProject: async (opts) => {
    set({ loading: true, error: null });
    try {
      const slug = opts.name.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'untitled_product';
      const targetDir = opts.projectDir
        ? normSlash(opts.projectDir)
        : opts.directory
        ? `${normSlash(opts.directory)}/${slug}`
        : undefined;

      const raw = await handleMcpMcadTool('mcad_project', {
        action: 'create',
        name: opts.name,
        ...(targetDir ? { project_dir: targetDir } : {}),
        ...(opts.projectType ? { project_type: opts.projectType } : {}),
        process: opts.process || 'fdm_3d_print',
        material: opts.material || 'PETG',
        ...((opts.pcbPath || opts.pcb_path) ? { pcb_path: opts.pcbPath || opts.pcb_path } : {}),
        ...(opts.systemParts ? { system_parts: opts.systemParts } : {}),
      }).catch(() => 'Error: warm MCP unavailable');

      let summary = extractSummary(parseToolJson(raw));
      if (!summary) {
        summary = await createDiskMcadProjectDirect({
          name: opts.name,
          directory: opts.directory,
          projectType: opts.projectType,
          process: opts.process,
          material: opts.material,
          pcbPath: opts.pcbPath || opts.pcb_path || undefined,
        });
      }

      const modelPath = summary.assembly?.glb_path || summary.assembly?.step_path || null;
      saveLastSession({ kind: 'project', path: summary.project_dir });
      get().addRecentItem({
        name: summary.name,
        path: summary.project_dir,
        kind: 'project',
        openedAt: Date.now(),
      });
      set({ activeProject: summary, activeModelPath: modelPath, loading: false });
      arcToast.success(`Created 3D project "${summary.name}"`);
      void get().refreshProjects();
      return summary;
    } catch (err: any) {
      const msg = err?.message || String(err);
      set({ loading: false, error: msg });
      arcToast.error(msg);
      return null;
    }
  },

  openProject: async (projectDir) => {
    set({ loading: true, error: null });
    try {
      const norm = normSlash(projectDir);
      const cleanDir = norm.toLowerCase().endsWith('/mcad_project.json')
        ? norm.slice(0, -'/mcad_project.json'.length)
        : norm;

      const raw = await handleMcpMcadTool('mcad_project', {
        action: 'open',
        project_dir: cleanDir,
      }).catch(() => 'Error: warm MCP unavailable');

      let summary = extractSummary(parseToolJson(raw));
      if (!summary) {
        summary = await readMcadProjectManifestDirect(cleanDir);
      }
      if (!summary) {
        set({ loading: false, error: `Could not open 3D project at ${cleanDir}` });
        return null;
      }

      const modelPath = summary.assembly?.glb_path || summary.assembly?.stl_path || summary.assembly?.step_path || null;
      saveLastSession({ kind: 'project', path: summary.project_dir });
      get().addRecentItem({
        name: summary.name,
        path: summary.project_dir,
        kind: 'project',
        openedAt: Date.now(),
      });
      set({ activeProject: summary, activeModelPath: modelPath, loading: false });
      return summary;
    } catch (err: any) {
      set({ loading: false, error: err?.message || String(err) });
      return null;
    }
  },

  openStandaloneModel: (filePath) => {
    const norm = normSlash(filePath);
    if (!norm) return;
    const name = norm.split('/').pop() || norm;
    saveLastSession({ kind: 'model', path: norm });
    get().addRecentItem({
      name,
      path: norm,
      kind: 'model',
      openedAt: Date.now(),
    });
    set({ activeProject: null, activeModelPath: norm, error: null });
  },

  closeProject: () => {
    saveLastSession(null);
    set({ activeProject: null, activeModelPath: null, error: null });
  },

  refreshActiveProject: async () => {
    const active = get().activeProject;
    if (!active?.project_dir) return null;
    return await get().openProject(active.project_dir);
  },

  linkPcbToActiveProject: async (pcbPath) => {
    const active = get().activeProject;
    if (!active?.project_dir) return null;
    set({ loading: true, error: null });
    try {
      const raw = await handleMcpMcadTool('mcad_project', {
        action: 'link_pcb',
        project_dir: active.project_dir,
        ...(pcbPath ? { pcb_path: pcbPath } : {}),
      });
      const parsed = parseToolJson(raw);
      const summary = extractSummary(parsed);
      if (!summary) {
        set({ loading: false, error: raw.startsWith('Error:') ? raw : 'Failed to link PCB.' });
        return null;
      }
      set({ activeProject: summary, loading: false });
      return summary;
    } catch (err: any) {
      set({ loading: false, error: err?.message || String(err) });
      return null;
    }
  },

  buildActiveProject: async (opts) => {
    const active = get().activeProject;
    if (!active?.project_dir) return null;
    set({ building: true, error: null });
    try {
      const raw = await handleMcpMcadTool('mcad_build_and_verify', {
        project_dir: active.project_dir,
        ...(opts?.componentIds ? { component_ids: opts.componentIds } : {}),
        ...(opts?.force ? { force: true } : {}),
      });
      const parsed = parseToolJson(raw);
      if (!parsed) {
        set({ building: false, error: raw.startsWith('Error:') ? raw : 'Build failed.' });
        return null;
      }
      const summary = extractSummary(parsed);
      const modelPath =
        parsed.glb_path || parsed.step_path || summary?.assembly?.glb_path || get().activeModelPath;
      set({
        ...(summary ? { activeProject: summary } : {}),
        activeModelPath: modelPath,
        building: false,
      });
      return parsed;
    } catch (err: any) {
      set({ building: false, error: err?.message || String(err) });
      return null;
    }
  },

  createCheckpoint: async (label) => {
    const active = get().activeProject;
    if (!active?.project_dir) return;
    const raw = await handleMcpMcadTool('mcad_project', {
      action: 'checkpoint',
      project_dir: active.project_dir,
      label: label || 'manual_snapshot',
    });
    if (raw.startsWith('Error:')) {
      set({ error: raw });
      return;
    }
    await get().refreshActiveProject();
  },

  restoreCheckpoint: async (checkpointId) => {
    const active = get().activeProject;
    if (!active?.project_dir) return;
    set({ loading: true, error: null });
    const raw = await handleMcpMcadTool('mcad_project', {
      action: 'restore',
      project_dir: active.project_dir,
      checkpoint_id: checkpointId,
    });
    const summary = extractSummary(parseToolJson(raw));
    set({
      ...(summary ? { activeProject: summary } : {}),
      loading: false,
      ...(raw.startsWith('Error:') ? { error: raw } : {}),
    });
  },

  approveCurrentStage: async (note) => {
    const active = get().activeProject;
    if (!active?.project_dir) return;
    const raw = await handleMcpMcadTool('mcad_project', {
      action: 'advance_stage',
      project_dir: active.project_dir,
      approve_current: true,
      ...(note ? { approval_note: note } : {}),
    });
    const summary = extractSummary(parseToolJson(raw));
    if (summary) set({ activeProject: summary });
    else if (raw.startsWith('Error:')) set({ error: raw });
  },

  syncFromEventPayload: (payload) => {
    const summary = extractSummary(payload);
    if (!summary) return;
    const modelPath = summary.assembly?.glb_path || summary.assembly?.step_path || get().activeModelPath;
    saveLastSession({ kind: 'project', path: summary.project_dir });
    get().addRecentItem({
      name: summary.name,
      path: summary.project_dir,
      kind: 'project',
      openedAt: Date.now(),
    });
    set({ activeProject: summary, activeModelPath: modelPath, error: null });
  },

  linkActivePcb: (pcbPath) => get().linkPcbToActiveProject(pcbPath),
  rebuildActiveProject: (opts) => get().buildActiveProject(opts),
  setActiveProjectFromEvent: (payload) => get().syncFromEventPayload(payload),
};
});

if (typeof window !== 'undefined') {
  window.addEventListener('arc-mcad-project-updated', (ev: Event) => {
    const detail = (ev as CustomEvent).detail;
    if (detail && typeof detail === 'object') {
      useMcadStore.getState().syncFromEventPayload(detail);
    }
  });
  window.addEventListener('arc-mcad-project-deleted', (ev: Event) => {
    const detail = (ev as CustomEvent).detail;
    const pdir = detail?.project_dir ? normSlash(String(detail.project_dir)).toLowerCase() : '';
    if (!pdir) return;
    const st = useMcadStore.getState();
    st.removeRecentItem(pdir);
    if (st.activeProject && normSlash(st.activeProject.project_dir).toLowerCase() === pdir) {
      st.closeProject();
    }
  });
}
