import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { FileNode, SketchFile, FileStore } from '../types';
import { normalizePath } from '../utils/pathUtils';
import {
  FileState,
  CachedProjectWorkspace,
  PersistedWorkspaceBootCache,
  MAX_OPEN_FILES_CAP
} from './fileStore/fileStoreTypes';
import {
  isVirtualTab,
  isExternalOrVirtualTab,
  buildVirtualTabEntry,
  isHotReloadableFile,
  joinPath,
  inferLanguageFromFilename,
  capOpenedFiles,
  pickPreferredStartupFile,
  prewarmMonacoModel,
  ts
} from './fileStore/fileStoreHelpers';
import {
  readInitialWorkspaceBootState,
  flushWorkspaceBootCache,
  scheduleWorkspaceBootCachePersist
} from './fileStore/fileStoreBootCache';
import { executeSyncFiles } from './fileStore/fileStoreDiskSync';
import {
  executeLoadContent,
  executeApplyExternalOrAiFileChange,
  executeUpdateFileContent,
  executeSaveFile,
  executeSaveAllDirty,
  executeCloseFile
} from './fileStore/fileStoreContentOps';
import {
  executeCreateFile,
  executeCreateFileAt,
  executeCreateFolderAt,
  executeRenamePath,
  executeDeleteFile,
  executePurgeDeletedProjectState,
  executeRefreshVcsStatus,
  executeHandleOpenVirtualBrowser,
  executeHandleCreateProject,
  executeAddExternalFile,
  executeHandleSaveAs
} from './fileStore/fileStoreFsOps';

// ── RE-EXPORTS FOR COMPLETE BACKWARD COMPATIBILITY ──────────────────────────
export {
  MAX_OPEN_FILES_CAP,
  isVirtualTab,
  isExternalOrVirtualTab,
  buildVirtualTabEntry,
  isHotReloadableFile,
  joinPath,
  inferLanguageFromFilename,
  capOpenedFiles,
  pickPreferredStartupFile,
  prewarmMonacoModel,
  ts
};
export type { FileState, CachedProjectWorkspace, PersistedWorkspaceBootCache };

const initialBootState = readInitialWorkspaceBootState();

export const useFileZustandStore = create<FileState>()(
  subscribeWithSelector((set, get) => ({
    files: initialBootState.files,
    fileTree: initialBootState.fileTree,
    activeFile: initialBootState.activeFile,
    openedFiles: initialBootState.openedFiles,
    dirtyFiles: new Set<string>(),
    isFilesReady: initialBootState.isFilesReady,
    isActiveFileReady: initialBootState.isActiveFileReady,
    vcsStatus: {},
    projectPath: initialBootState.projectPath,

    lastDiskWrite: {},
    lastDiskModifiedMs: {},
    isSyncing: false,
    loadingFiles: new Set<string>(),

    setFiles: (files) =>
      set((state) => ({
        files: typeof files === 'function' ? files(state.files) : files,
      })),
    setFileTree: (tree) => set({ fileTree: tree }),
    setActiveFile: (file) => {
      let canonicalId = normalizePath(file);
      const isVirtual = isVirtualTab(canonicalId);
      const state = get();

      // Auto-resolve relative paths against loaded project files or projectPath
      if (!isVirtual && !state.files[canonicalId]) {
        const matchingKey = Object.keys(state.files).find(
          (k) => k === canonicalId || k.endsWith('/' + canonicalId) || k.endsWith('\\' + canonicalId) || k.split(/[/\\]/).pop() === canonicalId.split(/[/\\]/).pop()
        );
        if (matchingKey) {
          canonicalId = matchingKey;
        } else if (state.projectPath && !canonicalId.match(/^[a-zA-Z]:/) && !canonicalId.startsWith('/')) {
          canonicalId = normalizePath(state.projectPath + '/' + canonicalId);
        }
      }

      const existing = state.files[canonicalId] || state.files[file];

      if (isVirtual && !existing) {
        const virtualEntry = buildVirtualTabEntry(canonicalId);
        set((s) => ({
          files: { ...s.files, [canonicalId]: virtualEntry },
        }));
      }

      set((s) => {
        const nextOpened = s.openedFiles.some((id) => normalizePath(id) === canonicalId)
          ? s.openedFiles
          : [...s.openedFiles, canonicalId];
        return {
          activeFile: canonicalId,
          openedFiles: capOpenedFiles(nextOpened, canonicalId, s.dirtyFiles, s.files),
        };
      });

      if (!isVirtual && !existing?.isLoaded) {
        void get().loadContent(canonicalId);
      }
    },
    setOpenedFiles: (files) =>
      set((state) => {
        const raw = typeof files === 'function' ? files(state.openedFiles) : files;
        return {
          openedFiles: capOpenedFiles(raw, state.activeFile, state.dirtyFiles, state.files),
        };
      }),
    setIsFilesReady: (ready) => set({ isFilesReady: ready }),
    setIsActiveFileReady: (ready) => set({ isActiveFileReady: ready }),
    setVcsStatus: (status) => set({ vcsStatus: status }),
    setProjectPath: (path) => set({ projectPath: path ? normalizePath(path) : '' }),

    // High-Level Actions
    syncFiles: async (forcedPath) => executeSyncFiles(get, set, forcedPath),
    loadContent: async (fileId, options) => executeLoadContent(get, set, fileId, options),
    applyExternalOrAiFileChange: (filePath, content, options) =>
      executeApplyExternalOrAiFileChange(get, set, filePath, content, options),
    updateFileContent: (fileId, content) => executeUpdateFileContent(get, set, fileId, content),
    saveFile: async (fileId) => executeSaveFile(get, set, fileId),
    saveAllDirty: async () => executeSaveAllDirty(get),
    closeFile: (fileId) => executeCloseFile(get, set, fileId),
    createFile: async (fileName) => executeCreateFile(get, fileName),
    createFileAt: async (parentPath, fileName, content) =>
      executeCreateFileAt(get, parentPath, fileName, content),
    createFolderAt: async (parentPath, folderName) =>
      executeCreateFolderAt(get, parentPath, folderName),
    renamePath: async (oldPath, newName, targetParentPath) =>
      executeRenamePath(get, set, oldPath, newName, targetParentPath),
    deleteFile: async (fileId) => executeDeleteFile(get, set, fileId),
    purgeDeletedProjectState: (projectPath, projectId) =>
      executePurgeDeletedProjectState(set, projectPath, projectId),
    refreshVcsStatus: async () => executeRefreshVcsStatus(get, set),
    handleImportFile: async () => {},
    handleOpenVirtualBrowser: (url) => executeHandleOpenVirtualBrowser(set, url),
    handleCreateProject: async (name, boardName, boardFQBN) =>
      executeHandleCreateProject(get, set, name, boardName, boardFQBN),
    addExternalFile: (path, content) => executeAddExternalFile(set, path, content),
    handleSaveAs: async (newName) => executeHandleSaveAs(get, newName),
  }))
);

if (typeof window !== 'undefined') {
  useFileZustandStore.subscribe(
    (s) => `${s.projectPath}|${s.activeFile}|${s.openedFiles.join(',')}|${s.fileTree.length}`,
    () => {
      flushWorkspaceBootCache(useFileZustandStore.getState());
    }
  );

  window.addEventListener('beforeunload', () => {
    flushWorkspaceBootCache(useFileZustandStore.getState());
  });

  // Idle-debounced persist for file content changes so typing never blocks the main thread with JSON.stringify
  let contentIdleTimer: ReturnType<typeof setTimeout> | null = null;
  useFileZustandStore.subscribe(
    (s) => s.files,
    () => {
      if (contentIdleTimer) clearTimeout(contentIdleTimer);
      contentIdleTimer = setTimeout(() => {
        contentIdleTimer = null;
        if (typeof (window as any).requestIdleCallback === 'function') {
          (window as any).requestIdleCallback(
            () => flushWorkspaceBootCache(useFileZustandStore.getState()),
            { timeout: 1000 }
          );
        } else {
          flushWorkspaceBootCache(useFileZustandStore.getState());
        }
      }, 2000);
    }
  );

  window.addEventListener('beforeunload', () => {
    flushWorkspaceBootCache(useFileZustandStore.getState());
  });
}
