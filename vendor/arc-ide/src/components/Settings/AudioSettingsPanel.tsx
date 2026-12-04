import React, { useState, useEffect } from 'react';
import { Mic, MicOff, Volume2, VolumeX } from 'lucide-react';
import { soundService } from '../../services/soundService';
import { LiquidSwitch } from '../ui/LiquidSwitch';
import { TaperedVolumeSlider } from '../ui/TaperedVolumeSlider';

export const AudioSettingsPanel: React.FC = () => {
    const [enabled, setEnabled] = useState(soundService.isEnabled());
    const [volume, setVolume] = useState(Math.round(soundService.getVolume() * 100));
    const [boardEvents, setBoardEvents] = useState(soundService.isBoardEventsEnabled());
    const [buildEvents, setBuildEvents] = useState(soundService.isBuildEventsEnabled());
    const [agentCompletion, setAgentCompletion] = useState(soundService.isAgentCompletionEnabled());
    const [agentBgOnly, setAgentBgOnly] = useState(soundService.isAgentBackgroundOnly());
    const [echoEvents, setEchoEvents] = useState(soundService.isEchoEventsEnabled());

    useEffect(() => {
        const handleUpdate = () => {
            setEnabled(soundService.isEnabled());
            setVolume(Math.round(soundService.getVolume() * 100));
            setBoardEvents(soundService.isBoardEventsEnabled());
            setBuildEvents(soundService.isBuildEventsEnabled());
            setAgentCompletion(soundService.isAgentCompletionEnabled());
            setAgentBgOnly(soundService.isAgentBackgroundOnly());
            setEchoEvents(soundService.isEchoEventsEnabled());
        };
        window.addEventListener('arc-sound-settings-changed', handleUpdate);
        return () => window.removeEventListener('arc-sound-settings-changed', handleUpdate);
    }, []);

    const handleToggleMaster = (val: boolean) => {
        setEnabled(val);
        soundService.setEnabled(val);
    };

    const handleVolumeChange = (val: number) => {
        const rounded = Math.round(val);
        setVolume(rounded);
        soundService.setVolume(rounded / 100);
    };

    const handleToggleBoard = (val: boolean) => {
        setBoardEvents(val);
        soundService.setBoardEventsEnabled(val);
    };

    const handleToggleBuild = (val: boolean) => {
        setBuildEvents(val);
        soundService.setBuildEventsEnabled(val);
    };

    const handleToggleAgent = (val: boolean) => {
        setAgentCompletion(val);
        soundService.setAgentCompletionEnabled(val);
    };

    const handleToggleAgentBg = (val: boolean) => {
        setAgentBgOnly(val);
        soundService.setAgentBackgroundOnly(val);
    };

    const handleToggleEcho = (val: boolean) => {
        setEchoEvents(val);
        soundService.setEchoEventsEnabled(val);
    };

    return (
        <div className="space-y-4 select-none">
            {/* Master Volume & Toggle Card */}
            <div className="rounded-xl bg-card p-4 shadow-card border-none">
                <div className="flex items-center justify-between pb-3">
                    <h2 className="text-[14px] font-semibold text-text-primary tracking-tight">Audio Cues</h2>
                    <LiquidSwitch
                        size="sm"
                        checked={enabled}
                        onCheckedChange={handleToggleMaster}
                        aria-label="Audio Cues"
                        iconOn={<Volume2 className="h-2.5 w-2.5 text-primary-bright" />}
                        iconOff={<VolumeX className="h-2.5 w-2.5 text-icon-muted" />}
                    />
                </div>

                <div className="pt-2">
                    <div className="flex items-center justify-between text-[13px] font-medium text-text-secondary mb-5">
                        <span>Master Volume</span>
                    </div>
                    <TaperedVolumeSlider
                        value={volume}
                        min={0}
                        max={100}
                        step={1}
                        onChange={handleVolumeChange}
                        disabled={!enabled}
                        formatValue={(v) => `${Math.round(v)}%`}
                        accent="blue"
                        ariaLabel="Master Volume"
                    />
                </div>
            </div>

            {/* Agent / AI Completion Audio Card */}
            <div className="rounded-xl bg-card p-4 shadow-card border-none space-y-3">
                <div className="flex items-center justify-between">
                    <h2 className="text-[14px] font-semibold text-text-primary tracking-tight">Agent Completion Chime</h2>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => soundService.play('agent_completed', true)}
                            className="h-7 px-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-medium transition-colors flex items-center gap-1 cursor-pointer border-0 shadow-card"
                        >
                            <span className="material-symbols-outlined text-[14px]">play_arrow</span>
                            <span>Test</span>
                        </button>
                        <LiquidSwitch
                            size="sm"
                            checked={agentCompletion}
                            onCheckedChange={handleToggleAgent}
                            accentColor="violet"
                            aria-label="Agent Completion Chime"
                        />
                    </div>
                </div>

                {agentCompletion && (
                    <div className="pt-1 flex items-center justify-between">
                        <span className="text-[12px] font-medium text-text-secondary">Background Window Only</span>
                        <LiquidSwitch
                            size="sm"
                            checked={agentBgOnly}
                            onCheckedChange={handleToggleAgentBg}
                            aria-label="Background Window Only"
                        />
                    </div>
                )}
            </div>

            {/* Board Hardware Connect / Disconnect Card */}
            <div className="rounded-xl bg-card p-4 shadow-card border-none">
                <div className="flex items-center justify-between">
                    <h2 className="text-[14px] font-semibold text-text-primary tracking-tight">Board Connect & Disconnect</h2>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => soundService.play('device_connected', true)}
                            className="h-7 px-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-medium transition-colors flex items-center gap-1 cursor-pointer border-0 shadow-card"
                        >
                            <span className="material-symbols-outlined text-[14px]">arrow_upward</span>
                            <span>Connect</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => soundService.play('device_disconnected', true)}
                            className="h-7 px-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-medium transition-colors flex items-center gap-1 cursor-pointer border-0 shadow-card"
                        >
                            <span className="material-symbols-outlined text-[14px]">arrow_downward</span>
                            <span>Disconnect</span>
                        </button>
                        <LiquidSwitch
                            size="sm"
                            checked={boardEvents}
                            onCheckedChange={handleToggleBoard}
                            accentColor="emerald"
                            aria-label="Board Connect & Disconnect Sounds"
                        />
                    </div>
                </div>
            </div>

            {/* Build & Flash Feedback Card */}
            <div className="rounded-xl bg-card p-4 shadow-card border-none">
                <div className="flex items-center justify-between">
                    <h2 className="text-[14px] font-semibold text-text-primary tracking-tight">Build & Flash Sounds</h2>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => soundService.play('build_success', true)}
                            className="h-7 px-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-medium transition-colors flex items-center gap-1 cursor-pointer border-0 shadow-card"
                        >
                            <span className="material-symbols-outlined text-[14px]">verified</span>
                            <span>Build</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => soundService.play('upload_success', true)}
                            className="h-7 px-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-medium transition-colors flex items-center gap-1 cursor-pointer border-0 shadow-card"
                        >
                            <span className="material-symbols-outlined text-[14px]">file_upload</span>
                            <span>Flash</span>
                        </button>
                        <LiquidSwitch
                            size="sm"
                            checked={buildEvents}
                            onCheckedChange={handleToggleBuild}
                            aria-label="Build & Flash Sounds"
                        />
                    </div>
                </div>
            </div>

            {/* Echo Voice Agent Launch & Close Card */}
            <div className="rounded-xl bg-card p-4 shadow-card border-none">
                <div className="flex items-center justify-between">
                    <h2 className="text-[14px] font-semibold text-text-primary tracking-tight">Echo Voice Agent</h2>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => soundService.play('echo_launch', true)}
                            className="h-7 px-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-medium transition-colors flex items-center gap-1 cursor-pointer border-0 shadow-card"
                        >
                            <span className="material-symbols-outlined text-[14px]">play_arrow</span>
                            <span>Launch</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => soundService.play('echo_message_sent', true)}
                            className="h-7 px-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-medium transition-colors flex items-center gap-1 cursor-pointer border-0 shadow-card"
                        >
                            <span className="material-symbols-outlined text-[14px]">send</span>
                            <span>Sent</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => soundService.play('echo_close', true)}
                            className="h-7 px-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-medium transition-colors flex items-center gap-1 cursor-pointer border-0 shadow-card"
                        >
                            <span className="material-symbols-outlined text-[14px]">close</span>
                            <span>Close</span>
                        </button>
                        <LiquidSwitch
                            size="sm"
                            checked={echoEvents}
                            onCheckedChange={handleToggleEcho}
                            aria-label="Echo Voice Agent Sounds"
                            iconOn={<Mic className="h-2.5 w-2.5 text-primary-bright" />}
                            iconOff={<MicOff className="h-2.5 w-2.5 text-icon-muted" />}
                        />
                    </div>
                </div>
            </div>
        </div>
    );
};

export default AudioSettingsPanel;
