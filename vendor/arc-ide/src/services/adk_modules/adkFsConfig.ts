import { invoke } from '@tauri-apps/api/core';
import { tauriInvoke } from '../ipc/tauriClient';
import { isTauri } from './adkCommon';

export const adkFsConfig = {
    checkConnection: async (): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            return await invoke<boolean>('ping');
        } catch (e) {
            return false;
        }
    },

    getCurrentDirectory: async (): Promise<string> => {
        if (!isTauri) return '';
        try {
            return await invoke<string>('get_current_directory');
        } catch (e) {
            return '';
        }
    },

    getSketchbookPath: async (): Promise<string> => {
        if (!isTauri) return '';
        try {
            return await tauriInvoke<string>('get_sketchbook_path', undefined, { dedupeKey: 'get_sketchbook_path' });
        } catch (e) {
            return '';
        }
    },

    getArduinoConfig: async (): Promise<any> => {
        if (!isTauri) return null;
        try {
            return await tauriInvoke('get_arduino_config', undefined, { dedupeKey: 'get_arduino_config' });
        } catch (e) {
            return null;
        }
    },

    getExamplesTree: async (): Promise<any[]> => {
        if (!isTauri) return [];
        try {
            return await tauriInvoke<any[]>('get_examples_tree', undefined, { dedupeKey: 'get_examples_tree' });
        } catch (e) {
            return [];
        }
    },

    getBoardManagerUrls: async (): Promise<string[]> => {
        if (!isTauri) return [];
        try {
            return await tauriInvoke<string[]>('get_board_manager_urls', undefined, { dedupeKey: 'get_board_manager_urls' });
        } catch (e) {
            return [];
        }
    },

    addBoardManagerUrl: async (url: string): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            await invoke('add_board_manager_url', { url });
            return true;
        } catch (e) {
            return false;
        }
    },

    removeBoardManagerUrl: async (url: string): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            await invoke('remove_board_manager_url', { url });
            return true;
        } catch (e) {
            return false;
        }
    },

    getSystemStats: async (): Promise<{ cpu_usage: number; memory_used: number; memory_total: number }> => {
        if (!isTauri) return { cpu_usage: 0, memory_used: 0, memory_total: 0 };
        try {
            return await invoke('get_system_stats');
        } catch (e) {
            return { cpu_usage: 0, memory_used: 0, memory_total: 0 };
        }
    },

    loadProjectConfig: async (projectPath: string): Promise<any | null> => {
        if (!isTauri) return null;
        try {
            return await tauriInvoke<any>('load_project_config', { projectPath }, { dedupeKey: `load_project_config:${projectPath}` });
        } catch (e) {
            return null;
        }
    },

    saveProjectConfig: async (projectPath: string, config: any): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            await invoke('save_project_config', { projectPath, config });
            return true;
        } catch (e) {
            return false;
        }
    },

    getNodeFs: async (): Promise<{ fs: any; path: any }> => {
        let fs: any;
        let pathMod: any;
        if (typeof (process as any)?.getBuiltinModule === 'function') {
            fs = (process as any).getBuiltinModule('fs');
            pathMod = (process as any).getBuiltinModule('path');
        }
        if (!fs && (process as any)?.mainModule?.require) {
            fs = (process as any).mainModule.require('fs');
            pathMod = (process as any).mainModule.require('path');
        }
        if (!fs) {
            const fsImport = await import('node:fs');
            const pathImport = await import('node:path');
            fs = (fsImport as any).default || fsImport;
            pathMod = (pathImport as any).default || pathImport;
        }
        return { fs, path: pathMod };
    },

    fileExists: async (path: string): Promise<boolean> => {
        if (!isTauri) {
            if (typeof process !== 'undefined' && process.versions?.node) {
                try {
                    const { fs } = await adkFsConfig.getNodeFs();
                    return fs.existsSync(path);
                } catch {
                    return false;
                }
            }
            return false;
        }
        try {
            return await tauriInvoke<boolean>('file_exists', { path }, { dedupeKey: `file_exists:${path}` });
        } catch (e) {
            return false;
        }
    },

    readFile: async (path: string): Promise<string> => {
        if (!isTauri) {
            if (typeof process !== 'undefined' && process.versions?.node) {
                try {
                    const { fs } = await adkFsConfig.getNodeFs();
                    return fs.readFileSync(path, 'utf8');
                } catch (err: any) {
                    throw new Error(`[Node readFile fallback] Failed to read ${path}: ${err?.message || err}`);
                }
            }
            throw new Error(`Cannot read file outside Tauri/Node: ${path}`);
        }
        try {
            return await invoke<string>('read_file', { path });
        } catch (e) {
            throw e;
        }
    },

    saveFile: async (path: string, content: string): Promise<void> => {
        if (!isTauri) {
            if (typeof process !== 'undefined' && process.versions?.node) {
                try {
                    const { fs, path: pathMod } = await adkFsConfig.getNodeFs();
                    const dir = pathMod.dirname(path);
                    if (!fs.existsSync(dir)) {
                        fs.mkdirSync(dir, { recursive: true });
                    }
                    fs.writeFileSync(path, content, 'utf8');
                    return;
                } catch (err: any) {
                    throw new Error(`[Node saveFile fallback] Failed to write ${path}: ${err?.message || err}`);
                }
            }
            return;
        }
        try {
            await invoke('write_file', { path, content });
        } catch (e) {
            throw e;
        }
    },

    createDirectory: async (path: string): Promise<void> => {
        if (!isTauri) {
            if (typeof process !== 'undefined' && process.versions?.node) {
                try {
                    const { fs } = await adkFsConfig.getNodeFs();
                    if (!fs.existsSync(path)) {
                        fs.mkdirSync(path, { recursive: true });
                    }
                    return;
                } catch (err: any) {
                    throw new Error(`[Node createDirectory fallback] Failed: ${err?.message || err}`);
                }
            }
            return;
        }
        try {
            await invoke('create_directory', { path });
        } catch (e) {
            throw e;
        }
    },

    createFile: async (path: string, type?: 'file' | 'folder' | string, content = ''): Promise<void> => {
        if (type === 'folder' || type === 'directory') {
            return adkFsConfig.createDirectory(path);
        }
        return adkFsConfig.saveFile(path, content);
    },

    readDirectory: async (path: string): Promise<any[]> => {
        if (!isTauri) {
            if (typeof process !== 'undefined' && process.versions?.node) {
                try {
                    const { fs, path: pathMod } = await adkFsConfig.getNodeFs();
                    if (!fs.existsSync(path)) return [];
                    const entries = fs.readdirSync(path, { withFileTypes: true });
                    return entries.map((entry: any) => ({
                        name: entry.name,
                        path: pathMod.join(path, entry.name),
                        is_dir: entry.isDirectory(),
                        size: 0
                    }));
                } catch (err) {
                    console.error('[readDirectory] Node fallback error:', err);
                    return [];
                }
            }
            return [];
        }
        try {
            return await invoke('read_directory', { path });
        } catch (e) {
            return [];
        }
    },

    deleteFile: async (path: string): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            await invoke('delete_file', { path });
            return true;
        } catch (e) {
            return false;
        }
    },

    deleteDirectory: async (path: string): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            await invoke('delete_directory', { path });
            return true;
        } catch (e) {
            return false;
        }
    },

    atomicWriteFile: async (path: string, content: string): Promise<boolean> => {
        if (!isTauri) {
            await adkFsConfig.saveFile(path, content);
            return true;
        }
        try {
            await invoke('write_file_atomic', { path, content });
            return true;
        } catch (e) {
            console.error(`[IPC] write_file_atomic error (${path}):`, e);
            await invoke('write_file', { path, content });
            return true;
        }
    },

    writeBinaryFile: async (path: string, data: ArrayBuffer): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            const bytes = new Uint8Array(data);
            await invoke('write_binary_file', { path, data: Array.from(bytes) });
            return true;
        } catch (e) {
            console.error(`[IPC] write_binary_file error (${path}):`, e);
            return false;
        }
    },

    readBinaryFile: async (path: string): Promise<Uint8Array | null> => {
        if (!isTauri) return null;
        try {
            const bytes = await invoke<number[]>('read_binary_file', { path });
            return new Uint8Array(bytes);
        } catch (e) {
            console.error(`[IPC] read_binary_file error (${path}):`, e);
            return null;
        }
    },

    findCompiledBinary: async (sketchPath: string, fqbn?: string): Promise<string | null> => {
        if (!isTauri) return null;
        try {
            return await invoke<string | null>('find_compiled_binary', { sketchPath, fqbn: fqbn || null });
        } catch (e) {
            console.warn('[ADK] findCompiledBinary error:', e);
            return null;
        }
    },

    listFilesRecursive: async (basePath: string = '.'): Promise<any> => {
        if (!isTauri) return { name: '', path: '', type: 'folder', children: [] };
        try {
            return await invoke('list_files_recursive', { path: basePath });
        } catch (e) {
            return { name: '', path: '', type: 'folder', children: [] };
        }
    },

    readFileSmart: async (filePath: string, start_line?: number, end_line?: number): Promise<any> => {
        if (!isTauri) {
            if (typeof process !== 'undefined' && process.versions?.node) {
                try {
                    const { fs } = await adkFsConfig.getNodeFs();
                    if (!fs.existsSync(filePath)) {
                        return { content: '', totalLines: 0, range: null };
                    }
                    const raw = fs.readFileSync(filePath, 'utf8');
                    const lines = raw.split(/\r?\n/);
                    const totalLines = lines.length;
                    const start = start_line ? Math.max(1, start_line) : 1;
                    const end = end_line ? Math.min(totalLines, end_line) : totalLines;
                    const sliced = (start_line || end_line) ? lines.slice(start - 1, end).join('\n') : raw;
                    return {
                        content: sliced,
                        totalLines,
                        range: (start_line || end_line) ? [start, end] : null
                    };
                } catch {
                    return { content: '', totalLines: 0, range: null };
                }
            }
            return { content: '', totalLines: 0, range: null };
        }
        try {
            return await invoke('read_file_smart', { path: filePath, start_line, end_line });
        } catch (e) {
            return { content: '', totalLines: 0, range: null };
        }
    },

    getFileReadMetadata: async (filePath: string): Promise<any> => {
        if (!isTauri) {
            if (typeof process !== 'undefined' && process.versions?.node) {
                try {
                    const { fs, path: pathMod } = await adkFsConfig.getNodeFs();
                    if (!fs.existsSync(filePath)) {
                        return { exists: false, is_dir: false, size_bytes: 0, extension: '' };
                    }
                    const stat = fs.statSync(filePath);
                    return {
                        exists: true,
                        is_dir: stat.isDirectory(),
                        size_bytes: stat.size,
                        extension: pathMod.extname(filePath).replace(/^\./, ''),
                        modified_ms: stat.mtimeMs
                    };
                } catch {
                    return null;
                }
            }
            return null;
        }
        try {
            return await tauriInvoke('get_file_read_metadata', { path: filePath }, { dedupeKey: `meta:${filePath}` });
        } catch (e) {
            return null;
        }
    },

    searchCodebase: async (options: {
        path: string;
        query: string;
        case_insensitive?: boolean;
        file_type?: string;
        output_mode?: 'content' | 'files_with_matches' | 'count';
        head_limit?: number;
        offset?: number;
    }): Promise<any | null> => {
        if (!isTauri) {
            if (typeof process !== 'undefined' && process.versions?.node) {
                try {
                    const { fs, path: pathMod } = await adkFsConfig.getNodeFs();
                    const basePath = options.path || '.';
                    if (!fs.existsSync(basePath)) return null;

                    const matches: Array<{ file: string; line: number; text: string }> = [];
                    const filesWithMatches = new Set<string>();
                    const counts: Array<{ file: string; count: number }> = [];
                    const limit = options.head_limit || 250;
                    const ignoreDirs = new Set(['node_modules', '.git', 'dist', 'build', '.idea', '.vscode', '.tauri', '.pnpm']);
                    const needle = options.case_insensitive ? options.query.toLowerCase() : options.query;
                    let regex: RegExp | null = null;
                    try {
                        regex = new RegExp(options.query, options.case_insensitive ? 'i' : '');
                    } catch {
                        regex = null;
                    }

                    const BINARY_EXTENSIONS = new Set([
                        'exe', 'dll', 'so', 'dylib', 'bin', 'hex', 'elf', 'o', 'obj', 'pdb',
                        'iso', 'tar', 'gz', 'zip', '7z', 'rar',
                        'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'webp',
                        'mp3', 'mp4', 'wav', 'ogg', 'pdf',
                        'node', 'wasm', 'map'
                    ]);

                    function searchInFile(fullPath: string, relPath: string) {
                        try {
                            const stat = fs.statSync(fullPath);
                            if (stat.size > 1024 * 1024) return;
                            const content = fs.readFileSync(fullPath, 'utf8');
                            const lines = content.split(/\r?\n/);
                            let fileMatchCount = 0;

                            for (let i = 0; i < lines.length; i++) {
                                if (fileMatchCount >= 8 && (!options.output_mode || options.output_mode === 'content')) break;
                                const line = lines[i];
                                let isMatch = false;
                                if (regex) {
                                    try {
                                        isMatch = regex.test(line);
                                    } catch {
                                        isMatch = false;
                                    }
                                }
                                if (!isMatch) {
                                    const haystack = options.case_insensitive ? line.toLowerCase() : line;
                                    isMatch = haystack.includes(needle);
                                }

                                if (isMatch) {
                                    fileMatchCount++;
                                    filesWithMatches.add(relPath);
                                    matches.push({
                                        file: relPath,
                                        line: i + 1,
                                        text: line.trim()
                                    });
                                    if (matches.length >= limit) break;
                                }
                            }
                            if (fileMatchCount > 0) {
                                counts.push({ file: relPath, count: fileMatchCount });
                            }
                        } catch {}
                    }

                    function walk(dir: string) {
                        if (matches.length >= limit) return;
                        let entries: any[] = [];
                        try {
                            entries = fs.readdirSync(dir, { withFileTypes: true });
                        } catch { return; }

                        for (const entry of entries) {
                            if (matches.length >= limit) break;
                            const fullPath = pathMod.join(dir, entry.name);
                            if (entry.isDirectory()) {
                                if (!ignoreDirs.has(entry.name) && !entry.name.startsWith('.')) {
                                    walk(fullPath);
                                }
                            } else if (entry.isFile()) {
                                const ext = pathMod.extname(entry.name).replace(/^\./, '').toLowerCase();
                                if (BINARY_EXTENSIONS.has(ext)) continue;
                                if (options.file_type && ext !== options.file_type.toLowerCase()) continue;
                                const relPath = pathMod.relative(basePath, fullPath).replace(/\\/g, '/');
                                searchInFile(fullPath, relPath);
                            }
                        }
                    }

                    try {
                        const baseStat = fs.statSync(basePath);
                        if (baseStat.isFile()) {
                            const relPath = pathMod.basename(basePath);
                            searchInFile(basePath, relPath);
                        } else if (baseStat.isDirectory()) {
                            walk(basePath);
                        }
                    } catch {
                        walk(basePath);
                    }

                    return {
                        query: options.query,
                        scope: options.path,
                        num_matches: matches.length,
                        num_files: filesWithMatches.size,
                        mode: options.output_mode || 'content',
                        matches,
                        files: Array.from(filesWithMatches),
                        counts,
                        truncated: matches.length >= limit
                    };
                } catch (err) {
                    console.error('[searchCodebase] Node fallback error:', err);
                    return null;
                }
            }
            return null;
        }
        try {
            return await invoke('grep_search_structured', {
                path: options.path,
                query: options.query,
                case_insensitive: options.case_insensitive,
                caseInsensitive: options.case_insensitive,
                file_type: options.file_type,
                fileType: options.file_type,
                output_mode: options.output_mode,
                outputMode: options.output_mode,
                head_limit: options.head_limit,
                headLimit: options.head_limit,
                offset: options.offset,
            });
        } catch (e) {
            console.error('[IPC] grep_search_structured error:', e);
            return null;
        }
    },

    openFileExternal: async (path: string): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            await tauriInvoke('open_file_external', { path });
            return true;
        } catch (e) {
            return false;
        }
    },

    revealInExplorer: async (path: string): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            await tauriInvoke('reveal_in_explorer', { path });
            return true;
        } catch (e) {
            return false;
        }
    }
};
