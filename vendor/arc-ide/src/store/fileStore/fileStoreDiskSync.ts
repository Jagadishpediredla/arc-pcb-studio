import { FileNode, SketchFile } from '../../types';
import { normalizePath } from '../../utils/pathUtils';
import { getCompatStorage } from '../../utils/arcStorage';
import { FileState } from './fileStoreTypes';
import {
  isVirtualTab,
  isExternalOrVirtualTab,
  joinPath,
  inferLanguageFromFilename,
  capOpenedFiles,
  pickPreferredStartupFile,
  prewarmMonacoModel
} from './fileStoreHelpers';
import {
  projectWorkspaceCache,
  bootHydratedFileIds,
  setProjectWorkspaceCacheLRU,
  scheduleWorkspaceBootCachePersist
} from './fileStoreBootCache';

let pendingResyncRequest: { forcedPath?: string } | null = null;

export async function executeSyncFiles(
  get: () => FileState,
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  forcedPath?: string
): Promise<void> {
  const state = get();
  if (state.isSyncing) {
    pendingResyncRequest = { forcedPath };
    return;
  }

  const rawSketchbookPath = forcedPath !== undefined ? forcedPath : (state.projectPath || getCompatStorage('projectPath') || '');
  const sketchbookPath = rawSketchbookPath ? normalizePath(rawSketchbookPath) : '';

  if (!sketchbookPath) {
    set({
      files: {},
      fileTree: [],
      vcsStatus: {},
      isFilesReady: true,
      isSyncing: false
    });
    return;
  }

  const prevProjectNorm = state.projectPath ? normalizePath(state.projectPath) : '';
  const isSwitchingProjects = Boolean(prevProjectNorm && prevProjectNorm !== sketchbookPath);
  if (isSwitchingProjects) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arc-flush-editor-buffer'));
    }
    if (get().dirtyFiles.size > 0) {
      await get().saveAllDirty();
    }
  }
  if (isSwitchingProjects && Object.keys(state.files).length > 0) {
    setProjectWorkspaceCacheLRU(prevProjectNorm, {
      files: state.files,
      fileTree: state.fileTree,
      activeFile: state.activeFile,
      openedFiles: state.openedFiles,
    });
  }

  const cachedTarget = projectWorkspaceCache.get(sketchbookPath);
  if (isSwitchingProjects) {
    if (cachedTarget) {
      set({
        projectPath: sketchbookPath,
        files: cachedTarget.files,
        fileTree: cachedTarget.fileTree,
        activeFile: cachedTarget.activeFile,
        openedFiles: cachedTarget.openedFiles,
        dirtyFiles: new Set<string>(),
        isFilesReady: true,
        isActiveFileReady: true,
      });
    } else {
      set({
        projectPath: sketchbookPath,
        files: {},
        fileTree: [],
        activeFile: '',
        openedFiles: [],
        dirtyFiles: new Set<string>(),
        isFilesReady: false,
      });
    }
  }

  set({ isSyncing: true });

  const cleanSegments = sketchbookPath.replace(/\\/g, '/').split('/').filter(Boolean);
  const isDriveOrSystemRoot =
    cleanSegments.length <= 1 ||
    /^[a-zA-Z]:\/?$/.test(sketchbookPath) ||
    sketchbookPath === '/' ||
    (cleanSegments.length === 2 && /^(?:users|home)$/i.test(cleanSegments[0])) ||
    (cleanSegments.length === 3 && /^[a-zA-Z]:$/.test(cleanSegments[0]) && /^users$/i.test(cleanSegments[1]));
  if (isDriveOrSystemRoot) {
    set({ isFilesReady: true, isSyncing: false });
    return;
  }

  try {
    performance.mark('arc:sync-disk-start');
    const { invoke } = await import('@tauri-apps/api/core');
    const tree = await invoke<FileNode>('list_files_recursive', { path: sketchbookPath });
    performance.mark('arc:sync-disk-end');
    performance.measure('arc:ipc-file-list', 'arc:sync-disk-start', 'arc:sync-disk-end');

    const fileMap: Record<string, SketchFile> = {};
    const baselineFiles = cachedTarget?.files || (isSwitchingProjects ? {} : state.files);

    const traverse = (nodes: any[], parentPath: string = '', rawParentPath: string = '') => {
      nodes.forEach((node) => {
        const nodePath = (node.path || (rawParentPath ? joinPath(rawParentPath, node.name) : node.name)).replace(/\\/g, '/');
        const absoluteNodePath = (nodePath.includes(':') || nodePath.startsWith('/') || rawParentPath.includes(':'))
          ? (node.path ? nodePath : (rawParentPath ? joinPath(rawParentPath, node.name) : nodePath))
          : joinPath(rawSketchbookPath || sketchbookPath, nodePath);
        const rawDiskPath = absoluteNodePath.replace(/\\/g, '/');
        const canonicalNodePath = normalizePath(rawDiskPath);
        const fileName = node.name || rawDiskPath.split('/').pop() || 'Unknown';
        node.id = canonicalNodePath;
        node.name = fileName;
        node.path = canonicalNodePath;

        if (node.type === 'file' || node.node_type === 'file') {
          const language = inferLanguageFromFilename(fileName);
          const parentId = normalizePath(parentPath || canonicalNodePath.replace(/\/[^\/]+$/, '') || '');
          fileMap[canonicalNodePath] = {
            id: canonicalNodePath,
            name: fileName,
            content: baselineFiles[canonicalNodePath]?.content || '',
            isLoaded: baselineFiles[canonicalNodePath]?.isLoaded || false,
            binaryContent: baselineFiles[canonicalNodePath]?.binaryContent,
            language,
            parentId,
            updatedAt: typeof node.updatedAt === 'number'
              ? node.updatedAt
              : (baselineFiles[canonicalNodePath]?.updatedAt || 0),
            path: rawDiskPath
          };
        }
        if (node.children) traverse(node.children, canonicalNodePath, rawDiskPath);
      });
    };

    if (tree) {
      tree.id = tree.path || 'root-project';
      tree.path = tree.id;
      traverse([tree]);

      const freshState = get();
      const currentFiles = isSwitchingProjects ? (cachedTarget?.files || {}) : freshState.files;
      const effectiveDirtyFiles = isSwitchingProjects ? new Set<string>() : freshState.dirtyFiles;
      const mergedFiles: Record<string, SketchFile> = { ...fileMap };
      const staleOpenFileIdsToReload: string[] = [];

      Object.keys(currentFiles).forEach(id => {
        const isVirtual = isVirtualTab(id);

        if (mergedFiles[id] && currentFiles[id]) {
          const diskTime = mergedFiles[id].updatedAt || 0;
          const ideTime = currentFiles[id].updatedAt || 0;
          const isDirty = effectiveDirtyFiles.has(id);
          const lastWrite = freshState.lastDiskWrite[id] || 0;
          const isWithinEchoWindow = Date.now() - lastWrite < 2500;

          if (currentFiles[id].isLoaded) {
            mergedFiles[id].content = currentFiles[id].content;
            mergedFiles[id].binaryContent = currentFiles[id].binaryContent;
            mergedFiles[id].isLoaded = true;
            mergedFiles[id].updatedAt = Math.max(ideTime, diskTime);
            if (diskTime > 0 && ideTime > 0 && diskTime > ideTime && !isDirty && !isWithinEchoWindow) {
              staleOpenFileIdsToReload.push(id);
            }
          }
        } else if (
          !isSwitchingProjects &&
          (isVirtual ||
            isExternalOrVirtualTab(id) ||
            currentFiles[id]?.language === 'pdf' ||
            id.toLowerCase().endsWith('.pdf') ||
            id.toLowerCase().includes('.pdf#') ||
            (!normalizePath(id).startsWith(sketchbookPath + '/') &&
              (freshState.openedFiles.includes(id) || freshState.activeFile === id)))
        ) {
          mergedFiles[id] = currentFiles[id];
        }
      });

      let nextActiveFile = isSwitchingProjects ? (cachedTarget?.activeFile || '') : freshState.activeFile;
      let nextOpenedFiles = isSwitchingProjects ? (cachedTarget?.openedFiles || []) : freshState.openedFiles;

      nextOpenedFiles = nextOpenedFiles.filter(id => mergedFiles[id] || isVirtualTab(id) || isExternalOrVirtualTab(id));
      if (nextActiveFile && !mergedFiles[nextActiveFile] && !isVirtualTab(nextActiveFile) && !isExternalOrVirtualTab(nextActiveFile)) {
        nextActiveFile = '';
      }

      if (!nextActiveFile) {
        try {
          const stored = localStorage.getItem(`arc-session:${sketchbookPath}`);
          if (stored) {
            const { activeFile: lastActive, openedFiles: lastOpened } = JSON.parse(stored);
            const canonicalLastActive = lastActive ? normalizePath(lastActive) : '';
            if (canonicalLastActive && (mergedFiles[canonicalLastActive] || isExternalOrVirtualTab(canonicalLastActive))) {
              nextActiveFile = canonicalLastActive;
              nextOpenedFiles = Array.from(new Set(
                (Array.isArray(lastOpened) ? lastOpened : [canonicalLastActive])
                  .map((id: string) => normalizePath(id))
                  .filter((id: string) => mergedFiles[id] || isVirtualTab(id) || isExternalOrVirtualTab(id))
              ));
            }
          }
        } catch (e) {
          console.warn('[FileStore] Failed to restore session:', e);
        }
      }

      if (!nextActiveFile) {
        const preferred = pickPreferredStartupFile(mergedFiles);
        if (preferred) {
          nextActiveFile = preferred;
          nextOpenedFiles = nextOpenedFiles.length > 0 ? nextOpenedFiles : [preferred];
        }
      }

      nextOpenedFiles = capOpenedFiles(nextOpenedFiles, nextActiveFile, effectiveDirtyFiles, mergedFiles);

      setProjectWorkspaceCacheLRU(sketchbookPath, {
        files: mergedFiles,
        fileTree: [tree],
        activeFile: nextActiveFile,
        openedFiles: nextOpenedFiles,
      });

      const activeAlreadyLoaded = Boolean(
        !nextActiveFile || isVirtualTab(nextActiveFile) || mergedFiles[nextActiveFile]?.isLoaded
      );

      set({
        fileTree: [tree],
        files: mergedFiles,
        activeFile: nextActiveFile,
        openedFiles: nextOpenedFiles,
        dirtyFiles: effectiveDirtyFiles,
        isFilesReady: true,
        isActiveFileReady: activeAlreadyLoaded ? true : freshState.isActiveFileReady,
        projectPath: sketchbookPath,
        isSyncing: false
      });
      if (typeof window !== "undefined" && sketchbookPath) {
        (window as any).__arcActiveProjectPath__ = sketchbookPath;
        try {
          localStorage.setItem("projectPath", sketchbookPath);
          localStorage.setItem("arc-project-path", sketchbookPath);
          localStorage.setItem("arc-active-project", sketchbookPath);
        } catch {}
      }

      scheduleWorkspaceBootCachePersist(get);

      if (nextActiveFile && mergedFiles[nextActiveFile]?.content) {
        try {
          prewarmMonacoModel(nextActiveFile, mergedFiles[nextActiveFile].content);
        } catch {}
      }
      if (Array.isArray(nextOpenedFiles)) {
        for (const openId of nextOpenedFiles) {
          if (openId && mergedFiles[openId]?.content) {
            try {
              prewarmMonacoModel(openId, mergedFiles[openId].content);
            } catch {}
          }
        }
      }

      if (nextActiveFile && !isVirtualTab(nextActiveFile) && !mergedFiles[nextActiveFile]?.isLoaded) {
        void get().loadContent(nextActiveFile);
      }

      const openTabsToVerify = Array.from(
        new Set([nextActiveFile, ...nextOpenedFiles, ...staleOpenFileIdsToReload].filter(Boolean))
      );
      for (const tabId of openTabsToVerify) {
        if (isVirtualTab(tabId)) continue;
        const isDirty = freshState.dirtyFiles.has(tabId);
        const lastWrite = freshState.lastDiskWrite[tabId] || 0;
        if (isDirty || Date.now() - lastWrite < 2500) continue;
        const needsRevalidate =
          bootHydratedFileIds.has(tabId) ||
          isSwitchingProjects ||
          staleOpenFileIdsToReload.includes(tabId) ||
          !mergedFiles[tabId]?.isLoaded;
        if (needsRevalidate && mergedFiles[tabId]) {
          bootHydratedFileIds.delete(tabId);
          void get().loadContent(tabId, { forceReload: true });
        }
      }
    } else {
      set({ isFilesReady: true, isSyncing: false });
    }
  } catch (err) {
    console.error('[FileStore] syncFiles error:', err);
    set({ isFilesReady: true, isSyncing: false });
  } finally {
    if (pendingResyncRequest) {
      const nextReq = pendingResyncRequest;
      pendingResyncRequest = null;
      queueMicrotask(() => {
        void get().syncFiles(nextReq.forcedPath);
      });
    }
  }
}
