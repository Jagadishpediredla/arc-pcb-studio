import React, { useEffect, useState, useCallback } from 'react';
import { Download, Trash2, Zap, PowerOff, Check } from 'lucide-react';
import {
    type MoonshineDownloadProgress,
    type MoonshineEcosystemStatus,
    type MoonshineEngineStats,
    type MoonshineVariant,
    type WhistleSttPreferences,
    deleteMoonshineModel,
    getMoonshineEcosystemStatus,
    installMoonshineModel,
    listenMoonshineDownloadProgress,
    listenMoonshineStatsUpdated,
    getWhistlePreferences,
    setWhistlePreferences,
    unloadMoonshineEngine,
    warmupMoonshineEngine,
} from '../../services/voice/whistleService';
import { arcToast } from '../../utils/toast';

interface MoonshineEcosystemManagerProps {
    prefs: WhistleSttPreferences;
    onPrefsChange: (next: WhistleSttPreferences) => void;
    onInstalledChange?: (installed: boolean) => void;
}

export const MoonshineEcosystemManager: React.FC<MoonshineEcosystemManagerProps> = ({
    prefs,
    onPrefsChange,
    onInstalledChange,
}) => {
    const [eco, setEco] = useState<MoonshineEcosystemStatus | null>(null);
    const [stats, setStats] = useState<MoonshineEngineStats | null>(null);
    const [progress, setProgress] = useState<MoonshineDownloadProgress | null>(null);
    const [busyTarget, setBusyTarget] = useState<string | null>(null);
    const [isWarming, setIsWarming] = useState(false);

    const refresh = useCallback(async (variantOverride?: MoonshineVariant) => {
        const variant = variantOverride ?? prefs.modelVariant;
        const st = await getMoonshineEcosystemStatus(variant).catch(() => null);
        if (st) {
            setEco(st);
            setStats(st.stats);
            onInstalledChange?.(st.active_installed);
        }
    }, [prefs.modelVariant, onInstalledChange]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    useEffect(() => {
        let unlistenProg: (() => void) | null = null;
        let unlistenStats: (() => void) | null = null;
        void listenMoonshineDownloadProgress((p) => setProgress(p)).then((u) => {
            unlistenProg = u;
        });
        void listenMoonshineStatsUpdated((s) => setStats(s)).then((u) => {
            unlistenStats = u;
        });
        const onRuntimeChanged = () => { void getMoonshineEcosystemStatus(getWhistlePreferences().modelVariant).then((st) => { if (st) { setEco(st); setStats(st.stats); } }); };
        window.addEventListener("arc-moonshine-runtime-changed", onRuntimeChanged);
        return () => {
            unlistenProg?.();
            unlistenStats?.();
            window.removeEventListener("arc-moonshine-runtime-changed", onRuntimeChanged);
        };
    }, []);

    const handleSelectVariant = async (variant: MoonshineVariant, isInstalled: boolean) => {
        const next = setWhistlePreferences({ modelVariant: variant });
        onPrefsChange(next);
        await refresh(variant);
        if (isInstalled) {
            setIsWarming(true);
            try {
                const s = await warmupMoonshineEngine(variant);
                setStats(s);
            } catch (err: any) {
                arcToast.error(`Warmup failed: ${err?.message || err}`);
            } finally {
                setIsWarming(false);
            }
        }
    };

    const handleInstallModel = async (variant: MoonshineVariant) => {
        setBusyTarget(variant);
        try {
            const st = await installMoonshineModel(variant);
            setEco(st);
            const next = setWhistlePreferences({ modelVariant: variant });
            onPrefsChange(next);
            onInstalledChange?.(true);
            arcToast.success(`Moonshine v2 (${variant}) ready`);
            setIsWarming(true);
            const s = await warmupMoonshineEngine(variant);
            setStats(s);
        } catch (err: any) {
            arcToast.error(`Download failed: ${err?.message || err}`);
        } finally {
            setBusyTarget(null);
            setIsWarming(false);
            setProgress(null);
            await refresh(variant);
        }
    };

    const handleDeleteModel = async (variant: MoonshineVariant) => {
        setBusyTarget(`del:${variant}`);
        try {
            const st = await deleteMoonshineModel(variant);
            setEco(st);
            setStats(st.stats);
            onInstalledChange?.(st.active_installed);
            arcToast.info(`Removed Moonshine v2 (${variant})`);
        } catch (err: any) {
            arcToast.error(`Delete failed: ${err?.message || err}`);
        } finally {
            setBusyTarget(null);
        }
    };

    const handleWarmupToggle = async () => {
        if (!eco?.active_installed) return;
        if (stats?.is_warm && stats.active_variant === prefs.modelVariant) {
            const s = await unloadMoonshineEngine();
            setStats(s);
            return;
        }
        setIsWarming(true);
        try {
            const s = await warmupMoonshineEngine(prefs.modelVariant);
            setStats(s);
        } catch (err: any) {
            arcToast.error(`Warmup failed: ${err?.message || err}`);
        } finally {
            setIsWarming(false);
        }
    };

    const isSelectedWarm = Boolean(stats?.is_warm && stats.active_variant === prefs.modelVariant);
    const fmtMs = (v?: number) => (v && v > 0 ? `${Math.round(v)} ms` : '--');
    const fmtTps = (v?: number) => (v && v > 0 ? `${v.toFixed(1)} tok/s` : '--');
    const fmtRtf = (v?: number) => (v && v > 0 ? `${v.toFixed(2)}x` : '--');
    const fmtMbPair = (dl?: number, tot?: number) => {
        if (!tot || tot <= 100) return '';
        return `${(Math.min(dl || 0, tot) / (1024 * 1024)).toFixed(1)} / ${(tot / (1024 * 1024)).toFixed(1)} MB`;
    };

    return (
        <div className="space-y-3 pt-1">
            {/* Live Telemetry Strip */}
            <div className="rounded-lg bg-elevated p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <span
                            className={`h-2 w-2 rounded-full ${
                                isWarming
                                    ? 'bg-amber-400 animate-pulse'
                                    : isSelectedWarm
                                    ? 'bg-emerald-400'
                                    : 'bg-zinc-500'
                            }`}
                        />
                        <span className="text-xs font-medium text-text-primary">
                            {isWarming ? 'Warming' : isSelectedWarm ? 'Warm' : 'Cold'} · {prefs.modelVariant.toUpperCase()}
                        </span>
                    </div>

                    <button
                        type="button"
                        disabled={!eco?.active_installed || isWarming || Boolean(busyTarget)}
                        onClick={() => void handleWarmupToggle()}
                        className="h-6 px-2 rounded-md bg-card hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-medium border-0 shadow-card transition-colors cursor-pointer flex items-center gap-1 disabled:opacity-40"
                    >
                        {isSelectedWarm ? <PowerOff className="h-3 w-3" /> : <Zap className="h-3 w-3" />}
                        <span>{isSelectedWarm ? 'Unload' : 'Warm Up'}</span>
                    </button>
                </div>

                <div className="grid grid-cols-4 gap-2">
                    <div className="rounded-md bg-card px-2.5 py-1.5">
                        <div className="text-[10px] text-text-muted">Warmup</div>
                        <div className="text-xs font-semibold text-text-primary tabular-nums">{fmtMs(stats?.warmup_time_ms)}</div>
                    </div>
                    <div className="rounded-md bg-card px-2.5 py-1.5">
                        <div className="text-[10px] text-text-muted">TTFT</div>
                        <div className="text-xs font-semibold text-text-primary tabular-nums">{fmtMs(stats?.last_ttft_ms)}</div>
                    </div>
                    <div className="rounded-md bg-card px-2.5 py-1.5">
                        <div className="text-[10px] text-text-muted">Decode</div>
                        <div className="text-xs font-semibold text-text-primary tabular-nums">{fmtTps(stats?.last_decode_tps)}</div>
                    </div>
                    <div className="rounded-md bg-card px-2.5 py-1.5">
                        <div className="text-[10px] text-text-muted">RTF</div>
                        <div className="text-xs font-semibold text-text-primary tabular-nums">{fmtRtf(stats?.last_rtf)}</div>
                    </div>
                </div>
            </div>

            {/* Moonshine v2 English Streaming Models */}
            <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-text-muted px-0.5">Moonshine v2 Models</div>
                {(eco?.models || []).map((model) => {
                    const isActive = prefs.modelVariant === model.variant;
                    const isDownloadingThis = busyTarget === model.variant;
                    const mb = model.installed && model.size_bytes > 0
                        ? `${Math.round(model.size_bytes / (1024 * 1024))} MB`
                        : `~${model.approx_size_mb} MB`;

                    return (
                        <div
                            key={model.variant}
                            onClick={() => void handleSelectVariant(model.variant, model.installed)}
                            className={`rounded-lg p-2.5 transition-colors cursor-pointer border-0 ${
                                isActive ? 'bg-elevated shadow-card' : 'bg-card hover:bg-elevated'
                            }`}
                        >
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div
                                        className={`h-4 w-4 rounded-full flex items-center justify-center shrink-0 ${
                                            isActive ? 'bg-primary text-on-primary' : 'bg-elevated text-transparent'
                                        }`}
                                    >
                                        <Check className="h-2.5 w-2.5" />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className="text-xs font-medium text-text-primary">{model.label}</span>
                                            <span className="text-[11px] text-text-muted">{model.params} · {mb} · {model.wer} WER</span>
                                        </div>
                                    </div>
                                </div>

                                <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                                    {model.installed ? (
                                        <>
                                            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-medium">
                                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                                Installed
                                            </span>
                                            <button
                                                type="button"
                                                disabled={Boolean(busyTarget)}
                                                onClick={() => void handleDeleteModel(model.variant)}
                                                title="Delete model"
                                                className="h-7 w-7 rounded-md bg-elevated hover:bg-red-950 text-text-muted hover:text-red-400 border-0 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                        </>
                                    ) : (
                                        <button
                                            type="button"
                                            disabled={Boolean(busyTarget)}
                                            onClick={() => void handleInstallModel(model.variant)}
                                            className="h-7 px-2.5 rounded-md bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-medium border-0 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                                        >
                                            <Download className="h-3 w-3" />
                                            <span>{isDownloadingThis ? `${progress?.percent ?? 0}%` : 'Download'}</span>
                                        </button>
                                    )}
                                </div>
                            </div>

                            {isDownloadingThis && (
                                <div className="mt-2 space-y-1">
                                    <div className="h-1.5 w-full rounded-full bg-card overflow-hidden">
                                        <div
                                            className="h-full bg-primary transition-all duration-150"
                                            style={{ width: `${Math.max(4, progress?.percent ?? 4)}%` }}
                                        />
                                    </div>
                                    <div className="flex justify-between gap-2 text-[10px] text-text-muted">
                                        <span className="truncate">{progress?.stage || 'Starting download...'}</span>
                                        <span className="shrink-0">
                                            {fmtMbPair(progress?.downloaded_bytes, progress?.total_bytes) || progress?.file || ''}
                                        </span>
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
