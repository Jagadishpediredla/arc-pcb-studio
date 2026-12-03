import { useState, useCallback, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';

// Matches native `arduino-cli board details --format json` output

export interface ConfigValue {
    value: string;
    value_label: string;
    selected: boolean;
}

export interface ConfigOption {
    option: string;        // e.g., "UploadSpeed", "PartitionScheme", "pnum"
    option_label: string;  // e.g., "Upload Speed", "Partition Scheme", "Board part number"
    values: ConfigValue[];
}

export interface Programmer {
    id: string;
    name: string;
    platform: string;
}

export interface BoardPackageMeta {
    name: string;
    maintainer?: string;
    website_url?: string;
}

export interface BoardPlatformMeta {
    id: string;
    name?: string;
    installed?: string;
    latest?: string;
}

export interface BoardDetails {
    fqbn: string;
    name: string;
    version?: string;
    config_options: ConfigOption[];
    programmers: Programmer[];
    default_programmer_id?: string;
    debugging_supported?: boolean;
    package?: BoardPackageMeta | null;
    platform?: BoardPlatformMeta | null;
    build_properties?: Record<string, string>;
}

export interface SelectedOptions {
    [optionId: string]: string;
}

export function extractBaseFqbn(fqbn?: string): string {
    if (!fqbn) return '';
    const parts = fqbn.trim().split(':');
    return parts.length >= 3 ? parts.slice(0, 3).join(':') : fqbn.trim();
}

export function buildFqbnString(baseFqbn: string, selectedOptions: SelectedOptions, details?: BoardDetails | null): string {
    const base = extractBaseFqbn(baseFqbn);
    if (!base) return '';
    const entries = Object.entries(selectedOptions).filter(([k, v]) => k && v);
    if (entries.length === 0) return base;

    // Include options that are valid for this board (if details loaded)
    const validKeys = details?.config_options
        ? new Set(details.config_options.map((o) => o.option))
        : null;

    const filtered = validKeys ? entries.filter(([k]) => validKeys.has(k)) : entries;
    if (filtered.length === 0) return base;

    const configStr = filtered.map(([k, v]) => `${k}=${v}`).join(',');
    return `${base}:${configStr}`;
}

export function getDefaultOptionsMap(details?: BoardDetails | null): SelectedOptions {
    const defaults: SelectedOptions = {};
    if (details?.config_options) {
        details.config_options.forEach((opt) => {
            const selectedValue = opt.values.find((v) => v.selected);
            defaults[opt.option] = selectedValue?.value || opt.values[0]?.value || '';
        });
    }
    return defaults;
}

const getStorageKey = (fqbn: string) => `arc-ide-board-config-${extractBaseFqbn(fqbn).replace(/:/g, '_')}`;
const getDetailsStorageKey = (fqbn: string) => `arc-ide-board-details-v2-${extractBaseFqbn(fqbn).replace(/:/g, '_')}`;

interface PersistedConfig {
    selectedOptions: SelectedOptions;
    selectedProgrammer: string | null;
}

const boardConfigRequestCache = new Map<string, Promise<BoardDetails>>();
const boardDetailsMemoryCache = new Map<string, BoardDetails>();
const verifiedInSession = new Set<string>();

export function clearBoardConfigCaches() {
    boardDetailsMemoryCache.clear();
    verifiedInSession.clear();
    if (typeof localStorage !== 'undefined') {
        try {
            Object.keys(localStorage).forEach((k) => {
                if (k.startsWith('arc-ide-board-details-')) {
                    localStorage.removeItem(k);
                }
            });
        } catch {}
    }
}

const readCachedBoardDetails = (fqbn?: string): BoardDetails | null => {
    const base = extractBaseFqbn(fqbn);
    if (!base) return null;
    const mem = boardDetailsMemoryCache.get(base);
    if (mem) return mem;
    if (typeof localStorage === 'undefined') return null;
    try {
        const raw = localStorage.getItem(getDetailsStorageKey(base));
        if (raw) {
            const parsed = JSON.parse(raw) as BoardDetails;
            if (parsed && parsed.fqbn) {
                boardDetailsMemoryCache.set(base, parsed);
                return parsed;
            }
        }
    } catch {}
    return null;
};

const readPersistedSelections = (fqbn?: string): PersistedConfig | null => {
    const base = extractBaseFqbn(fqbn);
    if (!base || typeof localStorage === 'undefined') return null;
    try {
        const stored = localStorage.getItem(getStorageKey(base));
        if (stored) {
            return JSON.parse(stored) as PersistedConfig;
        }
    } catch {}
    return null;
};

async function fetchBoardDetailsFromCli(queryFqbn: string): Promise<BoardDetails> {
    let request = boardConfigRequestCache.get(queryFqbn);
    if (!request) {
        request = invoke<BoardDetails>('get_board_config_options', { fqbn: queryFqbn }).finally(() => {
            boardConfigRequestCache.delete(queryFqbn);
        }) as Promise<BoardDetails>;
        boardConfigRequestCache.set(queryFqbn, request);
    }
    return request;
}

export async function warmBoardConfig(fqbn?: string): Promise<BoardDetails | null> {
    const base = extractBaseFqbn(fqbn);
    if (!base) return null;
    if (verifiedInSession.has(base)) {
        return readCachedBoardDetails(base);
    }
    try {
        const details = await fetchBoardDetailsFromCli(base);
        if (details && details.fqbn) {
            boardDetailsMemoryCache.set(base, details);
            verifiedInSession.add(base);
            try {
                localStorage.setItem(getDetailsStorageKey(base), JSON.stringify(details));
            } catch {}
        }
        return details;
    } catch {
        return readCachedBoardDetails(base);
    }
}

export const useBoardConfig = (fqbn: string | undefined) => {
    const baseFqbn = extractBaseFqbn(fqbn);
    const [boardDetails, setBoardDetails] = useState<BoardDetails | null>(() => readCachedBoardDetails(baseFqbn));
    const [selectedOptions, setSelectedOptions] = useState<SelectedOptions>(() => {
        const persisted = readPersistedSelections(baseFqbn);
        if (persisted?.selectedOptions) return persisted.selectedOptions;
        return getDefaultOptionsMap(readCachedBoardDetails(baseFqbn));
    });
    const [selectedProgrammer, setSelectedProgrammer] = useState<string | null>(() => {
        const persisted = readPersistedSelections(baseFqbn);
        if (persisted?.selectedProgrammer) return persisted.selectedProgrammer;
        const details = readCachedBoardDetails(baseFqbn);
        return details?.default_programmer_id || details?.programmers?.[0]?.id || null;
    });
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [refreshNonce, setRefreshNonce] = useState(0);
    const latestOptionsRef = useRef<SelectedOptions>(selectedOptions);
    latestOptionsRef.current = selectedOptions;

    const savePersistedConfig = useCallback((fqbnKey: string, config: PersistedConfig) => {
        try {
            localStorage.setItem(getStorageKey(fqbnKey), JSON.stringify(config));
        } catch {}
    }, []);

    // Listen for global board catalog / core updates to flush stale cached details
    useEffect(() => {
        const handleCatalogUpdate = () => {
            clearBoardConfigCaches();
            setRefreshNonce((n) => n + 1);
        };
        window.addEventListener('arc-board-catalog-updated', handleCatalogUpdate);
        return () => window.removeEventListener('arc-board-catalog-updated', handleCatalogUpdate);
    }, []);

    useEffect(() => {
        if (!baseFqbn) {
            setBoardDetails(null);
            setSelectedOptions({});
            setSelectedProgrammer(null);
            return;
        }

        const cachedDetails = readCachedBoardDetails(baseFqbn);
        const persisted = readPersistedSelections(baseFqbn);

        const applyDetails = (details: BoardDetails, saveToCache: boolean) => {
            if (saveToCache) {
                boardDetailsMemoryCache.set(baseFqbn, details);
                verifiedInSession.add(baseFqbn);
                try {
                    localStorage.setItem(getDetailsStorageKey(baseFqbn), JSON.stringify(details));
                } catch {}
            }
            setBoardDetails(details);

            const defaults = getDefaultOptionsMap(details);
            if (persisted?.selectedOptions) {
                const validated: SelectedOptions = {};
                details.config_options.forEach((opt) => {
                    const savedVal = persisted.selectedOptions[opt.option];
                    validated[opt.option] = opt.values.some((v) => v.value === savedVal)
                        ? savedVal
                        : defaults[opt.option] || '';
                });
                setSelectedOptions(validated);
            } else {
                setSelectedOptions(defaults);
            }

            if (persisted?.selectedProgrammer && details.programmers?.some((p) => p.id === persisted.selectedProgrammer)) {
                setSelectedProgrammer(persisted.selectedProgrammer);
            } else if (details.default_programmer_id) {
                setSelectedProgrammer(details.default_programmer_id);
            } else if (details.programmers?.length > 0) {
                setSelectedProgrammer(details.programmers[0].id);
            } else {
                setSelectedProgrammer(null);
            }
        };

        if (cachedDetails) {
            applyDetails(cachedDetails, false);
            if (verifiedInSession.has(baseFqbn) && refreshNonce === 0) {
                return;
            }
        }

        let cancelled = false;
        const fetchConfig = async () => {
            if (!cachedDetails) setIsLoading(true);
            setError(null);
            try {
                // Pass persisted options when querying so interdependent options (e.g. STM32 pnum) load accurately
                const queryTarget = persisted?.selectedOptions && Object.keys(persisted.selectedOptions).length > 0
                    ? buildFqbnString(baseFqbn, persisted.selectedOptions)
                    : baseFqbn;
                let details: BoardDetails;
                try {
                    details = await fetchBoardDetailsFromCli(queryTarget);
                } catch {
                    details = await fetchBoardDetailsFromCli(baseFqbn);
                }
                if (cancelled) return;
                applyDetails(details, true);
            } catch (err) {
                if (cancelled) return;
                setError(String(err));
                if (!cachedDetails) setBoardDetails(null);
            } finally {
                if (!cancelled) setIsLoading(false);
            }
        };

        const timer = setTimeout(() => {
            if (!cancelled) void fetchConfig();
        }, cachedDetails ? 150 : 250);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [baseFqbn, refreshNonce]);

    // Persist selections whenever options or programmer change
    useEffect(() => {
        if (baseFqbn && (Object.keys(selectedOptions).length > 0 || selectedProgrammer)) {
            savePersistedConfig(baseFqbn, {
                selectedOptions,
                selectedProgrammer
            });
        }
    }, [baseFqbn, selectedOptions, selectedProgrammer, savePersistedConfig]);

    const selectOption = useCallback((optionId: string, value: string) => {
        const next = { ...latestOptionsRef.current, [optionId]: value };
        latestOptionsRef.current = next;
        setSelectedOptions(next);
        // Re-query arduino-cli board details with updated FQBN in background so dependent options & build_properties stay in sync
        if (baseFqbn) {
            const updatedFqbn = buildFqbnString(baseFqbn, next);
            void fetchBoardDetailsFromCli(updatedFqbn)
                .then((freshDetails) => {
                    if (freshDetails && freshDetails.fqbn) {
                        boardDetailsMemoryCache.set(baseFqbn, freshDetails);
                        setBoardDetails(freshDetails);
                    }
                })
                .catch(() => {});
        }
    }, [baseFqbn]);

    const selectProgrammerById = useCallback((programmerId: string) => {
        setSelectedProgrammer(programmerId);
    }, []);

    const resetToDefaults = useCallback(() => {
        if (!boardDetails) return;
        const defaults = getDefaultOptionsMap(boardDetails);
        setSelectedOptions(defaults);
        const defaultProg = boardDetails.default_programmer_id || boardDetails.programmers?.[0]?.id || null;
        setSelectedProgrammer(defaultProg);
        if (baseFqbn) {
            savePersistedConfig(baseFqbn, { selectedOptions: defaults, selectedProgrammer: defaultProg });
            void fetchBoardDetailsFromCli(baseFqbn)
                .then((fresh) => {
                    if (fresh && fresh.fqbn) {
                        boardDetailsMemoryCache.set(baseFqbn, fresh);
                        setBoardDetails(fresh);
                    }
                })
                .catch(() => {});
        }
    }, [boardDetails, baseFqbn, savePersistedConfig]);

    const refreshBoardConfig = useCallback(() => {
        if (!baseFqbn) return;
        boardDetailsMemoryCache.delete(baseFqbn);
        verifiedInSession.delete(baseFqbn);
        try {
            localStorage.removeItem(getDetailsStorageKey(baseFqbn));
        } catch {}
        setRefreshNonce((n) => n + 1);
    }, [baseFqbn]);

    const getFullFQBN = useCallback(() => {
        return buildFqbnString(baseFqbn, latestOptionsRef.current, boardDetails);
    }, [baseFqbn, boardDetails, selectedOptions]);

    return {
        boardDetails,
        selectedOptions,
        selectOption,
        selectedProgrammer,
        selectProgrammerById,
        resetToDefaults,
        refreshBoardConfig,
        isLoading,
        error,
        getFullFQBN
    };
};
