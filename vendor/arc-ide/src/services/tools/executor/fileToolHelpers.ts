import { getInstalledLibraries } from '../../library_detector';
import { artifactManager } from '../../ArtifactManager';
import {
  safeInvoke,
  resolveWorkspacePath,
  requireArg,
  parseIntegerArg
} from './toolExecutorContext';

export const BLOCKED_READ_PATHS = new Set([
  '/dev/zero',
  '/dev/random',
  '/dev/urandom',
  '/dev/stdin',
  '/dev/stdout',
  '/dev/stderr',
  '/dev/tty',
  '/dev/console',
  '/dev/fd/0',
  '/dev/fd/1',
  '/dev/fd/2',
  '\\\\.\\nul',
  '\\\\.\\con',
  '\\\\.\\aux',
  '\\\\.\\prn'
]);

export const SENSITIVE_SYSTEM_PATTERNS = [
  /\/windows\/system32/i,
  /\/windows\/syswow64/i,
  /\/etc\/shadow/i,
  /\/etc\/passwd/i,
  /\/\.ssh\//i,
  /\/\.gnupg\//i,
  /\/\.aws\//i,
  /\/\.azure\//i,
  /\/\.kube\//i,
  /\/\.config\/gcloud/i
];

export function isBlockedReadPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/').toLowerCase();
  if (BLOCKED_READ_PATHS.has(normalized)) return true;
  for (const pattern of SENSITIVE_SYSTEM_PATTERNS) {
    if (pattern.test(normalized)) return true;
  }
  return false;
}

export function toWorkspaceDisplayPath(resolvedPath: string, requestedPath?: string | null): string {
  const requested = String(requestedPath || '').trim();
  if (requested) return requested;

  const projectRoot = String(artifactManager.getProjectPath() || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const normalizedPath = String(resolvedPath || '').replace(/\\/g, '/');
  if (projectRoot && normalizedPath.toLowerCase().startsWith((projectRoot + '/').toLowerCase())) {
    return normalizedPath.slice(projectRoot.length + 1);
  }
  return normalizedPath;
}

export type FileReadState = {
  content: string;
  modifiedMs: number | null;
  isPartialView: boolean;
  range: [number, number] | null;
  path: string;
};

export type NormalizedEdit = {
  old_str: string;
  new_str: string;
  replace_all?: boolean;
  regex?: boolean;
  start_line?: number;
  end_line?: number;
};

export type PreparedEdit = NormalizedEdit & {
  matched_old_str: string;
  match_mode: 'exact' | 'whitespace_drift' | 'line_target' | 'regex';
};

export const READ_FILE_MAX_BYTES = 128 * 1024;
export const READ_FILE_MAX_BYTES_WITH_RANGE = 256 * 1024;
export const UNSUPPORTED_READ_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'pdf', 'zip', '7z', 'rar', 'tar', 'gz',
  'exe', 'dll', 'so', 'dylib', 'bin', 'obj', 'o', 'a', 'lib', 'pyc', 'class', 'jar', 'woff',
  'woff2', 'ttf', 'otf', 'mp3', 'wav', 'flac', 'mp4', 'mov', 'avi', 'mkv', 'sqlite', 'db', 'pdb'
]);
export const LIST_DIR_MAX_ENTRIES = 60;
export const SEARCH_DEFAULT_HEAD_LIMIT = 10;
export const SEARCH_MAX_HEAD_LIMIT = 250;

const MAX_FILE_READ_STATE_ENTRIES = 64;
const fileReadState = new Map<string, FileReadState>();

export function readStateKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

export function rememberReadState(path: string, content: string, modifiedMs: number | null, isPartialView: boolean, range: [number, number] | null): void {
  const key = readStateKey(path);
  fileReadState.delete(key);
  fileReadState.set(key, {
    path,
    content,
    modifiedMs,
    isPartialView,
    range,
  });
  if (fileReadState.size > MAX_FILE_READ_STATE_ENTRIES) {
    const oldestKey = fileReadState.keys().next().value;
    if (oldestKey) {
      fileReadState.delete(oldestKey);
    }
  }
}

export function getReadState(path: string): FileReadState | undefined {
  return fileReadState.get(readStateKey(path));
}

export function clearReadState(path: string): void {
  const prefix = readStateKey(path);
  fileReadState.delete(prefix);
  const dirPrefix = prefix.endsWith('/') ? prefix : `${prefix}/`;
  for (const key of fileReadState.keys()) {
    if (key.startsWith(dirPrefix)) {
      fileReadState.delete(key);
    }
  }
}

export function levenshteinDistance(s1: string, s2: string): number {
  const m = s1.length;
  const n = s2.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array(n + 1);
  let curr = new Array(n + 1);

  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const c1 = s1.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      if (c1 === s2.charCodeAt(j - 1)) {
        curr[j] = prev[j - 1];
      } else {
        curr[j] = 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
      }
    }
    const temp = prev;
    prev = curr;
    curr = temp;
  }
  return prev[n];
}

export async function findFuzzyPathSuggestion(resolvedPath: string, requestedPath: string, isDirExpected: boolean = false): Promise<string> {
  try {
    const norm = (resolvedPath || requestedPath).replace(/\\/g, '/');
    const lastSlash = norm.lastIndexOf('/');
    const parentDir = lastSlash !== -1 ? norm.slice(0, lastSlash) : '.';
    const targetName = lastSlash !== -1 ? norm.slice(lastSlash + 1) : norm;

    const resolvedParent = (await resolveWorkspacePath(parentDir)) || parentDir;
    if (/^[a-zA-Z]:[\\/]?$/.test(resolvedParent) || resolvedParent === '/' || resolvedParent.toLowerCase() === 'c:/work' || resolvedParent.toLowerCase() === 'c:\\work') {
      return " Use list_dir to verify available paths.";
    }
    const entriesPromise = safeInvoke<any[]>("list_files_parallel", { path: resolvedParent, max_depth: 1 });
    const timeoutPromise = new Promise<any[]>((resolve) => setTimeout(() => resolve([]), 350));
    const entries = await Promise.race([entriesPromise, timeoutPromise]).catch(() => []);
    if (!entries || entries.length === 0) return " Use list_dir to verify available paths.";

    let bestMatch: string | null = null;
    let minDistance = 999;
    const targetLower = targetName.toLowerCase();

    for (const entry of entries) {
      if (isDirExpected && !entry.is_dir) continue;
      const candidateName = String(entry.name || '');
      const candidateLower = candidateName.toLowerCase();

      if (candidateLower === targetLower) {
        bestMatch = candidateName;
        break;
      }

      if (candidateLower.includes(targetLower) || targetLower.includes(candidateLower)) {
        bestMatch = candidateName;
        minDistance = 1;
        continue;
      }

      const dist = levenshteinDistance(targetLower, candidateLower);
      if (dist < minDistance && dist <= Math.max(3, Math.floor(targetName.length / 2))) {
        minDistance = dist;
        bestMatch = candidateName;
      }
    }

    if (bestMatch) {
      const suggestedRelPath = requestedPath.includes('/') || requestedPath.includes('\\')
        ? requestedPath.replace(/[^/\\]+$/, bestMatch)
        : bestMatch;
      return ` [SUGGESTION]: Did you mean '${suggestedRelPath}'? Use list_dir to browse the directory.`;
    }
  } catch {}
  return " Use list_dir to verify the path.";
}

export function findClosestSnippet(content: string, needle: string): { startLine: number; endLine: number; snippet: string } | null {
  if (!content || !needle) return null;
  const contentLines = content.replace(/\r\n/g, '\n').split('\n');
  const needleLines = needle.replace(/\r\n/g, '\n').split('\n').filter(l => l.trim().length > 0);
  if (needleLines.length === 0 || contentLines.length === 0) return null;

  const needleTokens = Array.from(new Set(
    (needle.toLowerCase().match(/[a-zA-Z0-9_$]{3,}/g) || [])
  ));
  if (needleTokens.length === 0) return null;

  const windowSize = Math.max(needleLines.length, 3);
  let bestScore = 0;
  let bestLine = 0;

  for (let i = 0; i < contentLines.length; i++) {
    const end = Math.min(contentLines.length, i + windowSize);
    const windowText = contentLines.slice(i, end).join(' ').toLowerCase();
    let score = 0;
    for (const token of needleTokens) {
      if (windowText.includes(token)) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestLine = i;
    }
  }

  if (bestScore >= Math.min(2, Math.ceil(needleTokens.length * 0.35))) {
    const startLine = bestLine + 1;
    const endLine = Math.min(contentLines.length, bestLine + windowSize);
    const snippet = contentLines
      .slice(bestLine, endLine)
      .map((line, offset) => `  ${bestLine + offset + 1} | ${line}`)
      .join('\n');
    return { startLine, endLine, snippet };
  }

  return null;
}

export function formatReadFileResponse(
  displayPath: string,
  content: string,
  totalLines: number,
  range: [number, number] | null,
  requestedRange?: { startLine?: number; endLine?: number },
): string {
  const scope = range
    ? `Lines ${range[0]} to ${range[1]} of ${totalLines}`
    : `Full file (${totalLines} lines)`;

  let result = `[File: ${displayPath} | ${scope}]\n${content}`;
  if (range && range[1] < totalLines) {
    const omittedLines = totalLines - range[1];
    result += `\n\n[Omitted ${omittedLines} lines from line ${range[1] + 1} to ${totalLines}. Use 'start_line: ${range[1] + 1}' to read the remainder.]`;
  }
  return result;
}

export function validateReadFileRangeResult(startLine: number | undefined, endLine: number | undefined, totalLines: number, range: [number, number] | null): string | null {
  const requestedRange = startLine !== undefined || endLine !== undefined;
  if (!requestedRange) return null;
  if (!range) {
    return 'Error: read_file returned an unscoped full-file payload even though a line range was requested.';
  }

  const expectedStart = startLine ?? 1;
  const expectedEnd = Math.min(endLine ?? totalLines, totalLines);
  if (range[0] !== expectedStart || range[1] !== expectedEnd) {
    return `Error: read_file returned lines ${range[0]}-${range[1]} but the requested normalized range was ${expectedStart}-${expectedEnd}.`;
  }
  return null;
}

export function countContentLines(content: string): number {
  return content.length > 0 ? content.split(/\r?\n/).length : 0;
}

const CORE_ARDUINO_HEADERS = new Set([
  'Arduino.h', 'Wire.h', 'SPI.h', 'EEPROM.h', 'Servo.h',
  'SoftwareSerial.h', 'HardwareSerial.h', 'Stream.h',
  'Print.h', 'Printable.h', 'WString.h', 'USB.h', 'USBCDC.h',
  // Standard C / C++ headers
  'stdlib.h', 'string.h', 'math.h', 'stdio.h', 'stdint.h', 'stdbool.h',
  'stddef.h', 'stdarg.h', 'ctype.h', 'limits.h', 'float.h', 'errno.h',
  'inttypes.h', 'time.h', 'assert.h', 'signal.h', 'unistd.h', 'fcntl.h',
  'cstdint', 'cstddef', 'cstdlib', 'cstring', 'cmath', 'cstdio', 'cctype',
  'climits', 'cfloat', 'algorithm', 'array', 'vector', 'string', 'functional',
  'memory', 'type_traits', 'utility', 'tuple', 'numeric', 'limits',
  // AVR / ESP-IDF / Core built-ins
  'avr/io.h', 'avr/interrupt.h', 'avr/pgmspace.h',
  'esp_system.h', 'esp_wifi.h', 'esp_log.h', 'esp_timer.h', 'esp_err.h',
  'esp_heap_caps.h', 'esp_task_wdt.h', 'esp_sleep.h', 'esp_chip_info.h',
  'esp_mac.h', 'esp_random.h', 'esp_attr.h', 'sdkconfig.h', 'nvs.h', 'nvs_flash.h',
  'WiFi.h', 'WiFiClient.h', 'WiFiServer.h', 'WebServer.h', 'HTTPClient.h',
  'Preferences.h', 'Ticker.h', 'Update.h', 'FS.h', 'SPIFFS.h', 'LittleFS.h', 'SD.h', 'SD_MMC.h'
]);

const BUILTIN_HEADER_PREFIXES = [
  'esp_', 'driver/', 'freertos/', 'hal/', 'soc/', 'rom/', 'sys/', 'lwip/', 'mbedtls/', 'bt/', 'nimble/', 'avr/', 'sam/', 'rp2040/', 'pico/', 'hardware/'
];

const MAX_HEADER_REMINDERS_PER_FILE = 3;
const headerReminderCounts = new Map<string, number>();

export async function detectIncludedLibrariesNote(displayPath: string, content: string): Promise<string> {
  const isCodeFile = /\.(ino|cpp|c|h|hpp)$/i.test(displayPath);
  if (!isCodeFile || !content) return '';

  // Only check angle-bracket library includes (#include <...>); quoted includes (#include "...") are project-local headers
  const includeRegex = /#include\s*<([^>]+)>/g;
  const matches = [...content.matchAll(includeRegex)];
  const nonCoreHeaders = matches
    .map(m => m[1].trim())
    .filter(h => {
      const lower = h.toLowerCase();
      const baseName = h.split('/').pop() || h;
      const isBuiltinPrefix = BUILTIN_HEADER_PREFIXES.some(prefix => lower.startsWith(prefix));
      return !isBuiltinPrefix && !CORE_ARDUINO_HEADERS.has(baseName) && !CORE_ARDUINO_HEADERS.has(h);
    });

  if (nonCoreHeaders.length === 0) return '';
  const uniqueHeaders = Array.from(new Set(nonCoreHeaders));

  let installedMap: Map<string, string> | null = null;
  try {
    installedMap = await getInstalledLibraries();
  } catch (e) {
    console.warn('[tool_executor] Could not fetch installed libraries for check:', e);
  }

  const normalizedFile = displayPath.toLowerCase().replace(/\\/g, '/');
  const headersNeedingInstall: string[] = [];

  for (const header of uniqueHeaders) {
    const cleanHeader = header.toLowerCase();
    const baseName = (header.split('/').pop() || header).toLowerCase();

    const isAlreadyInstalled = installedMap ? (
      installedMap.has(header) || 
      installedMap.has(baseName) ||
      Array.from(installedMap.keys()).some(k => k.toLowerCase() === cleanHeader || k.toLowerCase() === baseName)
    ) : false;

    if (isAlreadyInstalled) continue;

    const reminderKey = `${normalizedFile}:${cleanHeader}`;
    const count = headerReminderCounts.get(reminderKey) || 0;
    if (count >= MAX_HEADER_REMINDERS_PER_FILE) continue;

    headerReminderCounts.set(reminderKey, count + 1);
    headersNeedingInstall.push(header);
  }

  if (headersNeedingInstall.length === 0) return '';

  return `\n[NOTE]: You included library headers: ${headersNeedingInstall.map(h => `<${h}>`).join(', ')}. If not already installed in the environment, use manage_arduino_library (action: 'install', name: '<library>') to install the required library before compilation.`;
}

export async function formatWriteFileResponse(displayPath: string, content: string): Promise<string> {
  const base = `Wrote ${countContentLines(content)} lines to ${displayPath}`;
  const isSketch = /\.(ino|cpp|c|h|hpp)$/i.test(displayPath);
  const note = isSketch ? await detectIncludedLibrariesNote(displayPath, content) : '';
  return `${base}${note}`;
}

export async function formatEditFileResponse(displayPath: string, resultText: string, preparedEdits: PreparedEdit[], newFullContent?: string): Promise<string> {
  const noteStr = resultText ? ` - ${resultText}` : '';
  const base = `Successfully applied ${preparedEdits.length} edits to ${displayPath}${noteStr}`;
  const isSketch = /\.(ino|cpp|c|h|hpp)$/i.test(displayPath);
  const libNote = (isSketch && newFullContent) ? await detectIncludedLibrariesNote(displayPath, newFullContent) : '';
  return `${base}${libNote}`;
}

export function formatListDirResponse(
  requestedPath: string,
  totalEntries: number,
  entries: any[],
  truncated: boolean,
  offset: number = 1,
  limit: number = 60
): string {
  if (totalEntries === 0) return `Directory '${requestedPath}' is empty.`;

  if (entries.length === 0) {
    return `Directory '${requestedPath}' (${totalEntries} total entries):\n  (0 entries at offset ${offset}. Offset exceeds available entries.)`;
  }

  const startIndex = offset;
  const endIndex = startIndex + entries.length - 1;
  const paginationRange = totalEntries > entries.length
    ? ` (showing ${startIndex}-${endIndex} of ${totalEntries} entries)`
    : ` (${totalEntries} entries)`;

  const lines = entries.map((entry, idx) => {
    const entryNum = startIndex + idx;
    if (entry.is_dir) {
      return `  ${entryNum}. [DIR]  ${entry.name}/`;
    } else {
      const sizeBytes = Number(entry.size || 0);
      const sizeStr = sizeBytes < 1024
        ? `${sizeBytes} B`
        : sizeBytes < 1024 * 1024
          ? `${(sizeBytes / 1024).toFixed(1)} KB`
          : `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
      const mtimeStr = typeof entry.modifiedAt === 'number' && entry.modifiedAt > 0
        ? `, mtime ${new Date(entry.modifiedAt).toISOString().replace('T', ' ').slice(0, 19)}Z`
        : '';
      return `  ${entryNum}. [FILE] ${entry.name} (${sizeStr}${mtimeStr})`;
    }
  });

  let output = `Directory '${requestedPath}'${paginationRange}:\n${lines.join('\n')}`;

  if (endIndex < totalEntries) {
    const nextOffset = endIndex + 1;
    const remaining = totalEntries - endIndex;
    output += `\n\n[PAGINATION NOTE]: ${remaining} more entries omitted. Use list_dir with 'offset: ${nextOffset}' to view the next page, or specify 'file_type' to filter.`;
  }

  return output;
}

export function formatSearchResponse(result: any, requestedPath: string): string {
  const compact = compactSearchResult(result, requestedPath);
  const truncatedNote = compact.truncated ? ' (truncated)' : '';
  let warningBanner = '';
  if (compact.truncated) {
    warningBanner = `[WARNING: SEARCH TRUNCATED]: Search results reached the match limit. Refine your query or specify a subfolder ('dir_path') to find other occurrences.\n\n`;
  }
  const appliedOffset = Number(result?.applied_offset ?? 0);
  const matchesCount = Array.isArray(compact.matches)
    ? compact.matches.length
    : (Array.isArray(compact.files) ? compact.files.length : (Array.isArray(compact.counts) ? compact.counts.length : 0));

  let paginationNote = '';
  if (appliedOffset > 0 || compact.truncated) {
    if (matchesCount === 0) {
      paginationNote = ` (0 results at offset ${appliedOffset}, total ${compact.num_matches})`;
    } else {
      const fromIndex = appliedOffset + 1;
      const toIndex = appliedOffset + matchesCount;
      paginationNote = ` (showing ${fromIndex}-${toIndex} of ${compact.num_matches})`;
    }
  }

  if (compact.num_matches === 0) {
    return `Search for '${compact.query}' in '${compact.scope}': found 0 matches across 0 files.\n\n[SUGGESTION]: Try searching with 'case_insensitive: true', use a shorter or more general keyword, or explore directory structure with list_dir.`;
  }

  const header = `${warningBanner}Search for '${compact.query}' in '${compact.scope}'${paginationNote}${truncatedNote}: found ${compact.num_matches} matches across ${compact.num_files} files.\n`;

  let body = '';
  if (compact.mode === 'files_with_matches') {
    const files = compact.files || [];
    body = header + files.map((f: string) => `- ${f}`).join('\n');
  } else if (compact.mode === 'count') {
    const counts = compact.counts || [];
    body = header + counts.map((c: any) => `- ${c.file}: ${c.count} matches`).join('\n');
  } else {
    const matches = compact.matches || [];
    body = header + matches.map((m: any) => `${m.file}:${m.line}: ${m.text}`).join('\n');
  }

  if (compact.truncated) {
    body += `\n\n[SUGGESTION]: Results were truncated to preserve context window. Specify a narrower 'dir_path' or filter with 'file_type' (e.g. 'ts', 'ino').`;
  }

  return body;
}

export * from './fileEditHelpers';

export function normalizeWriteContent(args: any): { content: string | null; error?: string } {
  const content = typeof args?.content === 'string'
    ? args.content
    : typeof args?.CodeContent === 'string'
      ? args.CodeContent
      : typeof args?.codeContent === 'string'
        ? args.codeContent
        : typeof args?.text === 'string'
          ? args.text
          : typeof args?.body === 'string'
            ? args.body
            : typeof args?.data === 'string'
              ? args.data
              : null;
  if (content === null) {
    return { content: null, error: "Error: write_file requires string content. Provide 'content' (or 'CodeContent'/'text')." };
  }
  return { content };
}

export function normalizeSearchOutputMode(args: any): 'content' | 'files_with_matches' | 'count' {
  const raw = typeof args?.output_mode === 'string' ? args.output_mode.trim().toLowerCase() : '';
  if (raw === 'files_with_matches' || raw === 'count') {
    return raw;
  }
  return 'content';
}

export function normalizeSearchHeadLimit(args: any): number {
  const parsed = parseIntegerArg(args, 'head_limit');
  if (parsed === null || parsed <= 0) {
    return SEARCH_DEFAULT_HEAD_LIMIT;
  }
  return Math.min(parsed, SEARCH_MAX_HEAD_LIMIT);
}

export function normalizeSearchOffset(args: any): number {
  const parsed = parseIntegerArg(args, 'offset');
  if (parsed === null || parsed < 0) {
    return 0;
  }
  return parsed;
}

export function normalizeSearchFileType(args: any): string | null {
  const raw = requireArg(args, 'file_type') || requireArg(args, 'type');
  if (!raw) {
    return null;
  }
  const normalized = raw.toLowerCase().trim();
  if (normalized === 'all' || normalized === '*' || normalized === 'any') {
    return null;
  }
  if (/^[a-z0-9_+#.-]+$/.test(normalized)) {
    return normalized;
  }
  return null;
}

export function toSearchDisplayPath(filePath: string, searchedPath: string): string {
  const fileNorm = String(filePath || '').replace(/\\/g, '/');
  const rootNorm = String(searchedPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (rootNorm && fileNorm.toLowerCase().startsWith((rootNorm + '/').toLowerCase())) {
    return fileNorm.slice(rootNorm.length + 1);
  }
  return fileNorm;
}

export function compactSearchResult(result: any, requestedPath: string): any {
  const mode = String(result?.mode || 'content');
  const searchedPath = String(result?.searched_path || requestedPath || '');
  const compactBase: any = {
    mode,
    query: String(result?.query || ''),
    scope: requestedPath || '.',
    num_files: Number(result?.num_files || 0),
    num_matches: Number(result?.num_matches || 0),
    truncated: Boolean(result?.truncated),
    message: String(result?.message || ''),
  };

  if (mode === 'files_with_matches') {
    const files = Array.isArray(result?.files) ? result.files : [];
    compactBase.files = files.map((f: string) => toSearchDisplayPath(f, searchedPath));
    return compactBase;
  }

  if (mode === 'count') {
    const counts = Array.isArray(result?.counts) ? result.counts : [];
    compactBase.counts = counts.map((entry: any) => ({
      file: toSearchDisplayPath(String(entry?.file || ''), searchedPath),
      count: Number(entry?.count || 0),
    }));
    return compactBase;
  }

  const matches = Array.isArray(result?.matches) ? result.matches : [];
  compactBase.matches = matches.map((entry: any) => ({
    file: toSearchDisplayPath(String(entry?.file || ''), searchedPath),
    line: Number(entry?.line || 0),
    text: String(entry?.text || ''),
  }));
  return compactBase;
}

export function normalizeListDirPath(args: any): string | null {
  const requestedPath = requireArg(args, 'directory_path') || requireArg(args, 'path');
  if (requestedPath) return requestedPath;
  return '.';
}

const IGNORED_DIRECTORIES = new Set([
  'node_modules', '.git', 'build', 'dist', '.cache', '.vs', '.vscode', '.idea'
]);

const IGNORED_FILES = new Set([
  'Thumbs.db', '.DS_Store', '.gitignore', '.gitattributes', '.gitmodules'
]);

export function shouldIgnorePath(name: string, isDir: boolean): boolean {
  if (name.startsWith('.') && name !== '.' && name !== '..') {
    return true;
  }
  if (name.endsWith('.bak')) {
    return true;
  }
  if (isDir) {
    return IGNORED_DIRECTORIES.has(name);
  }
  return IGNORED_FILES.has(name);
}

export function normalizeReadRange(args: any): { startLine?: number; endLine?: number; error?: string } {
  const startLine = parseIntegerArg(args, 'start_line');
  const endLine = parseIntegerArg(args, 'end_line');
  const offset = parseIntegerArg(args, 'offset');
  const limit = parseIntegerArg(args, 'limit');

  const providedStart = startLine !== null || (offset !== null && offset !== 0) || args?.tail_lines !== undefined;
  let effectiveStart = startLine !== null ? startLine : (offset !== null && offset !== 0 ? offset : 1);
  
  if (args?.tail_lines !== undefined && args?.tail_lines !== null) {
    const tail = parseIntegerArg(args, 'tail_lines');
    if (tail !== null && tail > 0) {
      effectiveStart = -tail;
    }
  }

  let effectiveEnd = endLine !== null ? endLine : undefined;

  if (endLine !== null && limit !== null) {
    return { error: 'Error: read_file accepts either end_line or limit, not both.' };
  }

  if (limit !== null) {
    effectiveEnd = effectiveStart + Math.max(limit, 1) - 1;
  }

  if (effectiveStart === 0) {
    return { error: 'Error: read_file start_line/offset must be non-zero.' };
  }
  if (effectiveEnd !== undefined && effectiveEnd < 1 && effectiveStart > 0) {
    return { error: 'Error: read_file end_line must be 1 or greater.' };
  }
  if (effectiveEnd !== undefined && effectiveStart > 0 && effectiveStart > effectiveEnd) {
    return { error: `Error: read_file start_line (${effectiveStart}) cannot be greater than end_line (${effectiveEnd}). [SUGGESTION]: Specify a valid range with start_line <= end_line, or omit end_line to read to EOF.` };
  }

  return {
    startLine: (providedStart || limit !== null) ? effectiveStart : undefined,
    endLine: effectiveEnd,
  };
}
