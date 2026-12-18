import { localADK } from '../../services/local_adk';
import { isTauriRuntime, tauriInvoke } from '../../services/ipc/tauriClient';
import { normalizePath } from '../../utils/pathUtils';
import { syncIndexedFile } from '../../services/codeIndexSync';
import { FileState } from './fileStoreTypes';
import { isVirtualTab } from './fileStoreHelpers';

export const autoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function executeUpdateFileContent(
  get: () => FileState,
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  fileId: string,
  content: string
): void {
  if (!fileId || typeof content !== 'string') return;
  const canonicalId = normalizePath(fileId);
  const state = get();
  const existingFile = state.files[canonicalId] || state.files[fileId];

  if (!existingFile || !existingFile.isLoaded) {
    console.warn(`[FileStore] Blocked update for unloaded/unregistered file: ${canonicalId}`);
    return;
  }

  if (existingFile.content === content) return;

  if (content === '' && existingFile.content && existingFile.content.trim().length > 0 && state.activeFile !== canonicalId) {
    console.warn(`[FileStore] Prevented background empty wipe on inactive file: ${canonicalId}`);
    return;
  }

  if (isVirtualTab(canonicalId) || isVirtualTab(fileId)) {
    set((s) => ({
      files: {
        ...s.files,
        [canonicalId]: {
          ...(s.files[canonicalId] || existingFile),
          content,
          updatedAt: Date.now(),
          isLoaded: true
        }
      }
    }));
    return;
  }

  set((s) => {
    const newFiles = {
      ...s.files,
      [canonicalId]: {
        ...(s.files[canonicalId] || existingFile),
        content,
        updatedAt: Date.now(),
        isLoaded: true
      }
    };
    const newDirty = new Set(s.dirtyFiles).add(canonicalId);
    return { files: newFiles, dirtyFiles: newDirty };
  });

  import('../../services/tools/executor/fileToolHelpers')
    .then(({ clearReadState }) => {
      clearReadState(canonicalId);
      clearReadState(fileId);
    })
    .catch(() => {});

  const saveAction = get().saveFile;
  const prevTimer = autoSaveTimers.get(canonicalId);
  if (prevTimer) clearTimeout(prevTimer);
  const timer = setTimeout(() => {
    autoSaveTimers.delete(canonicalId);
    void saveAction(canonicalId);
  }, 2500); // 2.5s debounce for disk writes while typing (zero main-thread blocking)
  autoSaveTimers.set(canonicalId, timer);
}

export async function executeSaveFile(
  get: () => FileState,
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  fileId?: string
): Promise<boolean> {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('arc-flush-editor-buffer'));
  }
  const state = get();
  const targetId = fileId || state.activeFile;
  if (!targetId) return true;
  const canonicalId = normalizePath(targetId);

  const pendingTimer = autoSaveTimers.get(canonicalId);
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    autoSaveTimers.delete(canonicalId);
  }

  const file = state.files[canonicalId] || state.files[targetId];
  const isDirty = state.dirtyFiles.has(canonicalId) || state.dirtyFiles.has(targetId);

  if (isVirtualTab(canonicalId) || isVirtualTab(targetId)) {
    const newDirty = new Set(state.dirtyFiles);
    newDirty.delete(canonicalId);
    newDirty.delete(targetId);
    set({ dirtyFiles: newDirty });
    return true;
  }

  if (!file || !isDirty || !file.isLoaded || typeof file.content !== 'string') return true;

  const diskPath = file.path || targetId;

  try {
    if (/\.(pdf|docx|doc|xlsx|xls|pptx|ppt|png|jpg|jpeg|gif|webp|svg|ico|bmp)$/.test((file.name || '').toLowerCase())) {
      const newDirty = new Set(state.dirtyFiles);
      newDirty.delete(canonicalId);
      newDirty.delete(targetId);
      set({ dirtyFiles: newDirty });
      return true;
    }

    const snapshotContent = file.content;
    const now = Date.now();
    set((s) => ({
      lastDiskWrite: { ...s.lastDiskWrite, [canonicalId]: now, [diskPath]: now }
    }));

    await tauriInvoke('write_file', { path: diskPath, content: snapshotContent });

    try {
      const { clearReadState } = await import('../../services/tools/executor/fileToolHelpers');
      clearReadState(canonicalId);
      clearReadState(diskPath);
    } catch {}

    const meta = await localADK.getFileReadMetadata(diskPath).catch(() => null);
    if (meta?.modified_ms) {
      set((s) => ({
        lastDiskModifiedMs: {
          ...s.lastDiskModifiedMs,
          [canonicalId]: meta.modified_ms,
          [diskPath]: meta.modified_ms
        }
      }));
    }

    set((s) => {
      const newFiles = { ...s.files };
      const latestFile = newFiles[canonicalId] || newFiles[targetId];
      // Only clear dirty flag if the user did not type newer characters while write_file was in flight!
      const unchangedDuringWrite = !latestFile || latestFile.content === snapshotContent;
      if (newFiles[canonicalId] && unchangedDuringWrite) {
        newFiles[canonicalId] = { ...newFiles[canonicalId], updatedAt: Date.now() };
      }
      const newDirty = new Set(s.dirtyFiles);
      if (unchangedDuringWrite) {
        newDirty.delete(canonicalId);
        newDirty.delete(targetId);
      }
      return { files: newFiles, dirtyFiles: newDirty };
    });

    await syncIndexedFile(diskPath, 'manual-save');
    return true;
  } catch (err) {
    console.error('[FileStore] saveFile error:', err);
    return false;
  }
}

export async function executeSaveAllDirty(get: () => FileState): Promise<void> {
  const state = get();
  const dirty = Array.from(state.dirtyFiles);
  if (dirty.length === 0) return;
  console.log(`[FileStore] Auto-saving ${dirty.length} files...`);
  await Promise.all(dirty.map((id) => get().saveFile(id)));
}

export function executeCloseFile(
  get: () => FileState,
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  fileId: string
): void {
  const state = get();
  const canonicalId = normalizePath(fileId);
  const index = state.openedFiles.findIndex((id) => normalizePath(id) === canonicalId);
  if (index === -1) return;

  if ((canonicalId === 'browser://new-tab' || canonicalId.startsWith('browser://')) && isTauriRuntime()) {
    tauriInvoke('embedded_browser_hide', {}).catch(() => {});
    tauriInvoke('embedded_browser_close', {}).catch(() => {});
  }

  if (state.dirtyFiles.has(canonicalId) && !isVirtualTab(canonicalId)) {
    void get().saveFile(canonicalId);
  }

  const newOpened = state.openedFiles.filter((id) => normalizePath(id) !== canonicalId);
  const nextActive = normalizePath(state.activeFile) === canonicalId
    ? (newOpened.length > 0 ? normalizePath(newOpened[Math.max(0, index - 1)]) : '')
    : state.activeFile;

  const newDirty = new Set(state.dirtyFiles);
  newDirty.delete(canonicalId);

  const existingFile = state.files[canonicalId];
  const shouldEvictPayload = Boolean(
    existingFile &&
    !isVirtualTab(canonicalId) &&
    (existingFile.binaryContent || (existingFile.content && existingFile.content.length > 65536))
  );

  if (shouldEvictPayload && existingFile) {
    set((s) => ({
      openedFiles: newOpened,
      activeFile: nextActive,
      dirtyFiles: newDirty,
      files: {
        ...s.files,
        [canonicalId]: {
          ...existingFile,
          content: '',
          binaryContent: undefined,
          isLoaded: false,
        },
      },
    }));
  } else {
    set({
      openedFiles: newOpened,
      activeFile: nextActive,
      dirtyFiles: newDirty,
    });
  }
}
