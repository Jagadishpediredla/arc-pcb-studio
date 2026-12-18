import React, { useCallback, useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { useEcadStore } from '../../stores/ecadStore';
import {
    checkoutEcadGitVersion,
    type EcadGitVersionEntry,
    type EcadVcsDomain,
    exportEcadGitVersionCopy,
    redoEcadGitDomain,
    undoEcadGitDomain,
    useEcadGitVcs,
} from '../../services/ecad/ecadGitVcsService';

const SHORT_MONTHS = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function formatCompactTimestamp(exactTime?: string, fallback?: string): string {
    if (exactTime) {
        const m = exactTime.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
        if (m) {
            const mo = SHORT_MONTHS[Number(m[2]) - 1] ?? m[2];
            return `${mo} ${Number(m[3])}, ${m[4]}:${m[5]}`;
        }
    }
    return fallback ?? '';
}

export const EcadGitHistoryPanel: React.FC = () => {
    const project = useEcadStore((s) => s.project);
    const activeTab = useEcadStore((s) => s.activeTab);
    const refreshActiveProject = useEcadStore((s) => s.refreshActiveProject);
    const renderSchematic = useEcadStore((s) => s.renderSchematic);
    const renderPcb3d = useEcadStore((s) => s.renderPcb3d);
    const renderPcb2d = useEcadStore((s) => s.renderPcb2d);

    // Strictly scoped to the active main screen (no dual Schematic / PCB switcher)
    const domain: EcadVcsDomain = activeTab === 'schematic' ? 'schematic' : 'pcb';
    const [expandedHash, setExpandedHash] = useState<string | null>(null);
    const [manualPathForHash, setManualPathForHash] = useState<string | null>(null);
    const [manualDirInput, setManualDirInput] = useState<string>('');
    const [statusBanner, setStatusBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

    useEffect(() => {
        setExpandedHash(null);
        setManualPathForHash(null);
        setStatusBanner(null);
    }, [domain]);

    const projectRoot = project?.project_root ?? null;
    const depToken =
        domain === 'schematic'
            ? `${project?.root_sch_path ?? ''}::${project?.sch_symbols?.length ?? 0}`
            : `${project?.pcb_path ?? ''}::${project?.pcb_footprints?.length ?? 0}`;

    const { historyState, isBusy, setIsBusy, refreshHistory } = useEcadGitVcs(
        projectRoot,
        domain,
        depToken
    );

    const reloadAfterRestore = useCallback(
        async (
            targetDomain: EcadVcsDomain,
            restoredFile?: string | null,
            restoredText?: string | null
        ) => {
            if (!projectRoot) return;
            if (typeof window !== 'undefined') {
                window.dispatchEvent(
                    new CustomEvent('arc:ecad-vcs-restored', {
                        detail: {
                            domain: targetDomain,
                            projectRoot,
                            restoredFile: restoredFile ?? null,
                            restoredText: restoredText ?? null,
                        },
                    })
                );
            }
            const changedFiles = restoredFile ? [restoredFile] : undefined;
            await refreshActiveProject(true, changedFiles);
            if (targetDomain === 'schematic') {
                await renderSchematic(true, { background: true });
            } else {
                const st = useEcadStore.getState();
                if (st.activeTab === 'pcb_3d') {
                    await renderPcb3d(true, { background: true });
                } else if (st.activeTab === 'pcb_2d') {
                    await renderPcb2d(true);
                }
            }
        },
        [projectRoot, refreshActiveProject, renderPcb2d, renderPcb3d, renderSchematic]
    );

    const handleUndo = useCallback(async () => {
        if (!projectRoot || isBusy || !historyState?.can_undo) return;
        setIsBusy(true);
        setStatusBanner(null);
        try {
            const next = await undoEcadGitDomain(projectRoot, domain);
            if (next) {
                setStatusBanner({
                    kind: 'ok',
                    text: `Restored ${next.current_tag || next.current_date_label}`,
                });
                await reloadAfterRestore(domain, next.restored_primary_file, next.restored_primary_text);
            }
        } catch (err) {
            setStatusBanner({
                kind: 'err',
                text: err instanceof Error ? err.message : String(err),
            });
        } finally {
            setIsBusy(false);
        }
    }, [domain, historyState?.can_undo, isBusy, projectRoot, reloadAfterRestore, setIsBusy]);

    const handleRedo = useCallback(async () => {
        if (!projectRoot || isBusy || !historyState?.can_redo) return;
        setIsBusy(true);
        setStatusBanner(null);
        try {
            const next = await redoEcadGitDomain(projectRoot, domain);
            if (next) {
                setStatusBanner({
                    kind: 'ok',
                    text: `Restored ${next.current_tag || next.current_date_label}`,
                });
                await reloadAfterRestore(domain, next.restored_primary_file, next.restored_primary_text);
            }
        } catch (err) {
            setStatusBanner({
                kind: 'err',
                text: err instanceof Error ? err.message : String(err),
            });
        } finally {
            setIsBusy(false);
        }
    }, [domain, historyState?.can_redo, isBusy, projectRoot, reloadAfterRestore, setIsBusy]);

    const handleRevertToVersion = useCallback(
        async (entry: EcadGitVersionEntry) => {
            if (!projectRoot || isBusy || entry.is_current) return;
            setIsBusy(true);
            setStatusBanner(null);
            try {
                const next = await checkoutEcadGitVersion(projectRoot, domain, entry.commit_hash);
                if (next) {
                    setExpandedHash(null);
                    setStatusBanner({
                        kind: 'ok',
                        text: `Restored ${entry.short_tag}`,
                    });
                    await reloadAfterRestore(domain, next.restored_primary_file, next.restored_primary_text);
                }
            } catch (err) {
                setStatusBanner({
                    kind: 'err',
                    text: err instanceof Error ? err.message : String(err),
                });
            } finally {
                setIsBusy(false);
            }
        },
        [domain, isBusy, projectRoot, reloadAfterRestore, setIsBusy]
    );

    const runExportToFolder = useCallback(
        async (entry: EcadGitVersionEntry, targetFolder: string) => {
            if (!projectRoot || !targetFolder.trim()) return;
            setIsBusy(true);
            setStatusBanner(null);
            try {
                const res = await exportEcadGitVersionCopy(
                    projectRoot,
                    domain,
                    entry.commit_hash,
                    targetFolder.trim()
                );
                if (res) {
                    setManualPathForHash(null);
                    setStatusBanner({
                        kind: 'ok',
                        text: `Saved ${entry.short_tag} copy`,
                    });
                }
            } catch (err) {
                setStatusBanner({
                    kind: 'err',
                    text: err instanceof Error ? err.message : String(err),
                });
            } finally {
                setIsBusy(false);
            }
        },
        [domain, projectRoot, setIsBusy]
    );

    const handlePickFolderAndCopy = useCallback(
        async (entry: EcadGitVersionEntry) => {
            if (!projectRoot || isBusy) return;
            try {
                const selected = await openDialog({
                    directory: true,
                    multiple: false,
                    title: `Save Copy of ${entry.short_tag}`,
                });
                const chosen = Array.isArray(selected) ? selected[0] : selected;
                if (chosen && typeof chosen === 'string') {
                    await runExportToFolder(entry, chosen);
                    return;
                }
            } catch {
                setManualPathForHash(entry.commit_hash);
                setManualDirInput(projectRoot ? `${projectRoot}_copies` : '');
            }
        },
        [isBusy, projectRoot, runExportToFolder]
    );

    const versions = historyState?.versions ?? [];
    const activeEntry = versions.find((v) => v.is_current) ?? versions[0] ?? null;

    return (
        <div className="h-full flex flex-col gap-2.5 select-none overflow-hidden">
            {/* Compact Single-Row Action Bar */}
            <div
                className="rounded-xl bg-[#161B24] px-3 py-2 flex items-center justify-between gap-2 shrink-0"
                style={{ boxShadow: '0 4px 14px rgba(0, 0, 0, 0.32)' }}
            >
                <div className="flex items-center gap-1.5 text-[11px] tabular-nums min-w-0">
                    <span className="font-semibold text-white">
                        {activeEntry?.short_tag ?? '—'}
                    </span>
                    {versions.length > 0 && (
                        <>
                            <span className="text-[#64748B]" aria-hidden="true">·</span>
                            <span className="text-[#94A3B8] whitespace-nowrap">
                                {versions.length} saved
                            </span>
                        </>
                    )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                    <button
                        type="button"
                        disabled={!historyState?.can_undo || isBusy}
                        onClick={() => void handleUndo()}
                        title={
                            historyState?.undo_target_tag
                                ? `Undo to ${historyState.undo_target_tag}`
                                : 'Undo'
                        }
                        className={`h-7 px-2 rounded-lg text-[11px] font-medium tabular-nums flex items-center gap-1 border-0 whitespace-nowrap transition-colors ${
                            historyState?.can_undo && !isBusy
                                ? 'bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white cursor-pointer'
                                : 'bg-[#12161F] text-[#4B5563] cursor-not-allowed'
                        }`}
                    >
                        <span className="material-symbols-outlined text-[14px]">undo</span>
                        {historyState?.undo_target_tag && (
                            <span>{historyState.undo_target_tag}</span>
                        )}
                    </button>

                    <button
                        type="button"
                        disabled={!historyState?.can_redo || isBusy}
                        onClick={() => void handleRedo()}
                        title={
                            historyState?.redo_target_tag
                                ? `Redo to ${historyState.redo_target_tag}`
                                : 'Redo'
                        }
                        className={`h-7 px-2 rounded-lg text-[11px] font-medium tabular-nums flex items-center gap-1 border-0 whitespace-nowrap transition-colors ${
                            historyState?.can_redo && !isBusy
                                ? 'bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white cursor-pointer'
                                : 'bg-[#12161F] text-[#4B5563] cursor-not-allowed'
                        }`}
                    >
                        <span className="material-symbols-outlined text-[14px]">redo</span>
                        {historyState?.redo_target_tag && (
                            <span>{historyState.redo_target_tag}</span>
                        )}
                    </button>

                    <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void refreshHistory(true)}
                        title="Refresh"
                        className="w-7 h-7 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#CBD5E1] hover:text-white flex items-center justify-center border-0 cursor-pointer transition-colors"
                    >
                        <span className="material-symbols-outlined text-[14px]">sync</span>
                    </button>
                </div>
            </div>

            {statusBanner && (
                <div
                    className={`rounded-xl px-3 py-2 text-[11px] flex items-center justify-between gap-2 shrink-0 ${
                        statusBanner.kind === 'ok'
                            ? 'bg-[#181D26] text-[#10B981]'
                            : 'bg-[#26161B] text-[#F87171]'
                    }`}
                    style={{ boxShadow: '0 4px 12px rgba(0, 0, 0, 0.3)' }}
                >
                    <span className="truncate">{statusBanner.text}</span>
                    <button
                        type="button"
                        onClick={() => setStatusBanner(null)}
                        className="text-[#94A3B8] hover:text-white border-0 bg-transparent cursor-pointer shrink-0 flex items-center"
                    >
                        <span className="material-symbols-outlined text-[13px]">close</span>
                    </button>
                </div>
            )}

            {/* Clean Version List */}
            <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 flex flex-col gap-1.5">
                {versions.length === 0 ? (
                    <div
                        className="rounded-xl bg-[#161B24] p-4 text-center text-[11px] text-[#94A3B8]"
                        style={{ boxShadow: '0 4px 14px rgba(0, 0, 0, 0.3)' }}
                    >
                        No versions yet
                    </div>
                ) : (
                    versions.map((v) => {
                        const isExpanded = expandedHash === v.commit_hash;
                        const showManualCopy = manualPathForHash === v.commit_hash;
                        const shortTime = formatCompactTimestamp(
                            v.exact_time_label,
                            v.date_version_label
                        );

                        return (
                            <div
                                key={v.commit_hash}
                                className={`rounded-xl transition-colors shrink-0 ${
                                    v.is_current
                                        ? 'bg-[#222834]'
                                        : 'bg-[#161B24] hover:bg-[#1C222D]'
                                }`}
                                style={{ boxShadow: '0 4px 14px rgba(0, 0, 0, 0.32)' }}
                            >
                                <button
                                    type="button"
                                    onClick={() =>
                                        setExpandedHash((prev) =>
                                            prev === v.commit_hash ? null : v.commit_hash
                                        )
                                    }
                                    className="w-full px-3 py-2.5 text-left flex flex-col gap-1 bg-transparent border-0 cursor-pointer"
                                >
                                    <div className="flex items-center justify-between gap-2 w-full">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span className="text-[12px] font-semibold font-mono tabular-nums text-white shrink-0">
                                                {v.short_tag}
                                            </span>
                                            {v.is_current && (
                                                <span className="text-[11px] font-medium text-[#10B981] whitespace-nowrap">
                                                    Active
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex items-center gap-1 shrink-0">
                                            <span className="text-[11px] text-[#94A3B8] tabular-nums whitespace-nowrap">
                                                {shortTime}
                                            </span>
                                            <span className="material-symbols-outlined text-[15px] text-[#64748B]">
                                                {isExpanded ? 'expand_less' : 'expand_more'}
                                            </span>
                                        </div>
                                    </div>
                                    <span className="text-[11px] text-[#94A3B8] truncate w-full">
                                        {v.summary}
                                    </span>
                                </button>

                                {isExpanded && (
                                    <div
                                        className="px-3 pb-2.5 pt-2 flex flex-col gap-2"
                                        style={{ borderTop: '1px solid rgba(255, 255, 255, 0.06)' }}
                                    >
                                        <div className="flex items-center gap-2">
                                            {!v.is_current && (
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => void handleRevertToVersion(v)}
                                                    className="flex-1 h-8 px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-medium flex items-center justify-center gap-1.5 border-0 cursor-pointer whitespace-nowrap transition-colors"
                                                >
                                                    <span className="material-symbols-outlined text-[14px]">
                                                        restore
                                                    </span>
                                                    <span>Restore</span>
                                                </button>
                                            )}

                                            <button
                                                type="button"
                                                disabled={isBusy}
                                                onClick={() => void handlePickFolderAndCopy(v)}
                                                className={`${
                                                    v.is_current ? 'w-full' : 'flex-1'
                                                } h-8 px-3 rounded-lg bg-[#12161F] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white text-[11px] font-medium flex items-center justify-center gap-1.5 border-0 cursor-pointer whitespace-nowrap transition-colors`}
                                            >
                                                <span className="material-symbols-outlined text-[14px]">
                                                    folder_copy
                                                </span>
                                                <span>Save Copy</span>
                                            </button>
                                        </div>

                                        {showManualCopy && (
                                            <div className="flex flex-col gap-1.5 pt-1">
                                                <input
                                                    type="text"
                                                    value={manualDirInput}
                                                    onChange={(e) =>
                                                        setManualDirInput(e.target.value)
                                                    }
                                                    placeholder="Destination folder path"
                                                    className="h-8 px-2.5 rounded-lg bg-[#12161F] border-0 text-[11px] font-mono text-white outline-none"
                                                />
                                                <div className="flex justify-end gap-1.5">
                                                    <button
                                                        type="button"
                                                        onClick={() => setManualPathForHash(null)}
                                                        className="h-7 px-2.5 rounded-lg bg-[#12161F] text-[11px] text-[#94A3B8] hover:text-white border-0 cursor-pointer"
                                                    >
                                                        Cancel
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            void runExportToFolder(
                                                                v,
                                                                manualDirInput
                                                            )
                                                        }
                                                        className="h-7 px-3 rounded-lg bg-[#2563EB] text-[11px] text-white font-medium border-0 cursor-pointer"
                                                    >
                                                        Save
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })
                )}
            </div>
        </div>
    );
};
