import { invoke } from '@tauri-apps/api/core';
import { CLILibrary } from '../../types';
import {
    isTauri,
    searchCache,
    STORAGE_CACHED_INSTALLED_LIBS,
    STORAGE_CACHED_PREVIEW_LIBS,
    STORAGE_CACHED_INSTALLED_PLATFORMS,
    STORAGE_CACHED_PREVIEW_PLATFORMS,
    POPULAR_DEFAULT_LIBRARIES,
    readStoredJson,
    writeStoredJson,
    formatPlatformName,
    getCachedResult,
    setCachedResult,
    deduplicatedInvoke,
    invalidateBoardListCache
} from './adkCommon';

export interface ThirdPartyBoardCore {
    id: string;
    name: string;
    author: string;
    architecture: string;
    category: string;
    indexUrl?: string | null;
    website: string;
    aliases: string[];
    popularBoards: Array<{ name: string; fqbn: string }>;
    isThirdParty: boolean;
    urlConfigured: boolean;
    installedVersion?: string | null;
}

export interface ConnectedBoardInfo {
    port: string;
    protocol: string;
    protocolLabel: string;
    boardName?: string | null;
    fqbn?: string | null;
    vid?: string | null;
    pid?: string | null;
    serialNumber?: string | null;
}

export interface CliActionResult {
    success: boolean;
    stdout: string;
    stderr: string;
}

function notifyBoardCatalogUpdated() {
    invalidateBoardListCache();
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arc-board-catalog-updated'));
    }
}

export const adkPackages = {
    getStoredInstalledLibraries: (): CLILibrary[] => {
        return readStoredJson<CLILibrary[]>(STORAGE_CACHED_INSTALLED_LIBS) || [];
    },

    getStoredPreviewLibraries: (): CLILibrary[] => {
        const stored = readStoredJson<CLILibrary[]>(STORAGE_CACHED_PREVIEW_LIBS);
        if (stored && stored.length > 0) return stored;
        return POPULAR_DEFAULT_LIBRARIES;
    },

    setStoredPreviewLibraries: (libs: CLILibrary[]) => {
        if (Array.isArray(libs) && libs.length > 0) {
            writeStoredJson(STORAGE_CACHED_PREVIEW_LIBS, libs);
        }
    },

    getStoredInstalledPlatforms: (): any[] => {
        const list = readStoredJson<any[]>(STORAGE_CACHED_INSTALLED_PLATFORMS) || [];
        return list.map(p => ({
            ...p,
            name: formatPlatformName(p.id, p.name),
            author: p.author || 'Arduino',
            boards: Array.isArray(p.boards) ? p.boards : []
        })).filter(p => p.id);
    },

    getStoredPreviewPlatforms: (): any[] => {
        const list = readStoredJson<any[]>(STORAGE_CACHED_PREVIEW_PLATFORMS) || [];
        const hasValidBoards = list.some(p => Array.isArray(p.boards) && p.boards.length > 0);
        if (!hasValidBoards) {
            try {
                if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_CACHED_PREVIEW_PLATFORMS);
            } catch {}
            return [];
        }
        return list.map(p => ({
            ...p,
            name: formatPlatformName(p.id, p.name),
            author: p.author || 'Arduino',
            boards: Array.isArray(p.boards) ? p.boards : []
        })).filter(p => p.id && Array.isArray(p.boards) && p.boards.length > 0);
    },

    searchLibraries: async (query: string, filters?: any): Promise<CLILibrary[]> => {
        const q = String(query || '').trim().toLowerCase();
        const limit = filters?.limit || 20;
        const offset = filters?.offset || 0;
        const cacheKey = `lib_search_${q}_${limit}_${offset}`;

        const cached = getCachedResult<CLILibrary[]>(cacheKey);
        if (cached && cached.length > 0) {
            return cached;
        }

        if (!q && offset === 0) {
            const preview = adkPackages.getStoredPreviewLibraries();
            if (preview && preview.length >= limit) {
                setCachedResult(cacheKey, preview.slice(0, limit));
                return preview.slice(0, limit);
            }
        }

        return deduplicatedInvoke(cacheKey, async () => {
            if (!isTauri) {
                return adkPackages.getStoredPreviewLibraries();
            }
            try {
                const data = await invoke<CLILibrary[]>('search_libraries_index', { query: q, limit, offset });
                if (!q && offset === 0 && data.length > 0) {
                    adkPackages.setStoredPreviewLibraries(data);
                }
                if (data.length > 0) {
                    setCachedResult(cacheKey, data);
                }
                return data;
            } catch {
                return adkPackages.getStoredPreviewLibraries();
            }
        });
    },

    getLibraryDetails: async (name: string): Promise<any | null> => {
        const clean = String(name || '').trim();
        if (!clean) return null;
        const cacheKey = `lib_details_${clean.toLowerCase()}`;
        const cached = getCachedResult<any>(cacheKey);
        if (cached) {
            return cached;
        }
        return deduplicatedInvoke(cacheKey, async () => {
            if (!isTauri) return null;
            try {
                // Fast native Rust index lookup (off-main-thread, cached, single library payload)
                const details = await invoke<any | null>('get_library_details_index', { name: clean });
                if (details) {
                    setCachedResult(cacheKey, details);
                    return details;
                }
            } catch {
                // Fallback if connected to an older backend binary without get_library_details_index
                try {
                    const { adkToolsVcs } = await import('./adkToolsVcs');
                    const escaped = clean.replace(/"/g, '\\"');
                    const res = await adkToolsVcs.runShellCommand(
                        `arduino-cli lib search "name:\"${escaped}\"" --format json`,
                        undefined,
                        15_000
                    );
                    if (res?.success && res.stdout) {
                        const parsed = JSON.parse(res.stdout);
                        const list = parsed?.libraries || [];
                        const exact = list.find((l: any) => l.name?.toLowerCase() === clean.toLowerCase());
                        const match = exact || list[0] || null;
                        if (match) setCachedResult(cacheKey, match);
                        return match;
                    }
                } catch {}
            }
            return null;
        });
    },

    installLibrary: async (name: string): Promise<string> => {
        if (!isTauri) return 'Not connected';
        try {
            const res = await invoke<string>('install_library', { query: name });
            await adkPackages.invalidateHardwareCatalog();
            const current = adkPackages.getStoredInstalledLibraries();
            const cleanName = name.split('@')[0].trim();
            const exists = current.some(l => l.name.toLowerCase() === cleanName.toLowerCase());
            if (!exists) {
                current.push({
                    name: cleanName,
                    version: 'latest',
                    installed: true,
                    installedVersion: 'latest',
                    author: '',
                    website: '',
                    sentence: 'Installed Arduino Library',
                    category: 'Installed',
                    architectures: [],
                    types: []
                });
                writeStoredJson(STORAGE_CACHED_INSTALLED_LIBS, current);
            }
            void adkPackages.getInstalledLibrariesDetailed();
            return res;
        } catch (e) {
            return `Error: ${e}`;
        }
    },

    uninstallLibrary: async (name: string): Promise<string> => {
        if (!isTauri) return 'Not connected';
        try {
            const res = await invoke<string>('uninstall_library', { query: name });
            await adkPackages.invalidateHardwareCatalog();
            const current = adkPackages.getStoredInstalledLibraries();
            const updated = current.filter(l => l.name.toLowerCase() !== name.toLowerCase());
            writeStoredJson(STORAGE_CACHED_INSTALLED_LIBS, updated);
            void adkPackages.getInstalledLibrariesDetailed();
            return res;
        } catch (e) {
            return `Error: ${e}`;
        }
    },

    updateLibraryIndex: async (): Promise<string> => {
        if (!isTauri) return 'Not connected';
        try {
            const res = await invoke<string>('update_library_index');
            await adkPackages.invalidateHardwareCatalog();
            return res;
        } catch (e) {
            return `Error: ${e}`;
        }
    },

    upgradeLibraries: async (name?: string): Promise<string> => {
        if (!isTauri) return 'Not connected';
        try {
            const res = await invoke<string>('upgrade_libraries', { name: name || null });
            await adkPackages.invalidateHardwareCatalog();
            void adkPackages.getInstalledLibrariesDetailed();
            return res;
        } catch (e) {
            return `Error: ${e}`;
        }
    },

    installLibraryZip: async (zipPath: string): Promise<CliActionResult> => {
        if (!isTauri) return { success: false, stdout: '', stderr: 'Not connected' };
        const res = await invoke<CliActionResult>('install_library_zip', { zipPath });
        if (res.success) {
            await adkPackages.invalidateHardwareCatalog();
            void adkPackages.getInstalledLibrariesDetailed();
        }
        return res;
    },

    installLibraryGit: async (gitUrl: string): Promise<CliActionResult> => {
        if (!isTauri) return { success: false, stdout: '', stderr: 'Not connected' };
        const res = await invoke<CliActionResult>('install_library_git', { gitUrl });
        if (res.success) {
            await adkPackages.invalidateHardwareCatalog();
            void adkPackages.getInstalledLibrariesDetailed();
        }
        return res;
    },

    listCores: async (): Promise<any[]> => {
        if (!isTauri) return [];
        try {
            return await invoke<any[]>('get_installed_platforms');
        } catch {
            return [];
        }
    },

    installCore: async (core: string, version?: string, indexUrl?: string): Promise<string> => {
        return adkPackages.installBoardPackage(core, version, indexUrl);
    },

    uninstallCore: async (core: string): Promise<string> => {
        if (!isTauri) return 'Not connected';
        try {
            const res = await invoke<string>('uninstall_core', { query: core });
            await adkPackages.invalidateHardwareCatalog();
            notifyBoardCatalogUpdated();
            return res;
        } catch (e) {
            return `Error: ${e}`;
        }
    },

    getThirdPartyBoardCatalog: async (): Promise<ThirdPartyBoardCore[]> => {
        if (!isTauri) return [];
        try {
            return await invoke<ThirdPartyBoardCore[]>('get_third_party_board_catalog');
        } catch {
            return [];
        }
    },

    getBoardManagerUrls: async (): Promise<string[]> => {
        if (!isTauri) return [];
        try {
            return await invoke<string[]>('get_board_manager_urls');
        } catch {
            return [];
        }
    },

    addBoardManagerUrl: async (url: string): Promise<void> => {
        if (!isTauri) throw new Error('Not connected');
        await invoke('add_board_manager_url', { url });
        await adkPackages.invalidateHardwareCatalog();
        notifyBoardCatalogUpdated();
    },

    removeBoardManagerUrl: async (url: string): Promise<void> => {
        if (!isTauri) throw new Error('Not connected');
        await invoke('remove_board_manager_url', { url });
        await adkPackages.invalidateHardwareCatalog();
        notifyBoardCatalogUpdated();
    },

    updateBoardIndex: async (): Promise<string> => {
        if (!isTauri) return 'Not connected';
        try {
            const res = await invoke<string>('update_board_index');
            await adkPackages.invalidateHardwareCatalog();
            notifyBoardCatalogUpdated();
            return res;
        } catch (e) {
            return `Error: ${e}`;
        }
    },

    upgradeBoardPackages: async (packageId?: string): Promise<string> => {
        if (!isTauri) return 'Not connected';
        try {
            const res = await invoke<string>('upgrade_board_packages', { packageId: packageId || null });
            await adkPackages.invalidateHardwareCatalog();
            notifyBoardCatalogUpdated();
            return res;
        } catch (e) {
            return `Error: ${e}`;
        }
    },

    getConnectedBoardInfo: async (port?: string): Promise<ConnectedBoardInfo[]> => {
        if (!isTauri) return [];
        try {
            return await invoke<ConnectedBoardInfo[]>('get_connected_board_info', { port: port || null });
        } catch {
            return [];
        }
    },

    burnBootloader: async (fqbn: string, port?: string | null, programmer?: string | null): Promise<CliActionResult> => {
        if (!isTauri) return { success: false, stdout: '', stderr: 'Not connected' };
        return invoke<CliActionResult>('burn_bootloader', {
            fqbn,
            port: port || null,
            programmer: programmer || null
        });
    },

    exportCompiledBinary: async (path: string, fqbn: string, outputDir?: string | null): Promise<CliActionResult> => {
        if (!isTauri) return { success: false, stdout: '', stderr: 'Not connected' };
        return invoke<CliActionResult>('export_compiled_binary', {
            path,
            fqbn,
            outputDir: outputDir || null
        });
    },

    searchBoardPackages: async (query?: string, filters?: any): Promise<any[]> => {
        if (!isTauri) return adkPackages.getStoredPreviewPlatforms();
        const limit = filters?.limit || 50;
        const offset = filters?.offset || 0;
        const dedupeKey = `pkg_search_${query || ''}_${limit}_${offset}`;
        return deduplicatedInvoke(dedupeKey, async () => {
            try {
                const raw = await invoke<any[]>('search_platforms_index', { query: query || '', limit, offset });
                const data = (raw || []).map(p => ({
                    ...p,
                    name: formatPlatformName(p.id, p.name),
                    author: p.author || 'Arduino',
                    boards: Array.isArray(p.boards) ? p.boards : []
                }));
                if (!query && offset === 0 && data.length > 0) {
                    writeStoredJson(STORAGE_CACHED_PREVIEW_PLATFORMS, data);
                }
                return data;
            } catch {
                return adkPackages.getStoredPreviewPlatforms();
            }
        });
    },

    getInstalledPlatforms: async (): Promise<any[]> => {
        if (!isTauri) return adkPackages.getStoredInstalledPlatforms();
        return deduplicatedInvoke('get_installed_platforms', async () => {
            try {
                const raw = await invoke<any[]>('get_installed_platforms');
                const fresh = (raw || []).map(p => ({
                    ...p,
                    name: formatPlatformName(p.id, p.name),
                    author: p.author || 'Arduino',
                    boards: Array.isArray(p.boards) ? p.boards : []
                }));
                if (fresh.length > 0) {
                    writeStoredJson(STORAGE_CACHED_INSTALLED_PLATFORMS, fresh);
                }
                return fresh;
            } catch {
                return adkPackages.getStoredInstalledPlatforms();
            }
        });
    },

    warmHardwareCatalog: async (): Promise<void> => {
        if (!isTauri) return;
        return deduplicatedInvoke('warm_hardware_catalog', async () => {
            try {
                await invoke('warm_hardware_catalog');
            } catch {}
        });
    },

    invalidateHardwareCatalog: async (): Promise<void> => {
        if (!isTauri) return;
        try {
            await invoke('invalidate_hardware_catalog');
            searchCache.clear();
        } catch {}
    },

    getInstalledLibrariesDetailed: async (): Promise<any[]> => {
        if (!isTauri) return readStoredJson<any[]>(STORAGE_CACHED_INSTALLED_LIBS) || [];
        return deduplicatedInvoke('get_installed_libraries_detailed', async () => {
            try {
                const fresh = await invoke<any[]>('get_installed_libraries_detailed');
                if (Array.isArray(fresh) && fresh.length > 0) {
                    writeStoredJson(STORAGE_CACHED_INSTALLED_LIBS, fresh);
                }
                return fresh;
            } catch {
                return readStoredJson<any[]>(STORAGE_CACHED_INSTALLED_LIBS) || [];
            }
        });
    },

    installBoardPackage: async (packageId: string, version?: string, indexUrl?: string): Promise<string> => {
        if (!isTauri) return 'Not connected';
        try {
            const res = await invoke<string>('install_board_package', {
                packageId,
                version: version || null,
                indexUrl: indexUrl || null
            });
            await adkPackages.invalidateHardwareCatalog();
            notifyBoardCatalogUpdated();
            void adkPackages.getInstalledPlatforms();
            return res || `Successfully installed ${packageId}`;
        } catch (e: any) {
            return `Error: ${e}`;
        }
    },

    uninstallBoardPackage: async (packageId: string): Promise<string> => {
        if (!isTauri) return 'Not connected';
        try {
            await invoke('uninstall_board_package', { packageId });
            await adkPackages.invalidateHardwareCatalog();
            notifyBoardCatalogUpdated();
            const current = adkPackages.getStoredInstalledPlatforms();
            const updated = current.filter(p => p.id?.toLowerCase() !== packageId.toLowerCase());
            writeStoredJson(STORAGE_CACHED_INSTALLED_PLATFORMS, updated);
            void adkPackages.getInstalledPlatforms();
            return `Successfully uninstalled ${packageId}`;
        } catch (e: any) {
            return `Error: ${e}`;
        }
    }
};
