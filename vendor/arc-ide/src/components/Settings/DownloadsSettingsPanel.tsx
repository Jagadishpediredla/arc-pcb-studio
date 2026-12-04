import React, { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { whistleService, listenMoonshineDownloadProgress, type WhistleStatus } from '../../services/voice/whistleService';
import { phononService } from '../../services/voice/phononService';
import {
    getMcadRuntimeStatus,
    installMcadRuntime,
    uninstallMcadRuntime,
} from '../../services/mcad/mcadRuntimeInstaller';
import { binaryManager } from '../../services/toolchain/binaryManager';
import type { DependencyReport, InstallProgressEvent } from '../../stores/ecad/ecadTypes';
import { useDownloadManagerStore } from '../../stores/downloadManagerStore';
import { arcToast } from '../../utils/toast';

type DependencyId =
    | 'arduino-cli'
    | 'esp32-core'
    | 'kicad'
    | 'mcad'
    | 'stt'
    | 'tts'
    | 'ffmpeg';

type InstallSource = 'system' | 'arc' | 'bundled' | 'missing';

interface DependencyRow {
    id: DependencyId;
    name: string;
    subtitle: string;
    icon: string;
    sizeHint: string;
    source: InstallSource;
    detectedPath?: string;
    details?: string;
    isLoading: boolean;
    canUninstall?: boolean;
}

interface CliCapabilities {
    version: string;
    installed_cores: string[];
}

function isArcManagedPath(p: string | null | undefined): boolean {
    if (!p) return false;
    const norm = p.replace(/\\/g, '/').toLowerCase();
    return norm.includes('/.arc/') || norm.startsWith('~/.arc/');
}

const INITIAL_ROWS: DependencyRow[] = [
    { id: 'arduino-cli', name: 'Arduino CLI', subtitle: 'Firmware compiler & uploader', icon: 'terminal', sizeHint: '~30 MB', source: 'missing', isLoading: true },
    { id: 'esp32-core', name: 'ESP32 Arduino Core', subtitle: 'esp32:esp32 toolchain & esptool', icon: 'memory', sizeHint: '~300 MB', source: 'missing', isLoading: true },
    { id: 'kicad', name: 'KiCad Suite', subtitle: 'Schematic, PCB & 3D rendering', icon: 'developer_board', sizeHint: '~924 MB', source: 'missing', isLoading: true },
    { id: 'mcad', name: '3D CAD Engine', subtitle: 'build123d + OpenCASCADE', icon: 'view_in_ar', sizeHint: '~140 MB', source: 'missing', isLoading: true, canUninstall: true },
    { id: 'stt', name: 'Speech-to-Text', subtitle: 'Moonshine v2 ONNX (offline)', icon: 'mic', sizeHint: '~142 MB', source: 'missing', isLoading: true },
    { id: 'tts', name: 'Local Voice TTS', subtitle: 'Phonon 31M (default offline)', icon: 'record_voice_over', sizeHint: '~45 MB', source: 'missing', isLoading: true },
    { id: 'ffmpeg', name: 'FFmpeg & FFprobe', subtitle: 'Video & media processing', icon: 'movie', sizeHint: '~120 MB', source: 'missing', isLoading: true },
];

export const DownloadsSettingsPanel: React.FC = () => {
    const [rows, setRows] = useState<DependencyRow[]>(INITIAL_ROWS);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [busyId, setBusyId] = useState<DependencyId | null>(null);
    const [progressText, setProgressText] = useState<string>('');
    const [progressPct, setProgressPct] = useState<number | null>(null);

    const patchRow = useCallback((id: DependencyId, patch: Partial<DependencyRow>) => {
        setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    }, []);

    const checkAll = useCallback(async () => {
        setIsRefreshing(true);

        // 1. Arduino CLI + 2. ESP32 Arduino Core
        const checkArduino = async () => {
            try {
                const installed = await invoke<boolean>('check_cli_installed').catch(() => false);
                const cliPath = installed ? await invoke<string>('get_cli_path_cmd').catch(() => '') : '';
                const caps = installed ? await invoke<CliCapabilities>('get_cli_capabilities').catch(() => null) : null;
                patchRow('arduino-cli', {
                    source: installed ? (isArcManagedPath(cliPath) ? 'arc' : 'system') : 'missing',
                    detectedPath: cliPath || undefined,
                    details: caps?.version || (installed ? 'Ready' : undefined),
                    isLoading: false,
                });

                const esp32Core = caps?.installed_cores?.find((c) => c.toLowerCase().startsWith('esp32:esp32'));
                patchRow('esp32-core', {
                    source: esp32Core ? 'system' : 'missing',
                    detectedPath: esp32Core || undefined,
                    details: esp32Core ? 'Arduino15' : installed ? 'Not installed' : 'Requires Arduino CLI',
                    isLoading: false,
                });
            } catch {
                patchRow('arduino-cli', { source: 'missing', isLoading: false });
                patchRow('esp32-core', { source: 'missing', isLoading: false });
            }
        };

        // 3. KiCad Suite
        const checkKiCad = async () => {
            try {
                const report = await invoke<DependencyReport>('ecad_check_dependencies').catch(() => null);
                const kicad = report?.kicad;
                const ready = Boolean(report?.all_required_verified && kicad);
                patchRow('kicad', {
                    source: ready ? (isArcManagedPath(kicad?.kicad_cli_path) ? 'arc' : 'system') : 'missing',
                    detectedPath: kicad?.kicad_cli_path || undefined,
                    details: kicad?.version ? `v${kicad.version}` : undefined,
                    isLoading: false,
                });
            } catch {
                patchRow('kicad', { source: 'missing', isLoading: false });
            }
        };

        // 4. 3D CAD Engine (MCAD)
        const checkMcad = async () => {
            try {
                const st = await getMcadRuntimeStatus();
                patchRow('mcad', {
                    source: st.ready ? (isArcManagedPath(st.python_path || st.env_dir) ? 'arc' : 'system') : 'missing',
                    detectedPath: st.python_path || st.env_dir || undefined,
                    details: st.ready
                        ? [st.build123d_version ? `v${st.build123d_version}` : 'Ready', st.env_size_mb ? `${st.env_size_mb} MB` : '']
                              .filter(Boolean)
                              .join(' · ')
                        : undefined,
                    isLoading: false,
                });
            } catch {
                patchRow('mcad', { source: 'missing', isLoading: false });
            }
        };

        // 6. Moonshine STT
        const checkStt = async () => {
            try {
                const stt = await invoke<WhistleStatus>('is_whistle_ready').catch(() => null);
                const mb = stt?.model_size_bytes ? `${(stt.model_size_bytes / (1024 * 1024)).toFixed(0)} MB` : undefined;
                patchRow('stt', {
                    source: stt?.installed ? 'arc' : 'missing',
                    detectedPath: stt?.installed ? stt.model_path || '~/.arc/stt' : undefined,
                    details: stt?.installed ? mb || 'Ready' : undefined,
                    isLoading: false,
                });
            } catch {
                patchRow('stt', { source: 'missing', isLoading: false });
            }
        };

        // 7. Phonon 31M TTS
        const checkTts = async () => {
            try {
                const tts = await phononService.isReady();
                patchRow('tts', {
                    source: tts.installed ? 'arc' : 'missing',
                    detectedPath: tts.installed ? tts.model_dir || '~/.arc/tts/phonon-31m' : undefined,
                    details: tts.installed ? `${tts.voices?.length || 1} voices` : undefined,
                    isLoading: false,
                });
            } catch {
                patchRow('tts', { source: 'missing', isLoading: false });
            }
        };

        // 8. FFmpeg & FFprobe
        const checkFfmpeg = async () => {
            try {
                const resolved = await binaryManager.resolveBinary('ffmpeg').catch(() => null);
                patchRow('ffmpeg', {
                    source: resolved ? (isArcManagedPath(resolved) ? 'arc' : 'system') : 'missing',
                    detectedPath: resolved || undefined,
                    details: resolved ? 'Ready' : undefined,
                    isLoading: false,
                });
            } catch {
                patchRow('ffmpeg', { source: 'missing', isLoading: false });
            }
        };

        await Promise.all([
            checkArduino(),
            checkKiCad(),
            checkMcad(),
            checkStt(),
            checkTts(),
            checkFfmpeg(),
        ]);
        setIsRefreshing(false);
    }, [patchRow]);

    useEffect(() => {
        void checkAll();
    }, [checkAll]);

    const runInstall = async (id: DependencyId) => {
        const meta = rows.find((r) => r.id === id);
        if (!meta) return;
        setBusyId(id);
        setProgressText('Preparing...');
        setProgressPct(null);

        const startDownload = useDownloadManagerStore.getState().startDownload;
        try {
            await startDownload(
                {
                    id,
                    title: meta.name,
                    subtitle: `${meta.subtitle} · ${meta.sizeHint}`,
                    icon: meta.icon,
                    initialStage: `Starting ${meta.name} setup...`,
                },
                async ({ updateProgress }) => {
                    let unlisten: (() => void) | null = null;
                    try {
                        if (id === 'arduino-cli') {
                            updateProgress({ stage: 'Downloading Arduino CLI...' });
                            await invoke('install_arduino_cli');
                        } else if (id === 'esp32-core') {
                            const cliOk = await invoke<boolean>('check_cli_installed').catch(() => false);
                            if (!cliOk) {
                                updateProgress({ stage: 'Installing Arduino CLI first...', percent: 15 });
                                await invoke('install_arduino_cli');
                            }
                            updateProgress({ stage: 'Installing ESP32 Arduino Core (esp32:esp32)...', percent: 40 });
                            await invoke('install_board_package', { packageId: 'esp32:esp32' });
                        } else if (id === 'kicad') {
                            unlisten = await listen<InstallProgressEvent>('ecad-install-progress', (ev) => {
                                const p = ev.payload;
                                if (!p) return;
                                const pct =
                                    p.total_bytes && p.total_bytes > 0
                                        ? Math.min(99, Math.round((p.downloaded_bytes / p.total_bytes) * 100))
                                        : null;
                                setProgressText(p.message || 'Installing KiCad...');
                                setProgressPct(pct);
                                updateProgress({
                                    stage: p.message || 'Installing KiCad...',
                                    percent: pct,
                                    downloadedBytes: p.downloaded_bytes,
                                    totalBytes: p.total_bytes,
                                });
                            });
                            updateProgress({ stage: 'Downloading Slim KiCad CLI...' });
                            // Slim install omits the ~900 MB 3D model bundle; Fast-CDN fetches only used STEP models on demand
                            await invoke('ecad_install_kicad', { slimNo3dModels: true });
                            updateProgress({ stage: 'Preparing KiCad MCP environment...', percent: 98 });
                            await invoke('ecad_prepare_kicad_mcp_env').catch(() => {});
                        } else if (id === 'mcad') {
                            updateProgress({ stage: 'Installing 3D CAD Engine...' });
                            await installMcadRuntime((ev) => {
                                const pct = typeof ev.percent === 'number' ? ev.percent : null;
                                setProgressText(ev.message || 'Installing CAD...');
                                setProgressPct(pct);
                                updateProgress({
                                    stage: ev.message || 'Installing 3D CAD Engine...',
                                    percent: pct,
                                });
                            });
                        } else if (id === 'stt') {
                            updateProgress({ stage: 'Downloading Moonshine v2 ONNX model...' });
                            const unlistenStt = await listenMoonshineDownloadProgress((p) => {
                                const msg = p.file ? `${p.stage}: ${p.file} (${p.percent}%)` : `${p.stage} (${p.percent}%)`;
                                setProgressText(msg);
                                updateProgress({
                                    stage: msg,
                                    percent: p.percent,
                                    downloadedBytes: p.downloaded_bytes,
                                    totalBytes: p.total_bytes,
                                });
                            });
                            try {
                                await whistleService.ensureReady();
                            } finally {
                                unlistenStt();
                            }
                        } else if (id === 'tts') {
                            updateProgress({ stage: 'Downloading Phonon 31M voice weights...' });
                            const st = await phononService.ensureInstalled();
                            if (!st.installed) throw new Error(st.error || 'Phonon install did not verify');
                            void phononService.warmup();
                        } else if (id === 'ffmpeg') {
                            updateProgress({ stage: 'Downloading FFmpeg & FFprobe...' });
                            await binaryManager.ensureBinary('ffmpeg', (msg) => {
                                setProgressText(msg);
                                updateProgress({ stage: msg });
                            });
                        }
                    } finally {
                        unlisten?.();
                    }
                },
                () => void runInstall(id)
            );
            arcToast.success(`${meta.name} installed`);
            await checkAll();
        } catch (err: any) {
            arcToast.error(`Install failed: ${err?.message || err}`);
        } finally {
            setBusyId(null);
            setProgressText('');
            setProgressPct(null);
        }
    };

    const runUninstallMcad = async () => {
        if (busyId) return;
        setBusyId('mcad');
        setProgressText('Removing 3D CAD Engine...');
        try {
            await uninstallMcadRuntime();
            arcToast.success('3D CAD Engine removed');
            await checkAll();
        } catch (err: any) {
            arcToast.error(`Remove failed: ${err?.message || err}`);
        } finally {
            setBusyId(null);
            setProgressText('');
        }
    };

    const readyCount = rows.filter((r) => r.source !== 'missing').length;

    const renderBadge = (row: DependencyRow) => {
        if (row.isLoading) {
            return (
                <div className="h-8 px-3 rounded-lg bg-panel text-text-secondary text-[12px] flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[14px] animate-spin">progress_activity</span>
                    <span>Checking</span>
                </div>
            );
        }

        if (row.source !== 'missing') {
            return (
                <div className="flex items-center gap-2">
                    <div className="h-8 px-3 rounded-lg bg-status-success-bg text-accent-emerald text-[12px] font-medium flex items-center gap-1.5 border-0">
                        <span className="material-symbols-outlined text-[15px] text-accent-emerald">check_circle</span>
                        <span>Installed</span>
                    </div>
                    {row.canUninstall && row.source === 'arc' && (
                        <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => void runUninstallMcad()}
                            className="h-8 px-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-rose-300 text-[11.5px] font-medium border-0 cursor-pointer disabled:opacity-40 transition-colors"
                            title="Uninstall"
                        >
                            Remove
                        </button>
                    )}
                </div>
            );
        }

        const isRowBusy = busyId === row.id;
        return (
            <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void runInstall(row.id)}
                className="h-8 px-3.5 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-[12px] font-medium transition-colors cursor-pointer border-0 flex items-center gap-1.5 shadow-card"
            >
                <span className={`material-symbols-outlined text-[15px] ${isRowBusy ? 'animate-spin' : ''}`}>
                    {isRowBusy ? 'progress_activity' : 'download'}
                </span>
                <span>
                    {isRowBusy
                        ? progressPct !== null
                            ? `${progressPct}%`
                            : 'Installing'
                        : 'Download'}
                </span>
            </button>
        );
    };

    return (
        <div className="space-y-4">
            {/* Header */}
            <div className="flex items-center justify-between p-4 rounded-xl bg-card border-0 shadow-card">
                <div className="flex items-center gap-3">
                    <h3 className="text-[15px] font-bold text-text-primary tracking-tight">Downloads</h3>
                    <span className="px-2.5 py-0.5 rounded-lg bg-elevated text-[11.5px] font-medium text-text-secondary tabular-nums">
                        {readyCount}/{rows.length}
                    </span>
                </div>
                <button
                    type="button"
                    onClick={() => void checkAll()}
                    disabled={isRefreshing || busyId !== null}
                    className="h-8 px-3 rounded-lg bg-elevated hover:bg-elevated-hover disabled:opacity-50 text-text-primary text-[12px] font-medium transition-colors cursor-pointer border-0 flex items-center gap-1.5 shadow-card"
                >
                    <span className={`material-symbols-outlined text-[15px] ${isRefreshing ? 'animate-spin' : ''}`}>
                        refresh
                    </span>
                    <span>Refresh</span>
                </button>
            </div>

            {/* Dependency List */}
            <div className="space-y-2">
                {rows.map((row) => {
                    const isRowBusy = busyId === row.id;
                    return (
                        <div
                            key={row.id}
                            className="px-4 py-3 rounded-xl bg-card border-0 shadow-card space-y-2 transition-colors hover:bg-card-hover"
                        >
                            <div className="flex items-center justify-between gap-4">
                                <div className="flex items-center gap-3 min-w-0">
                                    <div className="w-8 h-8 rounded-lg bg-panel flex items-center justify-center shrink-0">
                                        <span className="material-symbols-outlined text-[18px] text-icon-secondary">
                                            {row.icon}
                                        </span>
                                    </div>
                                    <h4 className="text-[13.5px] font-semibold text-text-primary tracking-tight truncate">
                                        {row.name}
                                    </h4>
                                </div>

                                <div className="shrink-0">{renderBadge(row)}</div>
                            </div>

                            {/* Live progress bar when active */}
                            {isRowBusy && (
                                <div className="space-y-1 pt-0.5">
                                    <div className="flex items-center justify-between text-[11px] text-text-secondary">
                                        <span className="truncate">{progressText || 'Installing...'}</span>
                                        {progressPct !== null && <span className="font-mono">{progressPct}%</span>}
                                    </div>
                                    <div className="h-1.5 w-full rounded-full bg-panel overflow-hidden">
                                        <div
                                            className="h-full bg-primary transition-all duration-200"
                                            style={{ width: `${progressPct !== null ? Math.max(4, progressPct) : 35}%` }}
                                        />
                                    </div>
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};
