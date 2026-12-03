import { SketchFile } from '../../types';
import { normalizePath } from '../../utils/pathUtils';
import { MAX_OPEN_FILES_CAP } from './fileStoreTypes';

export const prewarmMonacoModel = (filePath: string, content: string = '', languageId?: string) => {
  if (typeof window !== 'undefined') {
    import('../../config/monacoConfig').then(m => m.prewarmMonacoModel(filePath, content, languageId)).catch(() => {});
  }
};

export const ts = () => {
  const now = new Date();
  return `${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, '0')}`;
};

export const VIRTUAL_TAB_IDS: Record<string, Pick<SketchFile, 'name' | 'content' | 'language'>> = {
  'browser://new-tab': { name: 'Arc Browser', content: 'https://www.google.com', language: 'browser' as any },
  '__datasheet_search__': { name: 'Data Vault', content: '', language: 'datasheet' as any },
  '__block_diagram__': { name: 'Block Diagram', content: '', language: 'block_diagram' as any },
};

export const isVirtualTab = (id: string): boolean => {
  if (!id) return false;
  return (
    id in VIRTUAL_TAB_IDS ||
    id.startsWith('git-diff:') ||
    id.startsWith('browser://') ||
    id.includes('browser://') ||
    id.startsWith('browser:') ||
    id.includes('browser:')
  );
};

export const isExternalOrVirtualTab = (id: string): boolean => {
  if (!id) return false;
  if (isVirtualTab(id)) return true;
  const lower = id.toLowerCase();
  return (
    lower.endsWith('.pdf') ||
    lower.includes('.pdf#') ||
    lower.endsWith('.kicad_pro') ||
    lower.endsWith('.kicad_sch') ||
    lower.endsWith('.kicad_pcb') ||
    lower.includes('/.arc/') ||
    lower.includes('\\.arc\\')
  );
};

export const buildVirtualTabEntry = (id: string): SketchFile => {
  if (id.startsWith('git-diff:')) {
    const isAll = id === 'git-diff:all';
    const filename = isAll ? 'All Changes' : id.replace('git-diff:', '').split('/').pop() || 'diff';
    return {
      id,
      path: id,
      parentId: '',
      updatedAt: Date.now(),
      isLoaded: true,
      name: isAll ? `Diff: All Changes` : `Diff: ${filename}`,
      content: '',
      language: 'diff' as any,
    };
  }

  return {
    id,
    path: id,
    parentId: '',
    updatedAt: Date.now(),
    isLoaded: true,
    ...(VIRTUAL_TAB_IDS[id] || { name: id.split('/').pop() || id, content: '', language: 'text' as any }),
  };
};

export const isHotReloadableFile = (value: string): boolean => {
  const lower = value.toLowerCase();
  return lower.endsWith('.ino') || lower.endsWith('.cpp') || lower.endsWith('.h') || lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.md');
};

export const joinPath = (parentPath: string, childName: string): string => {
  const trimmedParent = parentPath.replace(/[\\/]+$/, '').replace(/\\/g, '/');
  if (!trimmedParent) return childName.replace(/\\/g, '/');
  return `${trimmedParent}/${childName.replace(/\\/g, '/')}`;
};

export const inferLanguageFromFilename = (fileName: string): any => {
  const lowerName = (fileName || '').toLowerCase();
  if (lowerName.endsWith('.ino') || lowerName.endsWith('.cpp') || lowerName.endsWith('.h') || lowerName.endsWith('.c')) return 'cpp';
  if (lowerName.endsWith('.json')) return 'json';
  if (lowerName.endsWith('.md') || lowerName.endsWith('.markdown')) return 'markdown';
  if (lowerName.endsWith('.pdf')) return 'pdf';
  if (lowerName.endsWith('.docx') || lowerName.endsWith('.doc')) return 'docx';
  if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) return 'xlsx';
  if (lowerName.endsWith('.pptx') || lowerName.endsWith('.ppt')) return 'pptx';
  if (lowerName.endsWith('.kicad_sch') || lowerName.endsWith('.sch') || lowerName.endsWith('.kicad_pcb') || lowerName.endsWith('.pcb')) return 'schematic';
  if (lowerName.endsWith('.html') || lowerName.endsWith('.htm')) return 'html';
  return 'text';
};

/**
 * Enforces maximum tab limit (15 files at max).
 * When opened files exceed 15, gracefully closes the earliest opened file (FIFO).
 * Preserves the activeFile and avoids evicting files with unsaved changes.
 */
export function capOpenedFiles(
  opened: string[],
  activeFile?: string,
  dirtyFiles?: Set<string>,
  filesState?: Record<string, SketchFile>
): string[] {
  if (!Array.isArray(opened) || opened.length <= MAX_OPEN_FILES_CAP) {
    return opened || [];
  }
  const result = [...opened];
  const normActive = activeFile ? normalizePath(activeFile) : '';

  while (result.length > MAX_OPEN_FILES_CAP) {
    let evictIndex = result.findIndex(f => {
      const norm = normalizePath(f);
      if (norm === normActive) return false;
      if (dirtyFiles && dirtyFiles.has(norm)) return false;
      return true;
    });

    if (evictIndex === -1) {
      evictIndex = result.findIndex(f => normalizePath(f) !== normActive);
    }

    if (evictIndex === -1) {
      evictIndex = 0;
    }

    const [evictedPath] = result.splice(evictIndex, 1);
    if (evictedPath && filesState) {
      const entry = filesState[evictedPath];
      if (entry && !isVirtualTab(evictedPath) && (entry.binaryContent || (entry.content && entry.content.length > 65536))) {
        entry.content = '';
        entry.binaryContent = undefined;
        entry.isLoaded = false;
      }
    }
  }
  return result;
}

export const pickPreferredStartupFile = (fileMap: Record<string, SketchFile>): string | null => {
  const fileIds = Object.keys(fileMap);
  if (fileIds.length === 0) return null;
  const nonProjectFiles = fileIds.filter((id) => fileMap[id].name !== 'project.json');
  if (nonProjectFiles.length === 0) return null;

  const rootIno = nonProjectFiles.find((id) => {
    const normalized = normalizePath(id).toLowerCase();
    const segments = normalized.split('/').filter(Boolean);
    return segments.length >= 2 && segments[segments.length - 1].endsWith('.ino') && !normalized.includes('/modules/') && !normalized.includes('/tests/') && !normalized.includes('/others/');
  });
  if (rootIno) return rootIno;

  const anyIno = nonProjectFiles.find((id) => normalizePath(id).toLowerCase().endsWith('.ino'));
  if (anyIno) return anyIno;

  const preferredTextFile = nonProjectFiles.find((id) => {
    const normalized = normalizePath(id).toLowerCase();
    return normalized.endsWith('.md') || normalized.endsWith('.cpp') || normalized.endsWith('.h') || normalized.endsWith('.c') || normalized.endsWith('.json') || normalized.endsWith('.txt');
  });
  if (preferredTextFile) return preferredTextFile;

  return nonProjectFiles[0] || null;
};
