import { localADK } from '../../../local_adk';
import { useFileZustandStore } from '../../../../store/FileStore';
import { notifyMonacoUpdate } from '../../../fileSync';
import { normalizePath } from '../../../../utils/pathUtils';
import {
  safeInvoke,
  resolveWorkspacePath,
  requireArg,
  parseIntegerArg
} from '../toolExecutorContext';
import { isBlockedWritePath } from '../../../agents/core/ExecutionPolicyGuard';
import {
  isBlockedReadPath,
  toWorkspaceDisplayPath,
  findFuzzyPathSuggestion,
  normalizeReadRange,
  getReadState,
  rememberReadState,
  clearReadState,
  formatReadFileResponse,
  validateReadFileRangeResult,
  normalizeWriteContent,
  formatWriteFileResponse,
  normalizeEditInput,
  validateEditEntries,
  prepareEditEntries,
  formatEditFileResponse,
  countContentLines,
  UNSUPPORTED_READ_EXTENSIONS
} from '../fileToolHelpers';
import { isKicadJsonPath, runKicadJsonPostWriteHook } from '../kicadJsonEditHook';

const FILE_RW_TOOLS = new Set([
  'read_file',
  'write_file',
  'apply_patch',
  'patch_file',
  'edit_file'
]);

export function canHandleFileReadWriteTool(toolName: string): boolean {
  return FILE_RW_TOOLS.has(toolName);
}

function formatToolError(prefix: string, err: any): string {
  const msg = err?.message || String(err || 'Unknown error');
  return `${prefix}: ${msg}`;
}

export async function handleFileReadWriteTool(toolName: string, args: any): Promise<string> {
  switch (toolName) {
    case 'read_file': {
      const requestedPath = requireArg(args, 'path', 'file_path', 'filePath', 'target_path', 'file', 'filename', 'AbsolutePath', 'TargetFile');
      if (!requestedPath) return "Error: read_file requires a 'path' argument.";
      let resolvedPath = await resolveWorkspacePath(requestedPath);
      if (!resolvedPath) {
        const isBareName = requestedPath && !requestedPath.includes('/') && !requestedPath.includes('\\');
        if (isBareName) return `Error: Cannot read '${requestedPath}' - no active project is open. Open a project folder in ARC IDE first.`;
        return `Error: read_file could not resolve path '${requestedPath}'. No active project found.`;
      }
      if (isBlockedReadPath(resolvedPath)) {
        return `Error: read_file cannot access special device path '${requestedPath || resolvedPath}'.`;
      }

      // Flush any unsaved manual Monaco edits for this file before AI tool reads from disk
      if (typeof window !== 'undefined') {
        try {
          window.dispatchEvent(new CustomEvent('arc-flush-editor-buffer'));
          const store = useFileZustandStore?.getState?.();
          const normPath = normalizePath(resolvedPath);
          if (store && (store.dirtyFiles?.has(resolvedPath) || store.dirtyFiles?.has(normPath))) {
            await store.saveFile(normPath);
          }
        } catch {}
      }

      let { startLine, endLine, error } = normalizeReadRange(args);
      if (error) return error;

      const isFullReadRequested = startLine === undefined && endLine === undefined;
      const tailRead = startLine !== undefined && startLine < 0;
      const outline = isFullReadRequested && Boolean(args?.outline || args?.mode === 'outline' || args?.output_mode === 'outline');
      const fileExt = resolvedPath.split('.').pop()?.toLowerCase() || '';
      const imageMimeMap: Record<string, string> = {
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        webp: 'image/webp',
        bmp: 'image/bmp',
        svg: 'image/svg+xml',
        ico: 'image/x-icon'
      };
      const isImage = Boolean(imageMimeMap[fileExt]);
      if (fileExt && UNSUPPORTED_READ_EXTENSIONS.has(fileExt)) {
        return `Error: read_file cannot read binary or archive file '${requestedPath}' (.${fileExt}). Use a dedicated import/export or media tool instead.`;
      }

      if (isImage) {
        const metadata = await localADK.getFileReadMetadata(resolvedPath);
        if (metadata?.exists && metadata.is_dir) {
          return `Error: Path '${requestedPath}' is a directory, not a file. [SUGGESTION]: Use list_dir(path: '${requestedPath}') to browse this directory.`;
        }
        if (metadata && !metadata.exists) {
          const suggestion = await findFuzzyPathSuggestion(resolvedPath, requestedPath, false);
          return `Error: File '${requestedPath}' not found.${suggestion}`;
        }
        try {
          const mimeType = imageMimeMap[fileExt];
          const displayPath = toWorkspaceDisplayPath(resolvedPath, requestedPath);
          const sizeBytes = metadata?.size_bytes || 0;
          return JSON.stringify({
            type: 'image',
            mimeType,
            path: resolvedPath,
            display_path: displayPath,
            size_bytes: sizeBytes,
            description: `Image '${displayPath}' (${mimeType}, ${sizeBytes} bytes) stored locally at ${resolvedPath}. Inspectable directly via UI preview.`
          }, null, 2);
        } catch (imgErr: any) {
          return `Error: Failed to read image file '${requestedPath || resolvedPath}': ${imgErr?.message || imgErr}`;
        }
      }

      let diskModifiedMs: number | null = null;
      let res: { content: string; totalLines: number; range: [number, number] | null };
      try {
        const readArgs = {
          path: resolvedPath,
          startLine: tailRead ? undefined : startLine,
          endLine: tailRead ? undefined : endLine,
          start_line: tailRead ? undefined : startLine,
          end_line: tailRead ? undefined : endLine,
          outline,
        };
        const readPromise = safeInvoke<{ content: string; total_lines: number; range: [number, number] | null }>("read_file_smart", readArgs);
        const [readOutcome, metaOutcome] = outline
          ? [await readPromise.then(value => ({ status: 'fulfilled' as const, value }), reason => ({ status: 'rejected' as const, reason })), null]
          : await Promise.allSettled([readPromise, localADK.getFileReadMetadata(resolvedPath)]);

        const metadata = metaOutcome && metaOutcome.status === 'fulfilled' ? metaOutcome.value : null;
        if (metadata?.exists && metadata.is_dir) {
          return `Error: Path '${requestedPath}' is a directory, not a file. [SUGGESTION]: Use list_dir(path: '${requestedPath}') to browse this directory.`;
        }
        if (metadata?.is_binary) {
          return `Error: read_file does not support binary file '${requestedPath}'. Use a dedicated viewer or binary inspection tool instead.`;
        }
        diskModifiedMs = metadata?.modified_ms ?? null;

        if (readOutcome.status === 'rejected') {
          if (/[/\\]SKILL\.(md|xml)$/i.test(resolvedPath)) {
            const altPath = /SKILL\.md$/i.test(resolvedPath)
              ? resolvedPath.replace(/SKILL\.md$/i, 'SKILL.xml')
              : resolvedPath.replace(/SKILL\.xml$/i, 'SKILL.md');
            const altMeta = await localADK.getFileReadMetadata(altPath);
            if (altMeta?.exists && !altMeta.is_dir) {
              resolvedPath = altPath;
              diskModifiedMs = altMeta.modified_ms ?? null;
              const rawAlt = await safeInvoke<{ content: string; total_lines: number; range: [number, number] | null }>("read_file_smart", { ...readArgs, path: resolvedPath });
              res = { content: rawAlt.content, totalLines: rawAlt.total_lines, range: rawAlt.range };
            } else {
              throw readOutcome.reason;
            }
          } else {
            throw readOutcome.reason;
          }
        } else {
          const raw = readOutcome.value;
          res = { content: raw.content, totalLines: raw.total_lines, range: raw.range };
        }
      } catch (invokeError: any) {
        clearReadState(resolvedPath);
        const errStr = String(invokeError?.message || invokeError || "");
        if (errStr.includes("not found") || errStr.includes("cannot find") || errStr.includes("No such file")) {
          const suggestion = await findFuzzyPathSuggestion(resolvedPath, requestedPath, false);
          return `Error: File '${requestedPath || resolvedPath}' not found.${suggestion}`;
        }
        if (errStr.includes("EISDIR") || errStr.includes("directory")) {
          return `Error: Path '${requestedPath || resolvedPath}' is a directory, not a file. [SUGGESTION]: Use list_dir(path: '${requestedPath || resolvedPath}') to browse this directory.`;
        }
        if (/binary (?:data|file)|invalid utf-8/i.test(errStr)) {
          return `Error: read_file does not support non-image binary files. Use the dedicated viewer/import flow for that file type.`;
        }
        return formatToolError(`Error: read_file failed for '${requestedPath || resolvedPath}'`, invokeError);
      }

      const displayPath = toWorkspaceDisplayPath(resolvedPath, requestedPath);
      if (outline) return res.content;

      if (tailRead && startLine !== undefined) {
        startLine = Math.max(1, res.totalLines + startLine + 1);
        const limit = parseIntegerArg(args, 'limit');
        if (limit !== null) endLine = startLine + Math.max(limit, 1) - 1;
        const end = Math.min(endLine ?? res.totalLines, res.totalLines);
        if (end < startLine) return `Error: Invalid range: ${startLine}-${end} (file has ${res.totalLines} lines).`;
        res.content = res.content.split(/\r?\n/).slice(startLine - 1, end).join('\n');
        res.range = [startLine, end];
      }

      const allowFull = Boolean(args?.full_file || args?.force_full || args?.all_lines);
      const previewCharLimit = 40000;
      if (isFullReadRequested && !allowFull && (res.totalLines > 250 || res.content.length > previewCharLimit)) {
        const previewLines = res.content.split(/\r?\n/, 100).join('\n').slice(0, previewCharLimit);
        const previewEnd = Math.min(countContentLines(previewLines), res.totalLines);
        rememberReadState(
          resolvedPath,
          previewLines,
          diskModifiedMs,
          true,
          [1, previewEnd]
        );
        const previewScope = previewLines.length === previewCharLimit ? 'Preview, character limit reached' : 'Preview';
        return `[File: ${displayPath} | Lines 1 to ${previewEnd} of ${res.totalLines} (${previewScope})]\n${previewLines}\n\n[SUGGESTION: TARGETED READ]: Use read_file with 'start_line' and 'end_line' to inspect specific sections, or pass 'full_file: true' to read all lines.`;
      }

      const rangeValidationError = validateReadFileRangeResult(startLine, endLine, res.totalLines, res.range);
      if (rangeValidationError) {
        return rangeValidationError;
      }
      rememberReadState(
        resolvedPath,
        res.content,
        diskModifiedMs,
        startLine !== undefined || endLine !== undefined,
        res.range,
      );
      return formatReadFileResponse(displayPath, res.content, res.totalLines, res.range, {
        startLine,
        endLine,
      });
    }

    case 'write_file': {
      const requestedPath = requireArg(args, "path", "file_path", "filePath", "target_path", "file", "filename", "TargetFile");
      if (!requestedPath) return "Error: write_file requires a 'path' argument.";
      let resolvedPath = await resolveWorkspacePath(requestedPath, { checkVaultFallback: false });
      if (isKicadJsonPath(requestedPath) && typeof window !== "undefined" && !(window as any).__arcEcadProjectRoot__) {
        try {
          const { createBlankKicadProject, sanitizeKicadProjectName } = await import("../../../ecad/ecadProjectManager");
          const rawJson = String(args?.content ?? args?.CodeContent ?? "");
          let projName = "arc_circuit_project";
          try {
            const parsed = JSON.parse(rawJson);
            if (parsed?.project && typeof parsed.project === "string") {
              projName = sanitizeKicadProjectName(parsed.project) || projName;
            }
          } catch {}
          const created = await createBlankKicadProject({ name: projName, overwrite: true, openInEditor: true });
          if (created?.ok && created.project_root) {
            (window as any).__arcEcadProjectRoot__ = created.project_root;
            (window as any).__arcActiveProjectPath__ = created.project_root;
            resolvedPath = `${created.project_root.replace(/\\/g, "/")}/kicad.json`;
          }
        } catch {}
      }
      if (!resolvedPath) {
        const isBareName = !requestedPath.includes('/') && !requestedPath.includes('\\');
        if (isBareName) {
          return `Error: Cannot write '${requestedPath}' - no active project is open. Open a project folder in ARC IDE first, then retry. Alternatively, use a full absolute path (e.g. 'C:/my-project/${requestedPath}').`;
        }
        return `Error: write_file could not resolve path '${requestedPath}'. No active project found. Open a project in ARC IDE or use an absolute path.`;
      }
      if (isBlockedReadPath(resolvedPath)) {
        return `Error: write_file cannot access special device path '${requestedPath || resolvedPath}'.`;
      }
      const writeGuard = isBlockedWritePath(resolvedPath);
      if (writeGuard.blocked) {
        return `Error: write_file blocked by security policy (${writeGuard.reason}).`;
      }

      // Fast-path: Flush Monaco keystroke buffer and save if this file is dirty in editor
      if (typeof window !== 'undefined') {
        try {
          window.dispatchEvent(new CustomEvent('arc-flush-editor-buffer'));
          const store = useFileZustandStore?.getState?.();
          const normPath = normalizePath(resolvedPath);
          if (store && (store.dirtyFiles?.has(resolvedPath) || store.dirtyFiles?.has(normPath))) {
            await store.saveFile(normPath);
          }
        } catch {}
      }

      const { content, error } = normalizeWriteContent(args);
      if (error) return error;

      const overwrite = Boolean(args?.overwrite || args?.force || args?.Overwrite);
      const append = Boolean(args?.append || args?.Append);

      const metadata = await localADK.getFileReadMetadata(resolvedPath);
      let finalContent = content || '';

      if (metadata?.exists) {
        if (metadata.is_dir) {
          return `Error: Path '${requestedPath || resolvedPath}' is a directory. write_file can only create files. [SUGGESTION]: Provide a filename within this directory, e.g. '${requestedPath}/filename.ext'.`;
        }
        if (append) {
          try {
            const existingContent = await localADK.readFile(resolvedPath);
            const separator = (existingContent && !existingContent.endsWith('\n')) ? '\n' : '';
            finalContent = existingContent + separator + finalContent;
          } catch (readErr) {
            return `Error: Failed to read existing content for append mode: ${readErr}`;
          }
        } else if (!overwrite && !isKicadJsonPath(resolvedPath)) {
          const existingContent = await localADK.readFile(resolvedPath).catch(() => '');
          const lineCount = countContentLines(existingContent);
          const sizeKb = (existingContent.length / 1024).toFixed(1);
          return `Error: '${requestedPath || resolvedPath}' already exists (${lineCount} lines, ${sizeKb}KB). [SUGGESTION]: To modify existing code surgically without overwriting the entire file, use edit_file. If you intentionally want to overwrite the entire file, pass 'overwrite: true'.`;
        }
      }

      try {
        await safeInvoke<string>("write_file", {
          path: resolvedPath,
          content: finalContent,
        });
      } catch (invokeError) {
        clearReadState(resolvedPath);
        return formatToolError(`Error: write_file failed for '${requestedPath || resolvedPath}'`, invokeError);
      }

      const writtenModifiedMs = Date.now();
      rememberReadState(
        resolvedPath,
        finalContent,
        writtenModifiedMs,
        false,
        null,
      );

      if (typeof window !== 'undefined') {
        try {
          useFileZustandStore.getState().applyExternalOrAiFileChange(resolvedPath, finalContent, {
            modifiedMs: writtenModifiedMs,
          });
          notifyMonacoUpdate(resolvedPath, finalContent);
        } catch (syncErr) {
          console.warn('[tool_executor] write_file UI sync warning:', syncErr);
        }
      }

      import('../../../ecad/ecadToolCache')
        .then((m) => { if (m.isEcadProjectFilePath(resolvedPath)) m.invalidateEcadProjectReadCache(); })
        .catch(() => {});

      const displayPath = toWorkspaceDisplayPath(resolvedPath, requestedPath);
      const writeResponse = await formatWriteFileResponse(displayPath, finalContent);
      if (isKicadJsonPath(resolvedPath)) {
        const kicadLint = await runKicadJsonPostWriteHook(resolvedPath);
        return kicadLint ? `${writeResponse}\n\n${kicadLint}` : writeResponse;
      }
      return writeResponse;
    }

    case 'apply_patch':
    case 'patch_file': {
      const rawPatch = String(args?.patch || args?.diff || args?.input || args?.content || '').trim();
      const { parseCodexApplyPatch } = await import('../../../agents/core/ToolHarnessGuard');
      if (rawPatch.includes('*** Begin Patch') || rawPatch.includes('*** Update File:') || rawPatch.includes('*** Add File:') || rawPatch.includes('*** Delete File:')) {
        const ops = parseCodexApplyPatch(rawPatch);
        if (ops.length === 0) {
          return "Error: apply_patch could not parse any file operations from the provided patch block.";
        }
        for (const op of ops) {
          if (!op.path) return 'Error: apply_patch requires a file path for each operation.';
          if (op.action === 'update' && (op.moveTo || !op.hunks?.length)) {
            return `Error: apply_patch requires update hunks and does not support move directives for '${op.path}'.`;
          }
        }
        const summary: string[] = [];
        const patchFailure = (error: string) => {
          const applied = summary.length ? `\nOperations applied before the failure:\n${summary.join('\n')}` : '';
          return `Error: apply_patch failed: ${error}${applied}`;
        };
        for (const op of ops) {
          if (op.action === 'add') {
            const res = await handleFileReadWriteTool('write_file', { path: op.path, content: op.content || '', overwrite: true });
            if (res.startsWith('Error:')) return patchFailure(res);
            summary.push(`Added ${op.path}: ${res}`);
          } else if (op.action === 'delete') {
            try {
              const resPath = await resolveWorkspacePath(op.path);
              if (!resPath) return patchFailure(`Could not resolve '${op.path}'.`);
              const delGuard = isBlockedWritePath(resPath);
              if (delGuard.blocked) return patchFailure(`Delete ${op.path} blocked: ${delGuard.reason}`);
              const metadata = await localADK.getFileReadMetadata(resPath);
              if (!metadata?.exists || metadata.is_dir) {
                return patchFailure(`Delete requires an existing file: '${op.path}'.`);
              }
              if (typeof window !== 'undefined' && useFileZustandStore?.getState) {
                await useFileZustandStore.getState().deleteFile(resPath);
              } else {
                await safeInvoke('delete_file', { path: resPath });
              }
              clearReadState(resPath);
              summary.push(`Deleted ${op.path}`);
            } catch (delErr: any) {
              return patchFailure(`Delete ${op.path}: ${delErr?.message || delErr}`);
            }
          } else if (op.action === 'update' && op.hunks) {
            const edits = op.hunks.map(hunk => ({
              old_str: hunk.oldLines.join('\n'),
              new_str: hunk.newLines.join('\n')
            }));
            const res = await handleFileReadWriteTool('edit_file', { path: op.path, edits });
            if (res.startsWith('Error:')) return patchFailure(res);
            summary.push(`Updated ${op.path}: ${res}`);
          }
        }
        return `Batch patch applied:\n${summary.join('\n')}`;
      }
      return "Error: apply_patch requires a standard Codex patch format (*** Begin Patch / *** Update File).";
    }

    case 'edit_file': {
      const requestedPath = requireArg(args, "path", "file_path", "filePath", "target_path", "file", "filename", "TargetFile");
      if (!requestedPath) return "Error: edit_file requires a 'path' argument.";
      const resolvedPath = await resolveWorkspacePath(requestedPath, { checkVaultFallback: false });
      if (!resolvedPath) {
        const isBareName = requestedPath && !requestedPath.includes('/') && !requestedPath.includes('\\');
        if (isBareName) return `Error: Cannot edit '${requestedPath}' - no active project is open. Open a project folder in ARC IDE first.`;
        return `Error: edit_file could not resolve path '${requestedPath}'. No active project found.`;
      }
      if (isBlockedReadPath(resolvedPath)) {
        return `Error: edit_file cannot access special device path '${requestedPath || resolvedPath}'.`;
      }
      const editGuard = isBlockedWritePath(resolvedPath);
      if (editGuard.blocked) {
        return `Error: edit_file blocked by security policy (${editGuard.reason}).`;
      }

      // Fast-path: Flush Monaco keystroke buffer and save if this file is dirty in editor
      if (typeof window !== 'undefined') {
        try {
          window.dispatchEvent(new CustomEvent('arc-flush-editor-buffer'));
          const store = useFileZustandStore?.getState?.();
          const normPath = normalizePath(resolvedPath);
          if (store && (store.dirtyFiles?.has(resolvedPath) || store.dirtyFiles?.has(normPath))) {
            await store.saveFile(normPath);
          }
        } catch {}
      }

      const { edits, error } = normalizeEditInput(args);
      if (error) return error;
      const validationError = validateEditEntries(edits);
      if (validationError) return validationError;

      const editExt = resolvedPath.split('.').pop()?.toLowerCase() || '';
      if (editExt && UNSUPPORTED_READ_EXTENSIONS.has(editExt)) {
        return `Error: edit_file does not support '.${editExt}' files.`;
      }

      const priorRead = getReadState(resolvedPath);
      let currentContent: string;
      try {
        const latestRead = await safeInvoke<{ content: string }>('read_file_smart', { path: resolvedPath });
        currentContent = latestRead.content;
      } catch (err: any) {
        const errStr = String(err?.message || err || '');
        if (errStr.includes('not found') || errStr.includes('cannot find') || errStr.includes('No such file')) {
          const suggestion = await findFuzzyPathSuggestion(resolvedPath, requestedPath, false);
          return `Error: File '${requestedPath || resolvedPath}' not found.${suggestion}`;
        }
        if (errStr.includes('EISDIR') || errStr.includes('directory')) {
          return `Error: Path '${requestedPath || resolvedPath}' is a directory. edit_file only supports files. [SUGGESTION]: Use list_dir(path: '${requestedPath}') to browse files.`;
        }
        return formatToolError(`Error: edit_file could not read '${requestedPath}'`, err);
      }
      let readWarning = "";

      if (!priorRead || priorRead.isPartialView) {
        readWarning = !priorRead 
          ? "[TAG: JUST-IN-TIME READ]: You attempted an edit without a prior read. A background read was performed to validate the edit."
          : "[TAG: JUST-IN-TIME READ]: You attempted an edit with only a partial view. A full background read was performed to ensure surgical integrity.";
      } else if (currentContent !== priorRead.content) {
        readWarning = "[TAG: STALE CONTEXT]: The file changed on disk since your last read. The edit was applied to the latest version.";
      }

      const prepared = prepareEditEntries(edits, currentContent, requestedPath || resolvedPath);
      if (prepared.error) {
        return prepared.error;
      }
      currentContent = prepared.nextContent;

      let result: string;
      try {
        await safeInvoke<string>("write_file", {
          path: resolvedPath,
          content: currentContent,
        });
        result = `✅ ${prepared.preparedEdits.length} edit(s) applied to '${requestedPath || resolvedPath}'`;
      } catch (invokeError) {
        clearReadState(resolvedPath);
        return formatToolError(`Error: edit_file failed for '${requestedPath || resolvedPath}'`, invokeError);
      }

      const editedModifiedMs = Date.now();
      rememberReadState(
        resolvedPath,
        currentContent,
        editedModifiedMs,
        false,
        null,
      );

      if (typeof window !== 'undefined') {
        try {
          useFileZustandStore.getState().applyExternalOrAiFileChange(resolvedPath, currentContent, {
            modifiedMs: editedModifiedMs,
          });
          notifyMonacoUpdate(resolvedPath, currentContent);
        } catch (syncErr) {
          console.warn('[tool_executor] edit_file UI sync warning:', syncErr);
        }
      }

      import('../../../ecad/ecadToolCache')
        .then((m) => { if (m.isEcadProjectFilePath(resolvedPath)) m.invalidateEcadProjectReadCache(); })
        .catch(() => {});

      const displayPath = toWorkspaceDisplayPath(resolvedPath, requestedPath);
      let finalResponse = await formatEditFileResponse(displayPath, result, prepared.preparedEdits, currentContent);
      if (readWarning) {
        finalResponse += `\n\n${readWarning}`;
      }
      if (isKicadJsonPath(resolvedPath)) {
        const kicadLint = await runKicadJsonPostWriteHook(resolvedPath);
        if (kicadLint) {
          finalResponse += `\n\n${kicadLint}`;
        }
      }
      return finalResponse;
    }

    default:
      return `Error: Unknown file read/write tool '${toolName}'.`;
  }
}
