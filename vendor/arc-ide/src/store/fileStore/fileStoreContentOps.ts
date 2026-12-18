import { SketchFile } from '../../types';
import { localADK } from '../../services/local_adk';
import { emitArcEvent } from '../../services/events/arcEvents';
import { tauriInvoke } from '../../services/ipc/tauriClient';
import { normalizePath, getParentPath } from '../../utils/pathUtils';
import { syncIndexedFile } from '../../services/codeIndexSync';
import { FileState } from './fileStoreTypes';
import {
  isVirtualTab,
  inferLanguageFromFilename,
  capOpenedFiles,
  prewarmMonacoModel
} from './fileStoreHelpers';
import {
  autoSaveTimers,
  executeUpdateFileContent,
  executeSaveFile,
  executeSaveAllDirty,
  executeCloseFile
} from './fileStoreSaveOps';

export {
  autoSaveTimers,
  executeUpdateFileContent,
  executeSaveFile,
  executeSaveAllDirty,
  executeCloseFile
};

const inFlightContentLoads = new Map<string, Promise<void>>();
const IMAGE_FILE_RE = /\.(png|jpg|jpeg|gif|webp|svg|ico|bmp)$/;
const OFFICE_FILE_RE = /\.(docx|doc|xlsx|xls|pptx|ppt)$/;

async function readWithFallback<T>(
  command: 'read_file_legacy' | 'read_file_binary',
  diskPath: string,
  canonicalId: string
): Promise<T> {
  try {
    return await tauriInvoke<T>(command, { path: diskPath });
  } catch (primaryErr) {
    if (canonicalId !== diskPath) {
      try {
        return await tauriInvoke<T>(command, { path: canonicalId });
      } catch {
        // Fall through to workspace resolution
      }
    }
    const { resolveWorkspacePath } = await import('../../services/tools/executor/toolExecutorContext');
    const resolved = await resolveWorkspacePath(diskPath);
    if (resolved && resolved !== diskPath) {
      return await tauriInvoke<T>(command, { path: resolved });
    }
    throw primaryErr;
  }
}

export async function executeLoadContent(
  get: () => FileState,
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  fileId: string,
  options?: { forceReload?: boolean }
): Promise<void> {
  if (!fileId) return;
  const canonicalId = normalizePath(fileId);
  if (isVirtualTab(canonicalId)) return;

  const existingFlight = inFlightContentLoads.get(canonicalId);
  if (existingFlight && !options?.forceReload) {
    return existingFlight;
  }

  const state = get();
  let file = state.files[canonicalId] || state.files[fileId];
  if (!file) {
    const fileName = canonicalId.split('/').pop() || canonicalId;
    file = {
      id: canonicalId,
      name: fileName,
      path: canonicalId,
      content: '',
      language: inferLanguageFromFilename(fileName),
      parentId: getParentPath(canonicalId),
      updatedAt: Date.now(),
      isLoaded: false,
    };
    set((s) => ({
      files: { ...s.files, [canonicalId]: file! },
    }));
  }
  if (file.isLoaded && !options?.forceReload) return;

  const runLoad = async (): Promise<void> => {
    set((s) => {
      const newLoading = new Set(s.loadingFiles);
      newLoading.add(canonicalId);
      return s.activeFile === canonicalId && !file!.isLoaded
        ? { loadingFiles: newLoading, isActiveFileReady: false }
        : { loadingFiles: newLoading };
    });

    const diskPath = file!.path || fileId;

    try {
      const lowerName = (file!.name || canonicalId).toLowerCase();
      const isPdf = lowerName.endsWith('.pdf');
      const isImage = IMAGE_FILE_RE.test(lowerName);
      const isOffice = OFFICE_FILE_RE.test(lowerName);

      if (isImage) {
        const metaPromise = localADK.getFileReadMetadata(diskPath).catch(() => null);
        set((s) => ({
          files: {
            ...s.files,
            [canonicalId]: {
              ...(s.files[canonicalId] || file!),
              id: canonicalId,
              path: diskPath,
              content: '[Binary Image Content]',
              isLoaded: true,
              updatedAt: Date.now()
            }
          }
        }));
        const meta = await metaPromise;
        if (meta?.modified_ms) {
          set((s) => ({
            lastDiskModifiedMs: {
              ...s.lastDiskModifiedMs,
              [canonicalId]: meta.modified_ms,
              [diskPath]: meta.modified_ms
            }
          }));
        }
      } else if (isPdf || isOffice) {
        performance.mark('arc:read-file-start');
        const [rawData, metaResult] = await Promise.all([
          readWithFallback<number[]>('read_file_binary', diskPath, canonicalId),
          localADK.getFileReadMetadata(diskPath).catch(() => null),
        ]);
        performance.mark('arc:read-file-end');
        performance.measure('arc:ipc-read-file', 'arc:read-file-start', 'arc:read-file-end');

        const uint8 = new Uint8Array(rawData as number[]);
        const placeholder = isPdf ? '[Binary PDF Content]' : '[Binary Office Content]';
        set((s) => ({
          files: {
            ...s.files,
            [canonicalId]: {
              ...(s.files[canonicalId] || file!),
              id: canonicalId,
              content: placeholder,
              binaryContent: uint8,
              isLoaded: true,
              updatedAt: Date.now()
            }
          },
          lastDiskModifiedMs: metaResult?.modified_ms
            ? { ...s.lastDiskModifiedMs, [canonicalId]: metaResult.modified_ms, [diskPath]: metaResult.modified_ms }
            : s.lastDiskModifiedMs
        }));
      } else {
        performance.mark('arc:read-text-start');
        const [initialContent, metaResult] = await Promise.all([
          readWithFallback<string>('read_file_legacy', diskPath, canonicalId),
          localADK.getFileReadMetadata(diskPath).catch(() => null),
        ]);
        performance.mark('arc:read-text-end');
        performance.measure('arc:ipc-read-text', 'arc:read-text-start', 'arc:read-text-end');

        let textContent = initialContent;
        if (
          textContent === '' &&
          ((metaResult && typeof metaResult.size_bytes === 'number' && metaResult.size_bytes > 0) ||
            (file!.content && file!.content.length > 0))
        ) {
          await new Promise((r) => setTimeout(r, 55));
          const retryContent = await tauriInvoke<string>('read_file_legacy', { path: diskPath }).catch(() => '');
          if (retryContent.length > 0) {
            textContent = retryContent;
          }
        }

        const updatedTimestamp = Date.now();
        set((s) => ({
          files: {
            ...s.files,
            [canonicalId]: {
              ...(s.files[canonicalId] || file!),
              id: canonicalId,
              content: textContent,
              isLoaded: true,
              updatedAt: updatedTimestamp
            }
          },
          lastDiskModifiedMs: metaResult?.modified_ms
            ? { ...s.lastDiskModifiedMs, [canonicalId]: metaResult.modified_ms, [diskPath]: metaResult.modified_ms }
            : s.lastDiskModifiedMs
        }));

        try {
          prewarmMonacoModel(canonicalId, textContent);
        } catch {}

        emitArcEvent('arc-model-content-ready', {
          fileId: canonicalId,
          content: textContent,
          updatedAt: updatedTimestamp,
        });
      }

      if (get().activeFile === canonicalId) set({ isActiveFileReady: true });
    } catch (err) {
      console.error('[FileStore] loadContent error:', err);
      set((s) => ({
        files: {
          ...s.files,
          [canonicalId]: {
            ...(s.files[canonicalId] || file!),
            id: canonicalId,
            isLoaded: true,
            content: s.files[canonicalId]?.content || ''
          }
        }
      }));
    } finally {
      set((s) => {
        const newLoading = new Set(s.loadingFiles);
        newLoading.delete(canonicalId);
        return { loadingFiles: newLoading, isActiveFileReady: true };
      });
    }
  };

  const tracked = runLoad().finally(() => {
    if (inFlightContentLoads.get(canonicalId) === tracked) {
      inFlightContentLoads.delete(canonicalId);
    }
  });
  inFlightContentLoads.set(canonicalId, tracked);
  return tracked;
}

export function executeApplyExternalOrAiFileChange(
  get: () => FileState,
  set: (partial: Partial<FileState> | ((state: FileState) => Partial<FileState>)) => void,
  filePath: string,
  content: string,
  options?: { openInEditor?: boolean; modifiedMs?: number | null }
): void {
  if (!filePath || typeof content !== 'string') return;
  const rawDiskPath = filePath.replace(/\\/g, '/');
  const canonicalId = normalizePath(rawDiskPath);
  const fileName = rawDiskPath.split('/').pop() || 'Unknown';
  const now = Date.now();

  const existingTimer = autoSaveTimers.get(canonicalId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    autoSaveTimers.delete(canonicalId);
  }

  const hadEntry = Boolean(get().files[canonicalId]);

  set((state) => {
    const prevEntry = state.files[canonicalId];
    const nextEntry: SketchFile = prevEntry
      ? {
          ...prevEntry,
          id: canonicalId,
          path: prevEntry.path || rawDiskPath,
          content,
          isLoaded: true,
          updatedAt: now,
        }
      : {
          id: canonicalId,
          name: fileName,
          path: rawDiskPath,
          content,
          isLoaded: true,
          parentId: getParentPath(canonicalId),
          updatedAt: now,
          language: inferLanguageFromFilename(fileName),
        };

    const nextDirty = new Set(state.dirtyFiles);
    nextDirty.delete(canonicalId);

    const rawOpened = options?.openInEditor
      ? Array.from(new Set([...state.openedFiles, canonicalId].map(normalizePath)))
      : state.openedFiles;

    const nextOpened = capOpenedFiles(
      rawOpened,
      options?.openInEditor ? canonicalId : state.activeFile,
      nextDirty,
      state.files
    );

    const nextModifiedMap = options?.modifiedMs
      ? {
          ...state.lastDiskModifiedMs,
          [canonicalId]: options.modifiedMs,
          [rawDiskPath]: options.modifiedMs,
        }
      : state.lastDiskModifiedMs;

    return {
      files: {
        ...state.files,
        [canonicalId]: nextEntry,
      },
      dirtyFiles: nextDirty,
      openedFiles: nextOpened,
      activeFile: options?.openInEditor ? canonicalId : state.activeFile,
      lastDiskWrite: {
        ...state.lastDiskWrite,
        [canonicalId]: now,
      },
      lastDiskModifiedMs: nextModifiedMap,
    };
  });

  emitArcEvent('arc-model-content-ready', {
    fileId: canonicalId,
    content,
    updatedAt: now,
  });

  if (!hadEntry) {
    void get().syncFiles();
  }
  void syncIndexedFile(canonicalId, 'ai-or-external-change');
}
