import { useCallback, useEffect, useState } from 'react';
import { isTauriRuntime, tauriInvoke } from '../ipc/tauriClient';

export type EcadVcsDomain = 'schematic' | 'pcb';

export interface EcadGitTrackedFileInfo {
    name: string;
    size_bytes: number;
}

export interface EcadGitVersionEntry {
    version_number: number;
    short_tag: string;
    date_version_label: string;
    commit_hash: string;
    short_hash: string;
    summary: string;
    timestamp_ms: number;
    exact_time_label: string;
    files: EcadGitTrackedFileInfo[];
    is_current: boolean;
}

export interface EcadGitHistoryState {
    domain: string;
    project_root: string;
    git_dir: string;
    total_versions: number;
    current_version: number;
    current_tag: string;
    current_date_label: string;
    current_commit_hash: string | null;
    can_undo: boolean;
    can_redo: boolean;
    undo_target_tag: string | null;
    redo_target_tag: string | null;
    versions: EcadGitVersionEntry[];
    restored_primary_file: string | null;
    restored_primary_text: string | null;
}

export interface EcadGitExportResult {
    version_number: number;
    date_version_label: string;
    target_dir: string;
    exported_files: string[];
}

type VcsListener = (state: EcadGitHistoryState) => void;
const listenersByKey = new Map<string, Set<VcsListener>>();
const cacheByKey = new Map<string, EcadGitHistoryState>();

function makeKey(projectRoot: string, domain: EcadVcsDomain): string {
    return `${projectRoot.trim().toLowerCase()}::${domain}`;
}

function notifyVcsState(projectRoot: string, domain: EcadVcsDomain, state: EcadGitHistoryState): void {
    const key = makeKey(projectRoot, domain);
    cacheByKey.set(key, state);
    const set = listenersByKey.get(key);
    if (set) {
        for (const fn of set) {
            try {
                fn(state);
            } catch {
                // ignore listener error
            }
        }
    }
}

export async function fetchEcadGitHistory(
    projectRoot: string,
    domain: EcadVcsDomain,
    recordIfDirty = true,
    summary?: string
): Promise<EcadGitHistoryState | null> {
    if (!projectRoot || !isTauriRuntime()) return null;
    try {
        const res = await tauriInvoke<EcadGitHistoryState>('ecad_git_history', {
            projectRoot,
            domain,
            recordIfDirty,
            summary: summary ?? null,
        });
        if (res) {
            notifyVcsState(projectRoot, domain, res);
        }
        return res;
    } catch (err) {
        console.warn('[ecadGitVcsService] fetchEcadGitHistory failed:', err);
        return null;
    }
}

export async function commitEcadGitSnapshot(
    projectRoot: string,
    domain: EcadVcsDomain,
    summary: string
): Promise<EcadGitHistoryState | null> {
    if (!projectRoot || !isTauriRuntime()) return null;
    try {
        const res = await tauriInvoke<EcadGitHistoryState>('ecad_git_commit', {
            projectRoot,
            domain,
            summary,
        });
        if (res) {
            notifyVcsState(projectRoot, domain, res);
        }
        return res;
    } catch (err) {
        console.warn('[ecadGitVcsService] commitEcadGitSnapshot failed:', err);
        return null;
    }
}

export async function undoEcadGitDomain(
    projectRoot: string,
    domain: EcadVcsDomain
): Promise<EcadGitHistoryState | null> {
    if (!projectRoot || !isTauriRuntime()) return null;
    try {
        const res = await tauriInvoke<EcadGitHistoryState>('ecad_git_undo', {
            projectRoot,
            domain,
        });
        if (res) {
            notifyVcsState(projectRoot, domain, res);
        }
        return res;
    } catch (err) {
        console.warn('[ecadGitVcsService] undoEcadGitDomain failed:', err);
        return null;
    }
}

export async function redoEcadGitDomain(
    projectRoot: string,
    domain: EcadVcsDomain
): Promise<EcadGitHistoryState | null> {
    if (!projectRoot || !isTauriRuntime()) return null;
    try {
        const res = await tauriInvoke<EcadGitHistoryState>('ecad_git_redo', {
            projectRoot,
            domain,
        });
        if (res) {
            notifyVcsState(projectRoot, domain, res);
        }
        return res;
    } catch (err) {
        console.warn('[ecadGitVcsService] redoEcadGitDomain failed:', err);
        return null;
    }
}

export async function checkoutEcadGitVersion(
    projectRoot: string,
    domain: EcadVcsDomain,
    commitHashOrTag: string
): Promise<EcadGitHistoryState | null> {
    if (!projectRoot || !isTauriRuntime()) return null;
    try {
        const res = await tauriInvoke<EcadGitHistoryState>('ecad_git_checkout_version', {
            projectRoot,
            domain,
            commitHash: commitHashOrTag,
        });
        if (res) {
            notifyVcsState(projectRoot, domain, res);
        }
        return res;
    } catch (err) {
        console.warn('[ecadGitVcsService] checkoutEcadGitVersion failed:', err);
        return null;
    }
}

export async function exportEcadGitVersionCopy(
    projectRoot: string,
    domain: EcadVcsDomain,
    commitHashOrTag: string,
    targetDir: string
): Promise<EcadGitExportResult | null> {
    if (!projectRoot || !targetDir || !isTauriRuntime()) return null;
    return await tauriInvoke<EcadGitExportResult>('ecad_git_export_version_copy', {
        projectRoot,
        domain,
        commitHash: commitHashOrTag,
        targetDir,
    });
}

export function useEcadGitVcs(
    projectRoot: string | null | undefined,
    domain: EcadVcsDomain,
    dependencyToken?: unknown
) {
    const key = projectRoot ? makeKey(projectRoot, domain) : '';
    const [historyState, setHistoryState] = useState<EcadGitHistoryState | null>(() =>
        key ? cacheByKey.get(key) ?? null : null
    );
    const [isBusy, setIsBusy] = useState(false);

    const refreshHistory = useCallback(
        async (recordIfDirty = true, summary?: string) => {
            if (!projectRoot) {
                setHistoryState(null);
                return null;
            }
            return await fetchEcadGitHistory(projectRoot, domain, recordIfDirty, summary);
        },
        [projectRoot, domain]
    );

    useEffect(() => {
        if (!projectRoot || !key) {
            setHistoryState(null);
            return;
        }
        const cached = cacheByKey.get(key);
        if (cached) setHistoryState(cached);

        let set = listenersByKey.get(key);
        if (!set) {
            set = new Set();
            listenersByKey.set(key, set);
        }
        const listener: VcsListener = (next) => {
            setHistoryState(next);
        };
        set.add(listener);

        void fetchEcadGitHistory(projectRoot, domain, true);

        return () => {
            set?.delete(listener);
        };
    }, [projectRoot, domain, key, dependencyToken]);

    return {
        historyState,
        isBusy,
        setIsBusy,
        refreshHistory,
    };
}
