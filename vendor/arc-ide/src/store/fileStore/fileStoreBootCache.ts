import { FileNode, SketchFile } from '../../types';
import { normalizePath } from '../../utils/pathUtils';
import {
  FileState,
  CachedProjectWorkspace,
  PersistedWorkspaceBootCache,
  WORKSPACE_BOOT_CACHE_KEY,
  MAX_CACHED_FILE_CHARS,
  MAX_CACHED_PROJECTS,
} from './fileStoreTypes';
import { capOpenedFiles } from './fileStoreHelpers';
import {
  readStorageJson,
  readStorageString,
  writeStorageJson,
} from '../../services/storage/workspaceStorage';

export const projectWorkspaceCache = new Map<string, CachedProjectWorkspace>();
export const bootHydratedFileIds = new Set<string>();

export const setProjectWorkspaceCacheLRU = (projectKey: string, workspace: CachedProjectWorkspace) => {
  if (!projectKey) return;
  const normKey = normalizePath(projectKey);
  projectWorkspaceCache.delete(normKey);
  projectWorkspaceCache.set(normKey, workspace);
  if (projectWorkspaceCache.size > MAX_CACHED_PROJECTS) {
    const oldestKey = projectWorkspaceCache.keys().next().value;
    if (oldestKey) {
      projectWorkspaceCache.delete(oldestKey);
    }
  }
};

export const readInitialWorkspaceBootState = () => {
  const fallback = {
    files: {} as Record<string, SketchFile>,
    fileTree: [] as FileNode[],
    activeFile: '',
    openedFiles: [] as string[],
    isFilesReady: false,
    isActiveFileReady: false,
    projectPath: '',
  };

  if (typeof window === 'undefined') return fallback;

  const parsed = readStorageJson<PersistedWorkspaceBootCache | null>(WORKSPACE_BOOT_CACHE_KEY, null);
  if (!parsed || typeof parsed !== 'object') {
    const legacyPath = readStorageString('projectPath');
    return { ...fallback, projectPath: legacyPath ? normalizePath(legacyPath) : '' };
  }

  if (parsed.projects && typeof parsed.projects === 'object') {
    for (const [pPath, snap] of Object.entries(parsed.projects)) {
      if (pPath && snap && snap.files && Array.isArray(snap.fileTree)) {
        for (const [fid, fObj] of Object.entries(snap.files)) {
          if (fObj?.isLoaded) bootHydratedFileIds.add(normalizePath(fid));
        }
        setProjectWorkspaceCacheLRU(normalizePath(pPath), snap);
      }
    }
  }

  const normProjectPath = parsed.projectPath ? normalizePath(parsed.projectPath) : '';
  const files = parsed.files && typeof parsed.files === 'object' ? parsed.files : {};
  for (const [fid, fObj] of Object.entries(files)) {
    if (fObj?.isLoaded) bootHydratedFileIds.add(normalizePath(fid));
  }
  const fileTree = Array.isArray(parsed.fileTree) ? parsed.fileTree : [];
  const rawOpened = Array.isArray(parsed.openedFiles)
    ? Array.from(new Set(parsed.openedFiles.map(normalizePath)))
    : [];
  const activeFile = parsed.activeFile ? normalizePath(parsed.activeFile) : (rawOpened[0] || '');
  const openedFiles = capOpenedFiles(rawOpened, activeFile, undefined, files);

  const hasCachedTree = fileTree.length > 0 && Object.keys(files).length > 0;
  const isActiveLoaded = Boolean(activeFile && files[activeFile]?.isLoaded);

  if (normProjectPath && hasCachedTree) {
    setProjectWorkspaceCacheLRU(normProjectPath, {
      files,
      fileTree,
      activeFile,
      openedFiles,
    });
  }

  return {
    files,
    fileTree,
    activeFile,
    openedFiles,
    isFilesReady: hasCachedTree,
    isActiveFileReady: hasCachedTree && (isActiveLoaded || !activeFile),
    projectPath: normProjectPath,
  };
};

let bootPersistTimer: ReturnType<typeof setTimeout> | null = null;

export const sanitizeWorkspaceForStorage = (
  ws: CachedProjectWorkspace,
  maxOpenTabsContent: number = 8
): CachedProjectWorkspace => {
  const openSet = new Set(
    [ws.activeFile, ...(ws.openedFiles || []).slice(0, maxOpenTabsContent)]
      .filter(Boolean)
      .map(normalizePath)
  );
  const slimFiles: Record<string, SketchFile> = {};
  for (const [id, file] of Object.entries(ws.files || {})) {
    if (!file) continue;
    const normId = normalizePath(id);
    const keepContent =
      openSet.has(normId) &&
      file.isLoaded &&
      !file.binaryContent &&
      typeof file.content === 'string' &&
      file.content.length <= MAX_CACHED_FILE_CHARS;

    slimFiles[normId] = {
      id: normId,
      name: file.name,
      path: file.path || normId,
      parentId: file.parentId || '',
      language: file.language,
      updatedAt: file.updatedAt || 0,
      content: keepContent ? file.content : '',
      isLoaded: keepContent,
    };
  }
  return {
    files: slimFiles,
    fileTree: ws.fileTree || [],
    activeFile: ws.activeFile ? normalizePath(ws.activeFile) : '',
    openedFiles: Array.from(new Set((ws.openedFiles || []).map(normalizePath))),
  };
};

export const flushWorkspaceBootCache = (state: FileState) => {
  if (typeof window === 'undefined') return;
  if (!state.projectPath || state.fileTree.length === 0) return;

  const normProjectPath = normalizePath(state.projectPath);
  const currentWs = sanitizeWorkspaceForStorage({
    files: state.files,
    fileTree: state.fileTree,
    activeFile: state.activeFile,
    openedFiles: state.openedFiles,
  });

  const recentProjects: Record<string, CachedProjectWorkspace> = {
    [normProjectPath]: currentWs,
  };

  const entries = Array.from(projectWorkspaceCache.entries()).slice(-3);
  for (const [k, v] of entries) {
    const normK = normalizePath(k);
    if (normK !== normProjectPath && v.fileTree.length > 0) {
      recentProjects[normK] = sanitizeWorkspaceForStorage(v, 3);
    }
  }

  const payload: PersistedWorkspaceBootCache = {
    projectPath: normProjectPath,
    activeFile: currentWs.activeFile,
    openedFiles: currentWs.openedFiles,
    fileTree: currentWs.fileTree,
    files: currentWs.files,
    projects: recentProjects,
  };

  try {
    localStorage.setItem(
      `arc-session:${normProjectPath}`,
      JSON.stringify({
        activeFile: currentWs.activeFile,
        openedFiles: currentWs.openedFiles,
      })
    );
  } catch {
    // Ignore storage quota errors
  }

  writeStorageJson(WORKSPACE_BOOT_CACHE_KEY, payload, () => {
    const lightweightWs: CachedProjectWorkspace = {
      activeFile: currentWs.activeFile,
      openedFiles: currentWs.openedFiles,
      fileTree: (currentWs.fileTree || []).slice(0, 150),
      files: {},
    };
    return {
      projectPath: normProjectPath,
      activeFile: currentWs.activeFile,
      openedFiles: currentWs.openedFiles,
      fileTree: (currentWs.fileTree || []).slice(0, 150),
      files: {},
      projects: { [normProjectPath]: lightweightWs },
    };
  });
};

export const scheduleWorkspaceBootCachePersist = (getState: () => FileState) => {
  if (typeof window === 'undefined') return;
  if (bootPersistTimer) clearTimeout(bootPersistTimer);
  bootPersistTimer = setTimeout(() => {
    bootPersistTimer = null;
    flushWorkspaceBootCache(getState());
  }, 220);
};
