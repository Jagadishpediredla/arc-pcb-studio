import { localADK } from '../../../local_adk';
import {
  safeInvoke,
  resolveWorkspacePath,
  requireArg,
  parseIntegerArg,
  toMessage
} from '../toolExecutorContext';
import {
  isBlockedReadPath,
  findFuzzyPathSuggestion,
  shouldIgnorePath,
  formatListDirResponse,
  normalizeSearchFileType,
  normalizeSearchOutputMode,
  normalizeSearchHeadLimit,
  normalizeSearchOffset,
  formatSearchResponse,
  LIST_DIR_MAX_ENTRIES
} from '../fileToolHelpers';

const FILE_SEARCH_TREE_TOOLS = new Set([
  'list_dir',
  'explore_codebase',
  'search',
  'grep_search',
  'get_file_outline',
  'code_intel_search_symbols',
  'inspect_file_tree',
  'os_search_files',
  'os_zip',
  'os_unzip'
]);

export function canHandleFileSearchTreeTool(toolName: string): boolean {
  return FILE_SEARCH_TREE_TOOLS.has(toolName);
}

export async function handleFileSearchTreeTool(toolName: string, args: any): Promise<string> {
  switch (toolName) {
    case 'list_dir': {
      const requestedPath = requireArg(args, 'directory_path', 'dir_path', 'path', 'dir', 'folder', 'target_path', 'directory') || '.';
      const resolvedPath = await resolveWorkspacePath(requestedPath, { checkVaultFallback: false });
      if (!resolvedPath) return "Error: list_dir requires directory_path.";
      if (isBlockedReadPath(resolvedPath)) {
        return `Error: list_dir cannot access special device path '${requestedPath || resolvedPath}'.`;
      }

      const recursive = Boolean(args?.recursive ?? args?.deep ?? false);
      let maxDepth = 1;
      if (recursive) {
        maxDepth = 5;
      }
      const depthVal = parseIntegerArg(args, 'depth', 'max_depth', 'maxDepth');
      if (depthVal !== null && depthVal > 0) {
        maxDepth = depthVal;
      }

      let allEntries: any[] = [];
      try {
        const [files, metaEntries] = await Promise.all([
          safeInvoke<any[]>("list_files_parallel", {
            path: resolvedPath,
            maxDepth,
            max_depth: maxDepth,
          }),
          maxDepth === 1
            ? safeInvoke<Array<{ name: string; modifiedAt?: number }>>("list_directory", { path: resolvedPath }).catch(() => [])
            : Promise.resolve([]),
        ]);
        const mtimeMap = new Map<string, number>();
        if (Array.isArray(metaEntries)) {
          for (const m of metaEntries) {
            if (m?.name && typeof m.modifiedAt === "number" && m.modifiedAt > 0) {
              mtimeMap.set(m.name.toLowerCase(), m.modifiedAt);
            }
          }
        }
        allEntries = (Array.isArray(files) ? files : []).map((f: any) => {
          const mtime = f?.name ? mtimeMap.get(String(f.name).toLowerCase()) : undefined;
          return mtime ? { ...f, modifiedAt: mtime } : f;
        });
      } catch (invokeErr: any) {
        const errStr = String(invokeErr?.message || invokeErr || "");
        if (errStr.includes("not exist") || errStr.includes("cannot find")) {
          const suggestion = await findFuzzyPathSuggestion(resolvedPath, requestedPath, true);
          return `Error: Directory '${requestedPath || resolvedPath}' not found.${suggestion}`;
        }
        if (errStr.includes("is a file") || errStr.includes("not a directory")) {
          return `Error: Path '${requestedPath || resolvedPath}' is a file, not a directory. [SUGGESTION]: Use read_file(path: '${requestedPath}') to inspect its contents.`;
        }
        return `Error: list_dir failed on '${requestedPath || resolvedPath}': ${errStr}`;
      }

      let filteredEntries = allEntries.filter(entry => !shouldIgnorePath(entry.name, entry.is_dir));

      const fileType = args?.file_type || args?.file_types || args?.extension || args?.ext;
      if (fileType && typeof fileType === 'string' && fileType.trim().length > 0) {
        const cleanType = fileType.trim().toLowerCase().replace(/^\./, '');
        if (cleanType !== 'all' && cleanType !== '*' && cleanType !== 'any') {
          filteredEntries = filteredEntries.filter(entry => {
            if (entry.is_dir) return false;
            const ext = (entry.extension || '').toLowerCase();
            if (cleanType === 'javascript' || cleanType === 'js') {
              return ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs';
            }
            if (cleanType === 'typescript' || cleanType === 'ts') {
              return ext === 'ts' || ext === 'tsx' || ext === 'mts' || ext === 'cts';
            }
            if (cleanType === 'python' || cleanType === 'py') {
              return ext === 'py';
            }
            if (cleanType === 'c++' || cleanType === 'cpp') {
              return ext === 'cpp' || ext === 'cc' || ext === 'cxx';
            }
            if (cleanType === 'markdown' || cleanType === 'md') {
              return ext === 'md' || ext === 'markdown';
            }
            if (cleanType === 'code') {
              return ['ino', 'cpp', 'c', 'h', 'hpp', 'ts', 'tsx', 'js', 'jsx', 'py', 'rs'].includes(ext);
            }
            if (cleanType === 'sketch') return ext === 'ino';
            if (cleanType === 'header') return ['h', 'hh', 'hpp', 'hxx'].includes(ext);
            if (cleanType === 'config') return ['json', 'jsonc', 'toml', 'ini', 'yaml', 'yml', 'cfg', 'conf'].includes(ext);
            return ext === cleanType;
          });
        }
      }
      
      if (recursive || maxDepth > 1) {
        filteredEntries = filteredEntries.map(entry => {
          if (entry.path && resolvedPath) {
            const normEntry = String(entry.path).replace(/\\/g, '/');
            const normBase = resolvedPath.replace(/\\/g, '/').replace(/\/+$/, '');
            if (normEntry.toLowerCase().startsWith(normBase.toLowerCase() + '/')) {
              return { ...entry, name: normEntry.slice(normBase.length + 1) };
            }
          }
          return entry;
        });
      }

      filteredEntries.sort((a, b) => {
        const dirDelta = Number(Boolean(b?.is_dir)) - Number(Boolean(a?.is_dir));
        if (dirDelta !== 0) return dirDelta;
        return String(a?.name || '').localeCompare(String(b?.name || ''), undefined, { sensitivity: 'base' });
      });
      
      const offsetVal = parseIntegerArg(args, 'offset');
      const offset = offsetVal !== null && offsetVal > 0 ? offsetVal : 1;
      const limitVal = parseIntegerArg(args, 'limit');
      const limit = limitVal !== null && limitVal > 0 ? Math.min(limitVal, 200) : LIST_DIR_MAX_ENTRIES;

      const startIndex = offset - 1;
      const endIndex = Math.min(filteredEntries.length, startIndex + limit);
      const limitedEntries = filteredEntries.slice(startIndex, endIndex);
      const truncated = filteredEntries.length > endIndex || offset > 1;

      if (args?.json || args?.output_format === 'json') {
        return JSON.stringify({
          entries: limitedEntries.map(e => ({
            name: e.name,
            size: e.size,
            is_dir: e.is_dir,
            extension: e.extension || '',
            ...(typeof e.modifiedAt === 'number' ? { mtime_ms: e.modifiedAt, modified_at: new Date(e.modifiedAt).toISOString() } : {})
          })),
          total_entries: filteredEntries.length,
          offset,
          limit,
          truncated
        }, null, 2);
      }
      
      return formatListDirResponse(requestedPath, filteredEntries.length, limitedEntries, truncated, offset, limit);
    }

    case 'explore_codebase':
    case 'search':
    case 'grep_search': {
      const rawQuery = requireArg(args, 'query', 'pattern', 'search', 'text');
      if (!rawQuery) {
        return "Error: explore_codebase requires a non-empty query.";
      }

      const targetDir = requireArg(args, 'dir_path', 'directory_path', 'path', 'target_path', 'dir', 'folder') || '.';
      const resolvedPath = await resolveWorkspacePath(targetDir);
      if (!resolvedPath) {
        return "Error: explore_codebase could not resolve the target path.";
      }
      if (isBlockedReadPath(resolvedPath)) {
        return `Error: explore_codebase cannot search special device path '${resolvedPath}'.`;
      }

      const result = await localADK.searchCodebase({
        path: resolvedPath,
        query: rawQuery,
        case_insensitive: Boolean(
          args?.case_insensitive === true ||
          args?.case_insensitive === 'true' ||
          args?.caseInsensitive === true ||
          args?.caseInsensitive === 'true' ||
          args?.ignore_case === true ||
          args?.ignore_case === 'true' ||
          args?.ignoreCase === true ||
          args?.ignoreCase === 'true' ||
          args?.case_sensitive === false ||
          args?.case_sensitive === 'false' ||
          args?.caseSensitive === false ||
          args?.caseSensitive === 'false'
        ),
        file_type: normalizeSearchFileType(args) || undefined,
        output_mode: normalizeSearchOutputMode(args),
        head_limit: normalizeSearchHeadLimit(args),
        offset: normalizeSearchOffset(args),
      });

      if (!result) {
        return `Error: explore_codebase failed to execute search for '${rawQuery}'.`;
      }

      if (args?.json || args?.output_format === 'json') {
        return JSON.stringify(result, null, 2);
      }

      return formatSearchResponse(result, targetDir);
    }

    case 'get_file_outline': {
      const requestedPath = requireArg(args, "path", "file_path", "filePath", "target_path", "file");
      if (!requestedPath) return "Error: get_file_outline requires 'path'.";
      const resolvedPath = await resolveWorkspacePath(requestedPath);
      if (!resolvedPath) return `Error: get_file_outline could not resolve path '${requestedPath}'.`;

      const metadata = await localADK.getFileReadMetadata(resolvedPath);
      if (metadata && !metadata.exists) {
        const suggestion = await findFuzzyPathSuggestion(resolvedPath, requestedPath, false);
        return `Error: File '${requestedPath}' not found.${suggestion}`;
      }
      if (metadata?.is_dir) {
        return `Error: Path '${requestedPath}' is a directory. get_file_outline requires a file. [SUGGESTION]: Use list_dir(path: '${requestedPath}') to browse directory contents.`;
      }
      try {
        return await safeInvoke<string>("get_file_outline", {
          path: resolvedPath,
        });
      } catch (e: any) {
        return `Error: get_file_outline failed for '${requestedPath}': ${e?.message || e}`;
      }
    }

    case 'code_intel_search_symbols': {
      const query = requireArg(args, 'query', 'pattern', 'symbol', 'name');
      if (!query) return "Error: code_intel_search_symbols requires 'query'.";
      try {
        const symbols = await safeInvoke<any[]>("code_intel_search_symbols", { query });
        return JSON.stringify(symbols || [], null, 2);
      } catch (err: any) {
        return `Error: code_intel_search_symbols failed: ${err?.message || err}`;
      }
    }

    case 'inspect_file_tree': {
      const requestedPath = requireArg(args, 'directory_path', 'dir_path', 'path') || '.';
      const resolvedPath = await resolveWorkspacePath(requestedPath);
      if (!resolvedPath || isBlockedReadPath(resolvedPath)) {
        return `Error: inspect_file_tree cannot access '${requestedPath}'.`;
      }
      const tree = await localADK.listFilesRecursive(resolvedPath);
      if (!tree?.path) return `Error: inspect_file_tree could not read '${requestedPath}'.`;
      return JSON.stringify(tree, null, 2);
    }

    case 'os_search_files': {
      const pattern = String(args?.pattern || args?.query || '').trim();
      if (!pattern) return 'Error: os_search_files requires pattern.';
      return await handleFileSearchTreeTool('explore_codebase', {
        ...args,
        query: pattern,
        dir_path: requireArg(args, 'dir_path', 'directory_path', 'path') || '.',
        case_insensitive: true
      });
    }

    case 'os_zip': {
      if (!args?.sourcePath || !args?.outputPath) {
        return 'Error: os_zip requires sourcePath and outputPath.';
      }
      const resolvedSource = await resolveWorkspacePath(args.sourcePath);
      const resolvedOutput = await resolveWorkspacePath(args.outputPath);
      const zipSuccess = await localADK.osZip(
        resolvedSource,
        resolvedOutput,
      );
      return toMessage(
        zipSuccess,
        `Successfully zipped ${args.sourcePath} to ${args.outputPath}`,
        `Failed to zip ${args.sourcePath}`,
      );
    }

    case 'os_unzip': {
      if (!args?.zipPath || !args?.outputDir) {
        return 'Error: os_unzip requires zipPath and outputDir.';
      }
      const resolvedZip = await resolveWorkspacePath(args.zipPath);
      const resolvedOutDir = await resolveWorkspacePath(args.outputDir);
      const unzipSuccess = await localADK.osUnzip(
        resolvedZip,
        resolvedOutDir,
      );
      return toMessage(
        unzipSuccess,
        `Successfully unzipped ${args.zipPath} to ${args.outputDir}`,
        `Failed to unzip ${args.zipPath}`,
      );
    }

    default:
      return `Error: Unknown file search/tree tool '${toolName}'.`;
  }
}
