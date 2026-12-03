import React, { useState, useEffect, useCallback, useRef } from 'react';
import { motion } from 'framer-motion';
import { invoke } from '@tauri-apps/api/core';
import {
    whistleService,
    getStoredSttEngine,
    setStoredSttEngine,
    getStoredTtsEngine,
    setStoredTtsEngine,
    getWhistlePreferences,
    setWhistlePreferences,
    warmupMoonshineEngine,
    type MoonshineVariant,
    type VoiceEngineMode,
    type WhistleStatus,
} from '../../services/voice/whistleService';
import {
    LOCAL_TTS_SETTINGS_CHANGED_EVENT,
    getStoredLocalTtsVoice,
    setStoredLocalTtsVoice,
} from '../../services/voice/localTtsPreferences';
import {
    GOOGLE_TTS_SETTINGS_CHANGED_EVENT,
    getStoredGoogleTtsSpeed,
    getStoredGoogleTtsVoice,
    setStoredGoogleTtsVoice,
    type GoogleTtsVoiceId,
} from '../../services/voice/cloudTtsPreferences';
import { phononService } from '../../services/voice/phononService';
import { unifiedAudioPlayer, cloudAudioPlayer } from '../../services/voice/cloudAudioPlayer';
import { arcToast } from '../../utils/toast';
import { LocalVoiceDropdown } from './LocalVoiceDropdown';
import { GoogleVoiceDropdown } from './GoogleVoiceDropdown';
import { MoonshineVariantDropdown } from './MoonshineVariantDropdown';
import { MoonshineEcosystemManager } from './MoonshineEcosystemManager';
import { CloudSttStatusCard } from './CloudSttStatusCard';
import { arcConfigManager } from '../../services/config/arcConfigManager';

export interface EchoVoiceSettingsControlsProps {
    compact?: boolean;
    onEngineModeChange?: (mode: VoiceEngineMode) => void;
    onSttEngineChange?: (mode: VoiceEngineMode) => void;
    onTtsEngineChange?: (mode: VoiceEngineMode) => void;
    onStatusRefreshRef?: (fn: () => Promise<void>) => void;
    onCheckingChange?: (checking: boolean) => void;
}

const ReadyTickBadge: React.FC = () => (
    <div
        title="Ready"
        aria-label="Ready"
        className="h-7 w-7 rounded-lg bg-status-success-bg text-accent-emerald flex items-center justify-center shrink-0"
    >
        <span className="material-symbols-outlined text-[15px]">check_circle</span>
    </div>
);

const EngineModeToggle: React.FC<{ value: VoiceEngineMode; onChange: (m: VoiceEngineMode) => void }> = ({ value, onChange }) => (
    <div className="relative flex items-center bg-elevated p-1 rounded-lg border-0 w-[116px] h-7">
        <motion.div
            className="absolute top-1 bottom-1 rounded-md bg-primary shadow-card pointer-events-none"
            initial={false}
            animate={{ left: value === "local" ? "4px" : "calc(50% + 2px)", width: "calc(50% - 6px)" }}
            transition={{ type: "spring", stiffness: 500, damping: 35 }}
        />
        {(["local", "cloud"] as const).map((mode) => (
            <button
                key={mode}
                type="button"
                onClick={() => onChange(mode)}
                className={`relative z-10 flex-1 px-2 py-0.5 text-center rounded-md text-xs font-medium transition-colors border-0 bg-transparent cursor-pointer ${
                    value === mode ? "text-on-primary" : "text-text-secondary hover:text-text-primary"
                }`}
            >
                {mode === "local" ? "Local" : "Cloud"}
            </button>
        ))}
    </div>
);

export const EchoVoiceSettingsControls: React.FC<EchoVoiceSettingsControlsProps> = ({
    compact = false,
    onEngineModeChange,
    onSttEngineChange,
    onTtsEngineChange,
    onStatusRefreshRef,
    onCheckingChange,
}) => {
    const [sttEngine, setSttEngine] = useState<VoiceEngineMode>(getStoredSttEngine());
    const [ttsEngine, setTtsEngine] = useState<VoiceEngineMode>(getStoredTtsEngine());

    const [sttPrefs, setSttPrefs] = useState(getWhistlePreferences());
    const [isSttInstalled, setIsSttInstalled] = useState(false);
    const [isDownloadingStt, setIsDownloadingStt] = useState(false);

    const [isTtsInstalled, setIsTtsInstalled] = useState(false);
    const [isDownloadingTts, setIsDownloadingTts] = useState(false);
    const [isTestingLocalTts, setIsTestingLocalTts] = useState(false);

    const [cloudVoice, setCloudVoice] = useState<GoogleTtsVoiceId>(getStoredGoogleTtsVoice());
    const [isTestingCloudTts, setIsTestingCloudTts] = useState(false);
    const [localVoice, setLocalVoice] = useState(getStoredLocalTtsVoice());

    const warmedKeyRef = useRef<string | null>(null);

    const triggerWarmup = useCallback((variant: MoonshineVariant, includeTts: boolean) => {
        const key = `${variant}:${includeTts ? 'tts' : 'stt'}`;
        if (warmedKeyRef.current === key) return;
        warmedKeyRef.current = key;
        void warmupMoonshineEngine(variant, includeTts).catch(() => {
            warmedKeyRef.current = null;
        });
    }, []);

    const checkStatus = useCallback(async (variantOverride?: MoonshineVariant) => {
        onCheckingChange?.(true);
        const variant = variantOverride ?? getWhistlePreferences().modelVariant;
        try {
            const [stt, tts] = await Promise.all([
                invoke<WhistleStatus>('is_whistle_ready', { modelVariant: variant }).catch(() => null),
                phononService.isReady().catch(() => ({ installed: false })),
            ]);
            const installedStt = Boolean(stt && stt.installed);
            const installedTts = Boolean(tts && tts.installed);
            setIsSttInstalled(installedStt);
            setIsTtsInstalled(installedTts);
            if (installedStt && getStoredSttEngine() === 'local') {
                triggerWarmup(variant, installedTts && getStoredTtsEngine() === 'local');
            }
            if (installedTts && getStoredTtsEngine() === 'local') {
                void phononService.warmup(getStoredLocalTtsVoice());
            }
        } catch (e) {
            console.error('[EchoVoiceSettings] Status check failed:', e);
        } finally {
            onCheckingChange?.(false);
        }
    }, [onCheckingChange, triggerWarmup]);

    useEffect(() => {
        onStatusRefreshRef?.(checkStatus);
    }, [checkStatus, onStatusRefreshRef]);

    useEffect(() => {
        void checkStatus();
    }, [checkStatus]);

    useEffect(() => {
        const onSttChanged = (ev: Event) => {
            const mode = (ev as CustomEvent).detail?.mode as VoiceEngineMode;
            if (mode === 'local' || mode === 'cloud') {
                setSttEngine(mode);
                onSttEngineChange?.(mode);
                onEngineModeChange?.(mode);
            }
        };
        const onTtsChanged = (ev: Event) => {
            const mode = (ev as CustomEvent).detail?.mode as VoiceEngineMode;
            if (mode === 'local' || mode === 'cloud') {
                setTtsEngine(mode);
                onTtsEngineChange?.(mode);
            }
        };
        const onWhistle = () => setSttPrefs(getWhistlePreferences());
        const onLocalVoice = () => setLocalVoice(getStoredLocalTtsVoice());
        const onCloudVoice = () => setCloudVoice(getStoredGoogleTtsVoice());

        const unsubscribeConfig = arcConfigManager.subscribe(() => {
            setSttEngine(getStoredSttEngine());
            setTtsEngine(getStoredTtsEngine());
            setSttPrefs(getWhistlePreferences());
            setLocalVoice(getStoredLocalTtsVoice());
            setCloudVoice(getStoredGoogleTtsVoice());
        });

        window.addEventListener('arc-stt-engine-changed', onSttChanged);
        window.addEventListener('arc-tts-engine-changed', onTtsChanged);
        window.addEventListener('arc-whistle-settings-changed', onWhistle);
        window.addEventListener(LOCAL_TTS_SETTINGS_CHANGED_EVENT, onLocalVoice);
        window.addEventListener(GOOGLE_TTS_SETTINGS_CHANGED_EVENT, onCloudVoice);

        return () => {
            unsubscribeConfig();
            window.removeEventListener('arc-stt-engine-changed', onSttChanged);
            window.removeEventListener('arc-tts-engine-changed', onTtsChanged);
            window.removeEventListener('arc-whistle-settings-changed', onWhistle);
            window.removeEventListener(LOCAL_TTS_SETTINGS_CHANGED_EVENT, onLocalVoice);
            window.removeEventListener(GOOGLE_TTS_SETTINGS_CHANGED_EVENT, onCloudVoice);
        };
    }, [onEngineModeChange, onSttEngineChange, onTtsEngineChange]);

    const handleSelectSttEngine = (mode: VoiceEngineMode) => {
        if (mode === sttEngine) return;
        setSttEngine(mode);
        setStoredSttEngine(mode);
        onSttEngineChange?.(mode);
        onEngineModeChange?.(mode);
        if (mode === 'local' && isSttInstalled) {
            triggerWarmup(sttPrefs.modelVariant, ttsEngine === 'local');
        }
    };

    const handleSelectSttVariant = (variant: MoonshineVariant) => {
        const next = setWhistlePreferences({ modelVariant: variant });
        setSttPrefs(next);
        warmedKeyRef.current = null;
        void checkStatus(variant);
    };

    const handleDownloadStt = async () => {
        setIsDownloadingStt(true);
        try {
            arcToast.info('Downloading Moonshine v2 model...');
            await whistleService.ensureReady(sttPrefs.modelVariant);
            arcToast.success('Speech recognition model ready');
            warmedKeyRef.current = null;
            await checkStatus(sttPrefs.modelVariant);
            setSttEngine('local');
            setStoredSttEngine('local');
            onSttEngineChange?.('local');
        } catch (err: any) {
            arcToast.error(`Download failed: ${err?.message || err}`);
        } finally {
            setIsDownloadingStt(false);
        }
    };

    const handleSelectTtsEngine = (mode: VoiceEngineMode) => {
        if (mode === ttsEngine) return;
        setTtsEngine(mode);
        setStoredTtsEngine(mode);
        onTtsEngineChange?.(mode);
        if (mode === 'local') {
            void phononService.warmup(localVoice);
        }
    };

    const handleSelectLocalVoice = (voiceId: string) => {
        const next = setStoredLocalTtsVoice(voiceId);
        setLocalVoice(next);
        if (isTestingLocalTts) {
            unifiedAudioPlayer.stopLocal();
            setIsTestingLocalTts(false);
        }
        if (isTtsInstalled) {
            void phononService.warmup(next);
        }
    };

    const handleDownloadTts = async () => {
        setIsDownloadingTts(true);
        try {
            arcToast.info('Downloading local voice model...');
            const status = await phononService.ensureInstalled();
            if (status.installed) {
                setIsTtsInstalled(true);
                arcToast.success('Local voice ready');
                void phononService.warmup();
            }
        } catch (err: any) {
            arcToast.error(`Download failed: ${err?.message || err}`);
        } finally {
            setIsDownloadingTts(false);
        }
    };

    const handleTestLocalTts = async () => {
        if (isTestingLocalTts) {
            unifiedAudioPlayer.stopLocal();
            setIsTestingLocalTts(false);
            return;
        }
        unifiedAudioPlayer.unlock();
        unifiedAudioPlayer.stopLocal();
        setIsTestingLocalTts(true);
        try {
            await unifiedAudioPlayer.enqueueLocalSpeech(`Hello, I am ${localVoice}, running directly on device.`, {
                voice: localVoice,
                onEnd: () => setIsTestingLocalTts(false),
                onError: (err) => {
                    setIsTestingLocalTts(false);
                    arcToast.error(`Preview failed: ${err?.message || err}`);
                },
            });
        } catch (err: any) {
            arcToast.error(`Preview failed: ${err?.message || err}`);
            setIsTestingLocalTts(false);
        }
    };

    const handleSelectCloudVoice = (nextVoice: GoogleTtsVoiceId) => {
        setCloudVoice(setStoredGoogleTtsVoice(nextVoice));
    };

    const handleTestCloudTts = async () => {
        if (isTestingCloudTts) {
            cloudAudioPlayer.stopAndCancelCloud();
            setIsTestingCloudTts(false);
            return;
        }
        setIsTestingCloudTts(true);
        try {
            await cloudAudioPlayer.enqueueCloudSpeech(`Hello, I am ${cloudVoice}.`, {
                voice: cloudVoice,
                speed: getStoredGoogleTtsSpeed(),
                onEnd: () => setIsTestingCloudTts(false),
                onError: () => setIsTestingCloudTts(false),
            });
        } catch (err: any) {
            setIsTestingCloudTts(false);
            arcToast.error(`Preview failed: ${err?.message || err}`);
        }
    };

    const cardPad = compact ? "pt-1 px-0" : "p-4";
    const cardBg = compact ? "bg-transparent" : "bg-card rounded-xl border-0 shadow-card";
    const labelCls = compact ? "text-[12.5px] font-medium text-text-secondary" : "text-[13px] font-medium text-text-primary";

    return (
        <div className={compact ? "space-y-4 pt-1" : "space-y-4"}>
            {/* 1. Speech Recognition Section */}
            <div className={`${cardPad} ${cardBg} ${compact ? "space-y-3" : "space-y-3"}`}>
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-7 h-7 rounded-lg bg-elevated flex items-center justify-center text-icon-secondary shrink-0">
                            <span className="material-symbols-outlined text-[16px]">graphic_eq</span>
                        </div>
                        <div className={`${compact ? "text-xs font-semibold text-text-primary" : "text-[13.5px] font-semibold text-text-primary tracking-tight"} whitespace-nowrap`}>
                            Speech Recognition
                        </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        {sttEngine === "local" ? (
                            isSttInstalled ? (
                                <ReadyTickBadge />
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => void handleDownloadStt()}
                                    disabled={isDownloadingStt}
                                    aria-label={isDownloadingStt ? "Downloading speech recognition model" : "Download speech recognition model"}
                                    title={isDownloadingStt ? "Downloading..." : "Download Moonshine v2 model"}
                                    className="h-7 w-7 rounded-lg bg-primary hover:bg-primary-hover text-on-primary transition-colors border-0 flex items-center justify-center cursor-pointer disabled:opacity-50"
                                >
                                    <span className={`material-symbols-outlined text-[15px] ${isDownloadingStt ? "animate-spin" : ""}`}>
                                        {isDownloadingStt ? "progress_activity" : "download"}
                                    </span>
                                </button>
                            )
                        ) : (
                            <ReadyTickBadge />
                        )}

                        <EngineModeToggle value={sttEngine} onChange={handleSelectSttEngine} />
                    </div>
                </div>

                {sttEngine === "local" && compact && (
                    <div className="flex items-center justify-between gap-3 h-8">
                        <span className={labelCls}>Moonshine v2</span>
                        <MoonshineVariantDropdown
                            value={sttPrefs.modelVariant}
                            onChange={handleSelectSttVariant}
                            compact={compact}
                        />
                    </div>
                )}

                {sttEngine === "local" && !compact && (
                    <MoonshineEcosystemManager
                        prefs={sttPrefs}
                        onPrefsChange={setSttPrefs}
                        onInstalledChange={setIsSttInstalled}
                    />
                )}

                {sttEngine === "cloud" && (
                    <CloudSttStatusCard compact={compact} />
                )}
            </div>

            {/* 2. Voice Output Section */}
            <div className={`${compact ? "pt-4 border-t border-border-dim space-y-3" : "p-4 bg-card rounded-xl border-0 shadow-card space-y-3"}`}>
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-7 h-7 rounded-lg bg-elevated flex items-center justify-center text-icon-secondary shrink-0">
                            <span className="material-symbols-outlined text-[16px]">record_voice_over</span>
                        </div>
                        <div className={`${compact ? "text-xs font-semibold text-text-primary" : "text-[13.5px] font-semibold text-text-primary tracking-tight"} whitespace-nowrap`}>
                            Voice Output
                        </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        {ttsEngine === "local" ? (
                            isTtsInstalled ? (
                                <ReadyTickBadge />
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => void handleDownloadTts()}
                                    disabled={isDownloadingTts}
                                    aria-label={isDownloadingTts ? "Downloading local voice model" : "Download local voice model"}
                                    title={isDownloadingTts ? "Downloading..." : "Download local voice model"}
                                    className="h-7 w-7 rounded-lg bg-primary hover:bg-primary-hover text-on-primary transition-colors border-0 flex items-center justify-center cursor-pointer disabled:opacity-50"
                                >
                                    <span className={`material-symbols-outlined text-[15px] ${isDownloadingTts ? "animate-spin" : ""}`}>
                                        {isDownloadingTts ? "progress_activity" : "download"}
                                    </span>
                                </button>
                            )
                        ) : (
                            <ReadyTickBadge />
                        )}

                        <EngineModeToggle value={ttsEngine} onChange={handleSelectTtsEngine} />
                    </div>
                </div>

                {ttsEngine === "local" && (
                    <div className="flex items-center justify-between gap-3 h-8">
                        <span className={labelCls}>Local Voice</span>
                        <div className="flex items-center gap-2">
                            <LocalVoiceDropdown value={localVoice} onChange={handleSelectLocalVoice} compact={compact} />
                            <button
                                type="button"
                                onClick={() => void handleTestLocalTts()}
                                disabled={!isTtsInstalled}
                                aria-label={isTestingLocalTts ? "Stop voice preview" : "Test voice"}
                                title={isTestingLocalTts ? "Stop" : "Test voice"}
                                className="h-8 w-8 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary border-0 shadow-card transition-colors cursor-pointer flex items-center justify-center disabled:opacity-40"
                            >
                                <span className="material-symbols-outlined text-[17px]">
                                    {isTestingLocalTts ? "stop" : "play_arrow"}
                                </span>
                            </button>
                        </div>
                    </div>
                )}

                {ttsEngine === "cloud" && (
                    <div className="flex items-center justify-between gap-3 h-8">
                        <span className={labelCls}>Cloud Voice</span>
                        <div className="flex items-center gap-2">
                            <GoogleVoiceDropdown value={cloudVoice} onChange={handleSelectCloudVoice} compact={compact} />
                            <button
                                type="button"
                                onClick={() => void handleTestCloudTts()}
                                aria-label={isTestingCloudTts ? "Stop voice preview" : "Test voice"}
                                title={isTestingCloudTts ? "Stop" : "Test voice"}
                                className="h-8 w-8 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary border-0 shadow-card transition-colors cursor-pointer flex items-center justify-center"
                            >
                                <span className="material-symbols-outlined text-[17px]">
                                    {isTestingCloudTts ? "stop" : "play_arrow"}
                                </span>
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};
