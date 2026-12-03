import {
    readStorageJson,
    readStorageString,
    removeStorageKeys,
    writeStorageJson,
    writeStorageString,
} from '../../services/storage/workspaceStorage';
import {
    EcadActiveTab,
    RecentEcadFile,
    SavedEcadSession,
    StartupEcadResolution,
} from './ecadTypes';

const ECAD_LAST_PROJECT_KEY = 'arc:ecad_last_project_v1';
const ECAD_WORKSPACE_SESSIONS_KEY = 'arc:ecad_workspace_sessions_v1';
const ECAD_ACTIVE_TAB_KEY = 'arc:ecad_active_tab_v1';
const ECAD_RECENT_FILES_KEY = 'arc:ecad_recent_files_v1';

export function normalizeFsPath(p: unknown): string {
    if (typeof p !== 'string') return '';
    return p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function getSavedRecentEcadFiles(): RecentEcadFile[] {
    if (typeof window === 'undefined') return [];
    const parsed = readStorageJson<unknown>(ECAD_RECENT_FILES_KEY, []);
    return Array.isArray(parsed)
        ? parsed.filter((item): item is RecentEcadFile => Boolean(normalizeFsPath(item?.path))).slice(0, 20)
        : [];
}

export function saveRecentEcadFile(file: RecentEcadFile): RecentEcadFile[] {
    if (typeof window === 'undefined' || !file?.path) return [];
    const current = getSavedRecentEcadFiles();
    const norm = normalizeFsPath(file.path);
    const filtered = current.filter((item) => item?.path && normalizeFsPath(item.path) !== norm && item.path !== file.path);
    const updated = [file, ...filtered].slice(0, 20);
    writeStorageJson(ECAD_RECENT_FILES_KEY, updated);
    return updated;
}

export function clearSavedRecentEcadFiles(): void {
    writeStorageJson(ECAD_RECENT_FILES_KEY, []);
}

export function removeSavedRecentEcadFile(filePath: string, inMemoryList?: RecentEcadFile[]): RecentEcadFile[] {
    if (typeof window === 'undefined') return [];
    const norm = normalizeFsPath(filePath);
    const source = Array.isArray(inMemoryList) ? inMemoryList : getSavedRecentEcadFiles();
    const updated = source.filter((item) => {
        if (!item?.path) return false;
        return normalizeFsPath(item.path) !== norm && item.path !== filePath;
    });
    writeStorageJson(ECAD_RECENT_FILES_KEY, updated);
    return updated;
}

export function isValidKicadSessionPath(p: string | null | undefined): boolean {
    if (!p || typeof p !== 'string') return false;
    const lower = p.trim().toLowerCase();
    return (
        lower.endsWith('.kicad_pro') ||
        lower.endsWith('.kicad_sch') ||
        lower.endsWith('.kicad_pcb')
    );
}

export function isPathInsideWorkspace(targetPath: string, workspaceRoot: string): boolean {
    if (!targetPath || !workspaceRoot) return false;
    const t = normalizeFsPath(targetPath);
    const w = normalizeFsPath(workspaceRoot);
    return t === w || t.startsWith(`${w}/`);
}

export function findBestKicadFileInMap(files: Record<string, unknown> | null | undefined): string | null {
    if (!files) return null;
    const keys = Object.keys(files).filter((k) => {
        const lower = k.toLowerCase();
        if (lower.includes('-backups') || lower.includes('autosave')) return false;
        return lower.endsWith('.kicad_pro') || lower.endsWith('.kicad_sch') || lower.endsWith('.kicad_pcb');
    });
    if (keys.length === 0) return null;
    const score = (p: string): number => {
        const lower = p.toLowerCase();
        const inOthersCircuit = lower.includes('/others/circuit/') || lower.includes('\\others\\circuit\\');
        const priorityBonus = inOthersCircuit ? -1000 : 0;
        const extRank = lower.endsWith('.kicad_pro') ? 0 : lower.endsWith('.kicad_sch') ? 100 : 200;
        const depth = p.replace(/\\/g, '/').split('/').filter(Boolean).length;
        return priorityBonus + extRank + depth;
    };
    keys.sort((a, b) => score(a) - score(b));
    return keys[0] || null;
}

export function getSavedEcadSession(workspaceRoot?: string): SavedEcadSession | null {
    if (typeof window === 'undefined') return null;
    if (workspaceRoot) {
        const wsMap = readStorageJson<Record<string, SavedEcadSession>>(ECAD_WORKSPACE_SESSIONS_KEY, {});
        const wsEntry = wsMap?.[normalizeFsPath(workspaceRoot)];
        if (wsEntry && isValidKicadSessionPath(wsEntry.path)) {
            return wsEntry;
        }
    }
    const parsed = readStorageJson<SavedEcadSession | null>(ECAD_LAST_PROJECT_KEY, null);
    if (parsed && isValidKicadSessionPath(parsed.path)) {
        return parsed;
    }
    return null;
}

function getWorkspaceExplicitSession(workspaceRoot: string): SavedEcadSession | null {
    if (!workspaceRoot || typeof window === 'undefined') return null;
    const wsMap = readStorageJson<Record<string, SavedEcadSession>>(ECAD_WORKSPACE_SESSIONS_KEY, {});
    const wsEntry = wsMap?.[normalizeFsPath(workspaceRoot)];
    if (wsEntry && isValidKicadSessionPath(wsEntry.path)) {
        return wsEntry;
    }
    return null;
}

export function isValidEcadTab(value: unknown): value is EcadActiveTab {
    return value === 'schematic' || value === 'pcb_2d' || value === 'pcb_3d';
}

export function getLastActiveEcadTab(workspaceRoot?: string): EcadActiveTab {
    if (typeof window === 'undefined') return 'schematic';
    const effectiveWs = (workspaceRoot || readStorageString('projectPath')).trim();
    const saved = getSavedEcadSession(effectiveWs || undefined);
    if (saved && isValidEcadTab(saved.activeTab)) {
        return saved.activeTab;
    }
    const raw = readStorageString(ECAD_ACTIVE_TAB_KEY, '');
    if (isValidEcadTab(raw)) return raw;
    return 'schematic';
}

export function saveLastActiveEcadTab(tab: EcadActiveTab): void {
    if (typeof window === 'undefined' || !isValidEcadTab(tab)) return;
    writeStorageString(ECAD_ACTIVE_TAB_KEY, tab);
}

export function saveEcadSession(patch: Partial<SavedEcadSession> & { path?: string; projectRoot?: string }): void {
    if (typeof window === 'undefined') return;
    if (patch.activeTab && isValidEcadTab(patch.activeTab)) {
        saveLastActiveEcadTab(patch.activeTab);
    }
    const activeWorkspace = (readStorageString('projectPath') || patch.projectRoot || '').trim();
    const prev = getSavedEcadSession(activeWorkspace || undefined);
    const nextPath = patch.path ?? prev?.path;
    if (!isValidKicadSessionPath(nextPath)) return;
    const validPath = nextPath!.trim();
    const next: SavedEcadSession = {
        path: validPath,
        activeTab: patch.activeTab ?? prev?.activeTab ?? getLastActiveEcadTab(activeWorkspace || undefined),
        activeSheetIndex: patch.activeSheetIndex ?? prev?.activeSheetIndex ?? 0,
    };
    writeStorageJson(ECAD_LAST_PROJECT_KEY, next);
    if (activeWorkspace) {
        const wsMap = readStorageJson<Record<string, SavedEcadSession>>(ECAD_WORKSPACE_SESSIONS_KEY, {});
        wsMap[normalizeFsPath(activeWorkspace)] = next;
        writeStorageJson(ECAD_WORKSPACE_SESSIONS_KEY, wsMap);
    }
}

export function clearSavedEcadSession(workspaceRoot?: string): void {
    removeStorageKeys(ECAD_LAST_PROJECT_KEY);
    if (workspaceRoot) {
        const wsMap = readStorageJson<Record<string, SavedEcadSession>>(ECAD_WORKSPACE_SESSIONS_KEY, {});
        delete wsMap[normalizeFsPath(workspaceRoot)];
        writeStorageJson(ECAD_WORKSPACE_SESSIONS_KEY, wsMap);
    }
}

export function purgeDeletedPathsFromSavedSessions(deletedPaths: Iterable<string>, deletedFolder?: string | null): void {
    const normSet = new Set<string>();
    for (const p of deletedPaths) {
        const n = normalizeFsPath(p);
        if (n) normSet.add(n);
    }
    const normFolder = deletedFolder ? normalizeFsPath(deletedFolder) : '';
    const matchesDeleted = (candidate?: string | null) => {
        const n = normalizeFsPath(candidate);
        if (!n) return false;
        if (normSet.has(n)) return true;
        return Boolean(normFolder && (n === normFolder || n.startsWith(`${normFolder}/`)));
    };

    const last = getSavedEcadSession();
    if (last && matchesDeleted(last.path)) {
        removeStorageKeys(ECAD_LAST_PROJECT_KEY);
    }
    const wsMap = readStorageJson<Record<string, SavedEcadSession>>(ECAD_WORKSPACE_SESSIONS_KEY, {});
    let changed = false;
    for (const [wsKey, sess] of Object.entries(wsMap)) {
        if (matchesDeleted(sess?.path)) {
            delete wsMap[wsKey];
            changed = true;
        }
    }
    if (changed) {
        writeStorageJson(ECAD_WORKSPACE_SESSIONS_KEY, wsMap);
    }
}

export function resolveStartupEcadCandidate(params: {
    initialPath?: string | null;
    workspaceProjectPath?: string | null;
    workspaceFiles?: Record<string, unknown> | null;
    isFilesReady: boolean;
}): StartupEcadResolution {
    const { initialPath, workspaceProjectPath, workspaceFiles, isFilesReady } = params;
    if (initialPath && initialPath.trim()) {
        return {
            candidatePath: initialPath.trim(),
            savedSession: null,
            waitForFiles: false,
            hasKnownProject: true,
            silentFallback: false,
        };
    }

    const effectiveWs = (workspaceProjectPath || readStorageString('projectPath')).trim();

    const wsSaved = getWorkspaceExplicitSession(effectiveWs);
    if (wsSaved?.path) {
        return {
            candidatePath: wsSaved.path,
            savedSession: wsSaved,
            waitForFiles: false,
            hasKnownProject: true,
            silentFallback: false,
        };
    }

    const kicadFromFiles = findBestKicadFileInMap(workspaceFiles);
    if (kicadFromFiles) {
        const globalSaved = getSavedEcadSession();
        const reuseGlobalMeta =
            globalSaved && normalizeFsPath(globalSaved.path) === normalizeFsPath(kicadFromFiles)
                ? globalSaved
                : null;
        return {
            candidatePath: kicadFromFiles,
            savedSession: reuseGlobalMeta,
            waitForFiles: false,
            hasKnownProject: true,
            silentFallback: false,
        };
    }

    if (!isFilesReady && effectiveWs) {
        return {
            candidatePath: null,
            savedSession: null,
            waitForFiles: true,
            hasKnownProject: Boolean(getSavedEcadSession()),
            silentFallback: true,
        };
    }

    const globalSaved = getSavedEcadSession();
    if (globalSaved?.path) {
        return {
            candidatePath: globalSaved.path,
            savedSession: globalSaved,
            waitForFiles: false,
            hasKnownProject: true,
            silentFallback: false,
        };
    }

    return {
        candidatePath: null,
        savedSession: null,
        waitForFiles: false,
        hasKnownProject: false,
        silentFallback: true,
    };
}
