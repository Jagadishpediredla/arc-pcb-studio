import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Cloud, Download, Loader2, Mic, Volume2, X } from 'lucide-react';
import {
    getWhistlePreferences,
    setStoredVoiceEngine,
    whistleService,
    listenMoonshineDownloadProgress,
} from '../../services/voice/whistleService';
import { phononService } from '../../services/voice/phononService';
import { useDownloadManagerStore } from '../../stores/downloadManagerStore';
import { arcToast } from '../../utils/toast';

export type LocalVoiceModalMode = 'stt' | 'echo';

export interface LocalVoiceModalRequest {
    mode: LocalVoiceModalMode;
    onReady?: () => void;
}

const OPEN_EVENT = 'arc-open-local-voice-modal';

export function requestLocalVoiceModelsModal(request: LocalVoiceModalRequest): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent<LocalVoiceModalRequest>(OPEN_EVENT, { detail: request }));
}

export const LocalVoiceDownloadModal: React.FC = () => {
    const [isOpen, setIsOpen] = useState(false);
    const [mode, setMode] = useState<LocalVoiceModalMode>('stt');
    const [isChecking, setIsChecking] = useState(false);
    const [sttInstalled, setSttInstalled] = useState(false);
    const [ttsInstalled, setTtsInstalled] = useState(false);
    const [downloadingStt, setDownloadingStt] = useState(false);
    const [downloadingTts, setDownloadingTts] = useState(false);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const onReadyRef = useRef<(() => void) | undefined>(undefined);

    const refreshStatus = useCallback(async () => {
        setIsChecking(true);
        setErrorMsg(null);
        try {
            const [sttOk, ttsStatus] = await Promise.all([
                whistleService.isReady(),
                phononService.isReady(),
            ]);
            setSttInstalled(sttOk);
            setTtsInstalled(Boolean(ttsStatus.installed));
            return { sttOk, ttsOk: Boolean(ttsStatus.installed) };
        } finally {
            setIsChecking(false);
        }
    }, []);

    useEffect(() => {
        const handler = (ev: Event) => {
            const detail = (ev as CustomEvent<LocalVoiceModalRequest>).detail;
            if (!detail) return;
            setMode(detail.mode);
            onReadyRef.current = detail.onReady;
            setErrorMsg(null);
            setIsOpen(true);
            void refreshStatus();
        };
        window.addEventListener(OPEN_EVENT, handler);
        return () => window.removeEventListener(OPEN_EVENT, handler);
    }, [refreshStatus]);

    const handleClose = useCallback(() => {
        if (downloadingStt || downloadingTts) return;
        setIsOpen(false);
        onReadyRef.current = undefined;
    }, [downloadingStt, downloadingTts]);

    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') handleClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isOpen, handleClose]);

    const downloadStt = async (): Promise<boolean> => {
        setDownloadingStt(true);
        setErrorMsg(null);
        const startDownload = useDownloadManagerStore.getState().startDownload;
        const { modelVariant } = getWhistlePreferences();
        const sizeHint = modelVariant === 'tiny' ? '~45 MB' : modelVariant === 'medium' ? '~269 MB' : '~142 MB';
        try {
            await startDownload(
                {
                    id: 'stt',
                    title: 'Speech-to-Text',
                    subtitle: `Moonshine v2 · ${sizeHint}`,
                    icon: 'mic',
                    initialStage: 'Downloading Moonshine v2 STT model...',
                },
                async ({ updateProgress }) => {
                    updateProgress({ stage: 'Downloading Moonshine v2 ONNX...' });
                    const unlisten = await listenMoonshineDownloadProgress((p) => {
                        updateProgress({
                            stage: p.file ? `${p.stage}: ${p.file}` : p.stage,
                            percent: p.percent,
                            downloadedBytes: p.downloaded_bytes,
                            totalBytes: p.total_bytes,
                        });
                    });
                    try {
                        await whistleService.ensureReady(modelVariant);
                    } finally {
                        unlisten();
                    }
                },
                () => void downloadStt()
            );
            setSttInstalled(true);
            return true;
        } catch (err: any) {
            const msg = err?.message || String(err);
            setErrorMsg(`Speech-to-Text download failed: ${msg}`);
            arcToast.error(`Speech-to-Text download failed: ${msg}`);
            return false;
        } finally {
            setDownloadingStt(false);
        }
    };

    const downloadTts = async (): Promise<boolean> => {
        setDownloadingTts(true);
        setErrorMsg(null);
        const startDownload = useDownloadManagerStore.getState().startDownload;
        try {
            await startDownload(
                {
                    id: 'tts',
                    title: 'Local Voice TTS',
                    subtitle: 'Phonon 31M · ~45 MB',
                    icon: 'record_voice_over',
                    initialStage: 'Downloading Phonon 31M voice weights...',
                },
                async ({ updateProgress }) => {
                    updateProgress({ stage: 'Downloading Phonon 31M ONNX weights...' });
                    const status = await phononService.ensureInstalled();
                    if (!status.installed) {
                        throw new Error(status.error || 'Phonon 31M weights did not verify after download.');
                    }
                    updateProgress({ stage: 'Warming up Phonon 31M...', percent: 95 });
                    void phononService.warmup();
                },
                () => void downloadTts()
            );
            setTtsInstalled(true);
            return true;
        } catch (err: any) {
            const msg = err?.message || String(err);
            setErrorMsg(`Local Voice download failed: ${msg}`);
            arcToast.error(`Local Voice download failed: ${msg}`);
            return false;
        } finally {
            setDownloadingTts(false);
        }
    };

    const needsTts = mode === 'echo';
    const allRequiredReady = sttInstalled && (!needsTts || ttsInstalled);
    const isBusy = downloadingStt || downloadingTts;

    const handlePrimaryAction = async () => {
        const cb = onReadyRef.current;
        if (allRequiredReady) {
            setIsOpen(false);
            onReadyRef.current = undefined;
            cb?.();
            return;
        }

        // Close prompt modal so the unified DownloadProgressModal (with minus-to-header) takes over cleanly
        setIsOpen(false);
        onReadyRef.current = undefined;

        let sttOk = sttInstalled;
        let ttsOk = ttsInstalled;

        if (!sttOk) {
            sttOk = await downloadStt();
            if (!sttOk) return;
        }
        if (needsTts && !ttsOk) {
            ttsOk = await downloadTts();
            if (!ttsOk) return;
        }

        if (sttOk && (!needsTts || ttsOk)) {
            arcToast.success('Local voice models ready');
            cb?.();
        }
    };

    const handleUseCloud = () => {
        setStoredVoiceEngine('cloud');
        const cb = onReadyRef.current;
        setIsOpen(false);
        onReadyRef.current = undefined;
        cb?.();
    };

    if (!isOpen) return null;

    const variant = getWhistlePreferences().modelVariant;
    const sttSizeLabel = variant === 'tiny' ? '~55 MB' : '~145 MB';

    return (
        <div
            className="fixed inset-0 z-[10050] flex items-center justify-center bg-black/65 px-4"
            onClick={handleClose}
        >
            <div
                className="w-full max-w-[420px] rounded-xl bg-[#161B24] border-0 shadow-[0_16px_48px_rgba(0,0,0,0.65)] p-5 space-y-4 text-white"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-lg bg-[#222834] flex items-center justify-center text-[#E2E8F0]">
                            {mode === 'echo' ? <Volume2 className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                        </div>
                        <div>
                            <h3 className="text-[14px] font-semibold text-white tracking-tight">
                                Local Voice Models
                            </h3>
                            <p className="text-[11.5px] text-[#94A3B8]">
                                Free, fast &amp; private on-device
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={handleClose}
                        disabled={isBusy}
                        className="w-7 h-7 rounded-lg bg-transparent hover:bg-[#222834] text-[#94A3B8] hover:text-white flex items-center justify-center border-0 cursor-pointer disabled:opacity-40 transition-colors"
                        aria-label="Close"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                {/* Model rows */}
                <div className="space-y-2.5">
                    {/* Moonshine STT */}
                    <div className="rounded-xl bg-[#1C222D] p-3.5 flex items-center justify-between gap-3 border-0">
                        <div className="flex items-center gap-3 min-w-0">
                            <div className="w-8 h-8 rounded-lg bg-[#262E3D] flex items-center justify-center text-[#CBD5E1] shrink-0">
                                <Mic className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                                <div className="text-[12.5px] font-medium text-white truncate">
                                    Speech-to-Text
                                </div>
                                <div className="text-[11px] text-[#94A3B8]">
                                    Moonshine v2 · {sttSizeLabel}
                                </div>
                            </div>
                        </div>
                        {isChecking ? (
                            <Loader2 className="w-4 h-4 text-[#94A3B8] animate-spin shrink-0" />
                        ) : sttInstalled ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 shrink-0">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Ready
                            </span>
                        ) : (
                            <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                    setIsOpen(false);
                                    void downloadStt();
                                }}
                                className="h-7 px-2.5 rounded-lg bg-[#262E3D] hover:bg-[#313B4F] text-[#E2E8F0] text-[11px] font-medium inline-flex items-center gap-1.5 border-0 cursor-pointer disabled:opacity-50 transition-colors shrink-0"
                            >
                                {downloadingStt ? (
                                    <>
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        Downloading
                                    </>
                                ) : (
                                    <>
                                        <Download className="w-3.5 h-3.5" />
                                        Download
                                    </>
                                )}
                            </button>
                        )}
                    </div>

                    {/* Phonon 31M TTS (required for Echo Agent) */}
                    {needsTts && (
                        <div className="rounded-xl bg-[#1C222D] p-3.5 flex items-center justify-between gap-3 border-0">
                            <div className="flex items-center gap-3 min-w-0">
                                <div className="w-8 h-8 rounded-lg bg-[#262E3D] flex items-center justify-center text-[#CBD5E1] shrink-0">
                                    <Volume2 className="w-4 h-4" />
                                </div>
                                <div className="min-w-0">
                                    <div className="text-[12.5px] font-medium text-white truncate">
                                        Local Voice TTS
                                    </div>
                                    <div className="text-[11px] text-[#94A3B8]">
                                        Phonon 31M · ~45 MB
                                    </div>
                                </div>
                            </div>
                            {isChecking ? (
                                <Loader2 className="w-4 h-4 text-[#94A3B8] animate-spin shrink-0" />
                            ) : ttsInstalled ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 shrink-0">
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    Ready
                                </span>
                            ) : (
                                <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                        setIsOpen(false);
                                        void downloadTts();
                                    }}
                                    className="h-7 px-2.5 rounded-lg bg-[#262E3D] hover:bg-[#313B4F] text-[#E2E8F0] text-[11px] font-medium inline-flex items-center gap-1.5 border-0 cursor-pointer disabled:opacity-50 transition-colors shrink-0"
                                >
                                    {downloadingTts ? (
                                        <>
                                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                            Downloading
                                        </>
                                    ) : (
                                        <>
                                            <Download className="w-3.5 h-3.5" />
                                            Download
                                        </>
                                    )}
                                </button>
                            )}
                        </div>
                    )}
                </div>

                {/* Real error message if download fails */}
                {errorMsg && (
                    <div className="rounded-lg bg-[#2A171B] px-3 py-2 text-[11px] text-rose-300 border-0">
                        {errorMsg}
                    </div>
                )}

                {/* Actions */}
                <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                        type="button"
                        disabled={isBusy}
                        onClick={handleUseCloud}
                        className="h-8 px-3 rounded-lg bg-[#222834] hover:bg-[#2A3242] text-[#CBD5E1] text-[11.5px] font-medium inline-flex items-center gap-1.5 border-0 cursor-pointer disabled:opacity-40 transition-colors"
                    >
                        <Cloud className="w-3.5 h-3.5" />
                        Use Cloud
                    </button>

                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            disabled={isBusy}
                            onClick={handleClose}
                            className="h-8 px-3 rounded-lg bg-transparent hover:bg-[#222834] text-[#94A3B8] hover:text-white text-[11.5px] font-medium border-0 cursor-pointer disabled:opacity-40 transition-colors"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            disabled={isBusy || isChecking}
                            onClick={() => void handlePrimaryAction()}
                            className="h-8 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11.5px] font-medium inline-flex items-center gap-1.5 border-0 cursor-pointer disabled:opacity-50 transition-colors"
                        >
                            {isBusy ? (
                                <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    Installing...
                                </>
                            ) : allRequiredReady ? (
                                'Continue'
                            ) : (
                                <>
                                    <Download className="w-3.5 h-3.5" />
                                    Download &amp; Start
                                </>
                            )}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};
