import { normalizePath } from '../../utils/pathUtils';
import { getCompatStorage } from '../../utils/arcStorage';
import { syncIndexedFile } from '../../services/codeIndexSync';
import { gitService } from '../../services/gitService';
import { FileState, PersistedWorkspaceBootCache, WORKSPACE_BOOT_CACHE_KEY } from './fileStoreTypes';
import { joinPath, capOpenedFiles } from './fileStoreHelpers';
import {
  projectWorkspaceCache,
  bootHydratedFileIds
} from './fileStoreBootCache';
import { autoSaveTimers } from './fileStoreContentOps';

export async function executeCreateFile(
  get: () => FileState,
  fileName?: string
): Promise<string | undefined> {
  if (!fileName) return;
  const projectPath = get().projectPath || getCompatStorage('projectPath') || '';
  if (!projectPath) return;
  return get().createFileAt(projectPath, fileName);
}

export async function executeCreateFileAt(
  get: () => FileState,
  parentPath: string,
  fileName: string,
  content?: string
): Promise<string> {
  const filePath = joinPath(parentPath, fileName);
  const fileContent = content || '';
  const { invoke } = await import('@tauri-apps/api/core');

  const normFilePath = normalizePath(filePath);
  get().applyExternalOrAiFileChange(filePath, fileContent, { openInEditor: true });
  await invoke('write_file', { path: filePath, content: fileContent });
  await get().syncFiles();
  get().setActiveFile(normFilePath);
  void syncIndexedFile(normFilePath, 'file-create');
  return normFilePath;
}

export async function executeCreateFolderAt(
  get: () => FileState,
  parentPath: string,
  folderName: string
): Promise<string> {
  const folderPath = joinPath(parentPath, folderName);
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('create_directory', { path: folderPath });
  await get().syncFiles();
  return folderPath;
}

export async function executeRenamePath(
  get: () => FileState,
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  oldPath: string,
  newName: string,
  targetParentPath?: string
): Promise<string> {
  const parentPath = targetParentPath || oldPath.replace(/[\\/][^\\/]+$/, '');
  const newPath = joinPath(parentPath, newName);
  const canonicalOld = normalizePath(oldPath);
  const canonicalNew = normalizePath(newPath);
  const oldDirPrefix = `${canonicalOld}/`;
  const newDirPrefix = `${canonicalNew}/`;

  // 1. Cancel any pending auto-save timers on the old path or its children so old files aren't resurrected
  const pendingTimer = autoSaveTimers.get(canonicalOld);
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    autoSaveTimers.delete(canonicalOld);
  }
  autoSaveTimers.forEach((t, k) => {
    if (k.startsWith(oldDirPrefix)) {
      clearTimeout(t);
      autoSaveTimers.delete(k);
    }
  });

  // Flush dirty buffer before renaming on disk if needed
  const currentState = get();
  if (currentState.dirtyFiles.has(canonicalOld)) {
    await currentState.saveFile(canonicalOld);
  }

  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('rename_path', { oldPath, newPath });

  // Clear AI tool read cache for the old path
  try {
    const { clearReadState } = await import('../../services/tools/executor/fileToolHelpers');
    clearReadState(oldPath);
    clearReadState(canonicalOld);
  } catch {}

  // 2. Remap open tabs, activeFile, files map, and dirtyFiles from oldPath -> newPath
  const remapId = (id: string): string => {
    const norm = normalizePath(id);
    if (norm === canonicalOld) return canonicalNew;
    if (norm.startsWith(oldDirPrefix)) return `${newDirPrefix}${norm.slice(oldDirPrefix.length)}`;
    return norm;
  };

  set((state) => {
    const nextFiles: Record<string, any> = {};
    for (const [k, fileEntry] of Object.entries(state.files)) {
      const nk = normalizePath(k);
      if (nk === canonicalOld) {
        const updatedName = canonicalNew.split('/').pop() || newName;
        nextFiles[canonicalNew] = {
          ...fileEntry,
          id: canonicalNew,
          name: updatedName,
          path: newPath.replace(/\\/g, '/'),
        };
      } else if (nk.startsWith(oldDirPrefix)) {
        const remapped = `${newDirPrefix}${nk.slice(oldDirPrefix.length)}`;
        nextFiles[remapped] = {
          ...fileEntry,
          id: remapped,
          path: remapped,
        };
      } else {
        nextFiles[k] = fileEntry;
      }
    }

    const nextOpened = Array.from(new Set(state.openedFiles.map(remapId)));
    const nextActive = state.activeFile ? remapId(state.activeFile) : '';
    const nextDirty = new Set<string>();
    state.dirtyFiles.forEach((d) => nextDirty.add(remapId(d)));

    return {
      files: nextFiles,
      openedFiles: nextOpened,
      activeFile: nextActive,
      dirtyFiles: nextDirty,
    };
  });

  await get().syncFiles();
  void syncIndexedFile(newPath, 'file-rename');
  return newPath;
}

export async function executeDeleteFile(
  get: () => FileState,
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  fileId: string
): Promise<void> {
  const canonicalId = normalizePath(fileId);
  const dirPrefix = `${canonicalId}/`;
  const pendingTimer = autoSaveTimers.get(canonicalId);
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    autoSaveTimers.delete(canonicalId);
  }
  autoSaveTimers.forEach((t, k) => {
    if (k.startsWith(dirPrefix)) {
      clearTimeout(t);
      autoSaveTimers.delete(k);
    }
  });
  bootHydratedFileIds.delete(canonicalId);
  for (const fid of Array.from(bootHydratedFileIds)) {
    if (fid.startsWith(dirPrefix)) bootHydratedFileIds.delete(fid);
  }

  try {
    const { clearReadState } = await import('../../services/tools/executor/fileToolHelpers');
    clearReadState(fileId);
    clearReadState(canonicalId);
  } catch {}

  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('delete_file', { path: fileId });
  get().closeFile(fileId);

  set((state) => {
    const nextFiles = { ...state.files };
    const nextLastDiskWrite = { ...state.lastDiskWrite };
    const nextLastDiskModifiedMs = { ...state.lastDiskModifiedMs };
    const nextDirty = new Set(state.dirtyFiles);
    const nextOpened = state.openedFiles.filter(
      (id) => normalizePath(id) !== canonicalId && !normalizePath(id).startsWith(dirPrefix)
    );
    for (const k of Object.keys(nextFiles)) {
      const nk = normalizePath(k);
      if (nk === canonicalId || nk.startsWith(dirPrefix)) {
        delete nextFiles[k];
      }
    }
    for (const k of Object.keys(nextLastDiskWrite)) {
      if (k === canonicalId || k.startsWith(dirPrefix)) delete nextLastDiskWrite[k];
    }
    for (const k of Object.keys(nextLastDiskModifiedMs)) {
      if (k === canonicalId || k.startsWith(dirPrefix)) delete nextLastDiskModifiedMs[k];
    }
    for (const k of Array.from(nextDirty)) {
      if (k === canonicalId || k.startsWith(dirPrefix)) nextDirty.delete(k);
    }
    return {
      files: nextFiles,
      openedFiles: nextOpened,
      dirtyFiles: nextDirty,
      lastDiskWrite: nextLastDiskWrite,
      lastDiskModifiedMs: nextLastDiskModifiedMs,
    };
  });

  await get().syncFiles();
}

export function executePurgeDeletedProjectState(
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  projectPath: string,
  _projectId?: string
): void {
  if (!projectPath) return;
  const normPath = normalizePath(projectPath);
  const dirPrefix = `${normPath}/`;

  projectWorkspaceCache.delete(normPath);
  for (const k of Array.from(projectWorkspaceCache.keys())) {
    if (normalizePath(k) === normPath || normalizePath(k).startsWith(dirPrefix)) {
      projectWorkspaceCache.delete(k);
    }
  }

  for (const fid of Array.from(bootHydratedFileIds)) {
    if (fid === normPath || fid.startsWith(dirPrefix)) {
      bootHydratedFileIds.delete(fid);
    }
  }

  autoSaveTimers.forEach((t, k) => {
    if (k === normPath || k.startsWith(dirPrefix)) {
      clearTimeout(t);
      autoSaveTimers.delete(k);
    }
  });

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(`arc-session:${projectPath}`);
      localStorage.removeItem(`arc-session:${normPath}`);
      const rawBoot = localStorage.getItem(WORKSPACE_BOOT_CACHE_KEY);
      if (rawBoot) {
        const parsed = JSON.parse(rawBoot) as PersistedWorkspaceBootCache;
        if (parsed && typeof parsed === 'object') {
          if (parsed.projects) {
            delete parsed.projects[normPath];
            delete parsed.projects[projectPath];
          }
          if (parsed.projectPath && normalizePath(parsed.projectPath) === normPath) {
            localStorage.removeItem(WORKSPACE_BOOT_CACHE_KEY);
          } else {
            localStorage.setItem(WORKSPACE_BOOT_CACHE_KEY, JSON.stringify(parsed));
          }
        }
      }
    } catch {}
  }

  set((state) => {
    const isCurrentProject = state.projectPath && normalizePath(state.projectPath) === normPath;
    if (isCurrentProject) {
      return {
        projectPath: '',
        files: {},
        fileTree: [],
        activeFile: '',
        openedFiles: [],
        dirtyFiles: new Set(),
        vcsStatus: {},
        lastDiskWrite: {},
        lastDiskModifiedMs: {},
        isFilesReady: true,
        isActiveFileReady: true,
      };
    }
    return state;
  });
}

export async function executeRefreshVcsStatus(
  get: () => FileState,
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void
): Promise<void> {
  try {
    const projectPath = get().projectPath || gitService.getCurrentProjectPath();
    if (!projectPath) return;
    const statusList = await gitService.getStatus();
    const statusMap: Record<string, string> = {};
    statusList.forEach(item => {
      const fullPath = normalizePath(joinPath(projectPath, item.path));
      statusMap[fullPath] = item.status;
    });
    set({ vcsStatus: statusMap });
  } catch {}
}

function normalizeVirtualBrowserUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('browser:') ||
    lower.startsWith('about:') ||
    lower.startsWith('tauri:') ||
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('file:')
  ) {
    return null;
  }
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    const host = parsed.hostname.toLowerCase();
    const isIdeDev = (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') && parsed.port === '1420';
    if (isIdeDev || host === 'tauri.localhost' || host.endsWith('.tauri.localhost')) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function executeHandleOpenVirtualBrowser(
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  url: string
): void {
  const id = 'browser://new-tab';
  set(state => {
    const existingFile = state.files[id];
    const content =
      normalizeVirtualBrowserUrl(url) ||
      normalizeVirtualBrowserUrl(existingFile?.content) ||
      'https://www.google.com';
    return {
      files: {
        ...state.files,
        [id]: {
          id,
          name: 'Arc Browser',
          path: id,
          content,
          isLoaded: true,
          updatedAt: existingFile ? existingFile.updatedAt : Date.now(),
          language: 'browser' as any,
          parentId: ''
        }
      },
      activeFile: id,
      openedFiles: capOpenedFiles(
        state.openedFiles.includes(id) ? state.openedFiles : [...state.openedFiles, id],
        id,
        state.dirtyFiles,
        state.files
      )
    };
  });
}

export async function executeHandleCreateProject(
  get: () => FileState,
  _set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  name: string,
  boardName?: string,
  boardFQBN?: string
): Promise<void> {
  const { createNewProject } = await import('../../services/sketchService');
  const result = await createNewProject(name, boardName, boardFQBN);
  if (!result.success || !result.projectPath) {
    throw new Error(result.error || 'Failed to create project');
  }
  try { localStorage.setItem('projectPath', result.projectPath); } catch {}
  // Pass result.projectPath directly to syncFiles BEFORE updating state.projectPath
  // so executeSyncFiles detects isSwitchingProjects = true, caches the previous project,
  // and cleanly isolates the new project's files and tabs.
  await get().syncFiles(result.projectPath);
  if (result.mainFile) {
    get().setActiveFile(result.mainFile);
  }
  window.dispatchEvent(new CustomEvent('arc:projects-updated'));
}

export function executeAddExternalFile(
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  path: string,
  content: string
): void {
  const normPath = normalizePath(path);
  const fileName = normPath.split(/[\\/]/).pop() || 'file';
  set(state => ({
    files: {
      ...state.files,
      [normPath]: {
        id: normPath,
        name: fileName,
        path: normPath,
        content,
        isLoaded: true,
        updatedAt: Date.now(),
        language: 'text' as any,
        parentId: ''
      }
    },
    activeFile: normPath,
    openedFiles: capOpenedFiles(
      Array.from(new Set([...state.openedFiles, normPath].map(normalizePath))),
      normPath,
      state.dirtyFiles,
      state.files
    )
  }));
}

export async function executeHandleSaveAs(
  get: () => FileState,
  newName: string
): Promise<boolean> {
  const state = get();
  const activeFileId = state.activeFile;
  const file = state.files[activeFileId];
  if (!file || !newName) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const pPath = state.projectPath || getCompatStorage('projectPath') || '';
    const filePath = joinPath(pPath, newName);
    await invoke('write_file', { path: filePath, content: file.content });
    await state.syncFiles();
    state.setActiveFile(filePath);
    return true;
  } catch (e) {
    console.error('[FileStore] handleSaveAs failed:', e);
    return false;
  }
}
