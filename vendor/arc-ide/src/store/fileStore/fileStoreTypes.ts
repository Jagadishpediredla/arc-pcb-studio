import { FileNode, SketchFile } from '../../types';

export const MAX_OPEN_FILES_CAP = 15;
export const MAX_CACHED_FILE_CHARS = 262144; // 256KB per open text tab
export const MAX_CACHED_PROJECTS = 8; // LRU bound on warm projects in RAM
export const WORKSPACE_BOOT_CACHE_KEY = 'arc:workspace_boot_cache_v1';
export const SESSION_STORAGE_KEY = 'arc-session-v1';

export interface FileState {
  files: Record<string, SketchFile>;
  fileTree: FileNode[];
  activeFile: string;
  openedFiles: string[];
  dirtyFiles: Set<string>;
  isFilesReady: boolean;
  isActiveFileReady: boolean;
  vcsStatus: Record<string, string>;
  projectPath: string;

  // Non-state refs (internal tracking)
  lastDiskWrite: Record<string, number>;
  lastDiskModifiedMs: Record<string, number>;
  isSyncing: boolean;
  loadingFiles: Set<string>;

  // Actions
  setFiles: (files: Record<string, SketchFile> | ((prev: Record<string, SketchFile>) => Record<string, SketchFile>)) => void;
  setFileTree: (tree: FileNode[]) => void;
  setActiveFile: (file: string) => void;
  setOpenedFiles: (files: string[] | ((prev: string[]) => string[])) => void;
  setIsFilesReady: (ready: boolean) => void;
  setIsActiveFileReady: (ready: boolean) => void;
  setVcsStatus: (status: Record<string, string>) => void;
  setProjectPath: (path: string) => void;

  // High-level Actions
  syncFiles: (forcedPath?: string) => Promise<void>;
  loadContent: (fileId: string, options?: { forceReload?: boolean }) => Promise<void>;
  updateFileContent: (fileId: string, content: string) => void;
  applyExternalOrAiFileChange: (filePath: string, content: string, options?: { openInEditor?: boolean; modifiedMs?: number | null }) => void;
  saveFile: (fileId?: string) => Promise<boolean>;
  saveAllDirty: () => Promise<void>;
  closeFile: (fileId: string) => void;
  createFile: (fileName?: string) => Promise<string | undefined>;
  createFileAt: (parentPath: string, fileName: string, content?: string) => Promise<string>;
  createFolderAt: (parentPath: string, folderName: string) => Promise<string>;
  renamePath: (oldPath: string, newName: string, targetParentPath?: string) => Promise<string>;
  deleteFile: (fileId: string) => Promise<void>;
  purgeDeletedProjectState: (projectPath: string, projectId?: string) => void;
  refreshVcsStatus: () => Promise<void>;
  handleImportFile: () => Promise<void>;
  handleOpenVirtualBrowser: (url: string) => void;
  handleCreateProject: (name: string, boardName?: string, boardFQBN?: string) => Promise<void>;
  addExternalFile: (path: string, content: string) => void;
  handleSaveAs: (newName: string) => Promise<boolean>;
}

export interface CachedProjectWorkspace {
  files: Record<string, SketchFile>;
  fileTree: FileNode[];
  activeFile: string;
  openedFiles: string[];
}

export interface PersistedWorkspaceBootCache {
  projectPath: string;
  activeFile: string;
  openedFiles: string[];
  fileTree: FileNode[];
  files: Record<string, SketchFile>;
  projects?: Record<string, CachedProjectWorkspace>;
}
