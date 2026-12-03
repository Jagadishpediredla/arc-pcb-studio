import { safeLocalStorageSet } from '../utils/lifecycleDisposable';
import { arcConfigManager } from './config/arcConfigManager';
/**
 * SoundService - Zero-Dependency Web Audio API Sound Synthesizer
 * 
 * Provides instant, zero-latency tactile audio feedback for key IDE events:
 * - Build Success / Build Error
 * - Upload / Flash Success
 * - Hardware Port Connected / Disconnected (USB & Bluetooth)
 * - Agent / AI Response Completed (reminds user when in background)
 * - System Alert / Warning
 * 
 * 100% offline, requires 0 external audio files (.mp3/.wav), 0 download overhead.
 */

export type SoundCue =
  | 'build_success'
  | 'build_error'
  | 'upload_success'
  | 'device_connected'
  | 'device_disconnected'
  | 'agent_completed'
  | 'echo_launch'
  | 'echo_close'
  | 'echo_message_sent'
  | 'alert';

class SoundService {
  private ctx: AudioContext | null = null;
  private enabled: boolean = true;
  private volume: number = 0.3; // Safe comfortable default
  private soundBoardEvents: boolean = true;
  private soundBuildEvents: boolean = true;
  private soundAgentCompletion: boolean = true;
  private soundAgentBackgroundOnly: boolean = true;
  private soundEchoEvents: boolean = true;

  constructor() {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('arc_audio_cues_enabled');
      this.enabled = stored !== null ? stored === 'true' : true;
      
      const storedVol = localStorage.getItem('arc_audio_cues_volume');
      if (storedVol !== null) {
        const v = parseFloat(storedVol);
        if (!isNaN(v) && v >= 0 && v <= 1) this.volume = v;
      }

      const storedBoard = localStorage.getItem('arc_sound_board_events');
      this.soundBoardEvents = storedBoard !== null ? storedBoard === 'true' : true;

      const storedBuild = localStorage.getItem('arc_sound_build_events');
      this.soundBuildEvents = storedBuild !== null ? storedBuild === 'true' : true;

      const storedAgent = localStorage.getItem('arc_sound_agent_completion');
      this.soundAgentCompletion = storedAgent !== null ? storedAgent === 'true' : true;

      const storedBgOnly = localStorage.getItem('arc_sound_agent_background_only');
      this.soundAgentBackgroundOnly = storedBgOnly !== null ? storedBgOnly === 'true' : true;

      const storedEcho = localStorage.getItem('arc_sound_echo_events');
      this.soundEchoEvents = storedEcho !== null ? storedEcho === 'true' : true;
    }

    arcConfigManager.subscribe((cfg) => {
      if (!cfg?.audio) return;
      const nextEnabled = Boolean(cfg.audio.master_enabled);
      const nextVol = Math.max(0, Math.min(1, Number(cfg.audio.volume ?? 80) / 100));
      const nextBoard = Boolean(cfg.audio.board_events);
      const nextBuild = Boolean(cfg.audio.build_events);
      const nextAgent = Boolean(cfg.audio.agent_completion);
      const nextBgOnly = Boolean(cfg.audio.agent_background_only);
      const nextEcho = Boolean(cfg.audio.echo_events);
      const changed =
        this.enabled !== nextEnabled ||
        Math.abs(this.volume - nextVol) > 0.001 ||
        this.soundBoardEvents !== nextBoard ||
        this.soundBuildEvents !== nextBuild ||
        this.soundAgentCompletion !== nextAgent ||
        this.soundAgentBackgroundOnly !== nextBgOnly ||
        this.soundEchoEvents !== nextEcho;
      if (changed) {
        this.enabled = nextEnabled;
        this.volume = nextVol;
        this.soundBoardEvents = nextBoard;
        this.soundBuildEvents = nextBuild;
        this.soundAgentCompletion = nextAgent;
        this.soundAgentBackgroundOnly = nextBgOnly;
        this.soundEchoEvents = nextEcho;
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('arc-sound-settings-changed'));
        }
      }
    });
  }

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      } catch (e) {
        console.warn('[SoundService] AudioContext not supported:', e);
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    arcConfigManager.set('audio', 'master_enabled', enabled);
    if (typeof window !== 'undefined') {
      safeLocalStorageSet('arc_audio_cues_enabled', enabled ? 'true' : 'false');
      window.dispatchEvent(new CustomEvent('arc-sound-settings-changed'));
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    arcConfigManager.set('audio', 'volume', Math.round(this.volume * 100), { debounceMs: 120 });
    if (typeof window !== 'undefined') {
      safeLocalStorageSet('arc_audio_cues_volume', this.volume.toString());
      window.dispatchEvent(new CustomEvent('arc-sound-settings-changed'));
    }
  }

  public isBoardEventsEnabled(): boolean {
    return this.soundBoardEvents;
  }

  public setBoardEventsEnabled(enabled: boolean): void {
    this.soundBoardEvents = enabled;
    arcConfigManager.set('audio', 'board_events', enabled);
    if (typeof window !== 'undefined') {
      safeLocalStorageSet('arc_sound_board_events', enabled ? 'true' : 'false');
      window.dispatchEvent(new CustomEvent('arc-sound-settings-changed'));
    }
  }

  public isBuildEventsEnabled(): boolean {
    return this.soundBuildEvents;
  }

  public setBuildEventsEnabled(enabled: boolean): void {
    this.soundBuildEvents = enabled;
    arcConfigManager.set('audio', 'build_events', enabled);
    if (typeof window !== 'undefined') {
      safeLocalStorageSet('arc_sound_build_events', enabled ? 'true' : 'false');
      window.dispatchEvent(new CustomEvent('arc-sound-settings-changed'));
    }
  }

  public isAgentCompletionEnabled(): boolean {
    return this.soundAgentCompletion;
  }

  public setAgentCompletionEnabled(enabled: boolean): void {
    this.soundAgentCompletion = enabled;
    arcConfigManager.set('audio', 'agent_completion', enabled);
    if (typeof window !== 'undefined') {
      safeLocalStorageSet('arc_sound_agent_completion', enabled ? 'true' : 'false');
      window.dispatchEvent(new CustomEvent('arc-sound-settings-changed'));
    }
  }

  public isAgentBackgroundOnly(): boolean {
    return this.soundAgentBackgroundOnly;
  }

  public setAgentBackgroundOnly(bgOnly: boolean): void {
    this.soundAgentBackgroundOnly = bgOnly;
    arcConfigManager.set('audio', 'agent_background_only', bgOnly);
    if (typeof window !== 'undefined') {
      safeLocalStorageSet('arc_sound_agent_background_only', bgOnly ? 'true' : 'false');
      window.dispatchEvent(new CustomEvent('arc-sound-settings-changed'));
    }
  }

  public isEchoEventsEnabled(): boolean {
    return this.soundEchoEvents;
  }

  public setEchoEventsEnabled(enabled: boolean): void {
    this.soundEchoEvents = enabled;
    arcConfigManager.set('audio', 'echo_events', enabled);
    if (typeof window !== 'undefined') {
      safeLocalStorageSet('arc_sound_echo_events', enabled ? 'true' : 'false');
      window.dispatchEvent(new CustomEvent('arc-sound-settings-changed'));
    }
  }

  /**
   * Play agent completion chime (checks background focus unless force=true)
   */
  public playAgentCompleted(force: boolean = false): void {
    if (!this.enabled || this.volume <= 0) return;
    if (!this.soundAgentCompletion) return;

    if (this.soundAgentBackgroundOnly && !force) {
      const isBackground = typeof document !== 'undefined' && (document.hidden || !document.hasFocus());
      if (!isBackground) {
        // User is actively focused on this window right now, skip sound cue
        return;
      }
    }

    this.play('agent_completed', true);
  }

  /**
   * Play a synthesized audio cue
   */
  public play(cue: SoundCue, force: boolean = false): void {
    if (!this.enabled || this.volume <= 0) return;

    if (!force) {
      if ((cue === 'device_connected' || cue === 'device_disconnected') && !this.soundBoardEvents) {
        return;
      }
      if ((cue === 'build_success' || cue === 'build_error' || cue === 'upload_success') && !this.soundBuildEvents) {
        return;
      }
      if ((cue === 'echo_launch' || cue === 'echo_close' || cue === 'echo_message_sent') && !this.soundEchoEvents) {
        return;
      }
      if (cue === 'agent_completed') {
        this.playAgentCompleted(false);
        return;
      }
    }

    const ctx = this.getContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;
      switch (cue) {
        case 'build_success':
          this.playTriad(ctx, now, [523.25, 659.25, 783.99], 0.09, 'sine'); // C5 -> E5 -> G5
          break;

        case 'build_error':
          this.playChime(ctx, now, 311.13, 0.12, 'sawtooth'); // Eb4
          this.playChime(ctx, now + 0.1, 233.08, 0.25, 'sine'); // Bb3
          break;

        case 'upload_success':
          this.playChime(ctx, now, 880, 0.07, 'sine'); // A5
          this.playChime(ctx, now + 0.08, 1174.66, 0.18, 'sine'); // D6
          break;

        case 'device_connected':
          this.playChirp(ctx, now, 440, 880, 0.14, 'triangle');
          break;

        case 'device_disconnected':
          this.playChirp(ctx, now, 880, 440, 0.14, 'triangle');
          break;

        case 'agent_completed':
          // Dual-tone futuristic soft chime: E5 (659Hz) -> A5 (880Hz)
          this.playChime(ctx, now, 659.25, 0.12, 'sine');
          this.playChime(ctx, now + 0.08, 880.00, 0.28, 'sine');
          break;

        case 'echo_launch':
          // Crystalline ascending "ti-ding" chime: A5 (880Hz) -> E6 (1318.51Hz)
          this.playChime(ctx, now, 880.00, 0.075, 'sine');
          this.playChime(ctx, now + 0.065, 1318.51, 0.26, 'sine');
          break;

        case 'echo_close':
          // Soft descending close chime: G5 (783.99Hz) -> D5 (587.33Hz)
          this.playChime(ctx, now, 783.99, 0.075, 'sine');
          this.playChime(ctx, now + 0.065, 587.33, 0.20, 'sine');
          break;

        case 'echo_message_sent':
          // Crisp "ti-ding" sent confirmation: B5 (987.77Hz) -> F#6 (1479.98Hz)
          this.playChime(ctx, now, 987.77, 0.055, 'sine');
          this.playChime(ctx, now + 0.05, 1479.98, 0.16, 'sine');
          break;

        case 'alert':
          this.playChime(ctx, now, 587.33, 0.08, 'sine');
          this.playChime(ctx, now + 0.1, 587.33, 0.12, 'sine');
          break;
      }
    } catch (e) {
      console.warn('[SoundService] Playback error:', e);
    }
  }

  /**
   * Plays a single synthesized musical chime with envelope
   */
  private playChime(
    ctx: AudioContext,
    startTime: number,
    freq: number,
    duration: number,
    type: OscillatorType = 'sine'
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    const peakVol = this.volume * 0.4;
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakVol, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  /**
   * Plays a sequence of notes with smooth overlapping envelope
   */
  private playTriad(
    ctx: AudioContext,
    startTime: number,
    notes: number[],
    stepTime: number,
    type: OscillatorType = 'sine'
  ): void {
    notes.forEach((freq, idx) => {
      const noteStart = startTime + idx * stepTime;
      const duration = idx === notes.length - 1 ? 0.28 : 0.14;
      this.playChime(ctx, noteStart, freq, duration, type);
    });
  }

  /**
   * Frequency pitch slide for device connect/disconnect
   */
  private playChirp(
    ctx: AudioContext,
    startTime: number,
    fromFreq: number,
    toFreq: number,
    duration: number,
    type: OscillatorType = 'triangle'
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(fromFreq, startTime);
    osc.frequency.exponentialRampToValueAtTime(toFreq, startTime + duration);

    const peakVol = this.volume * 0.35;
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakVol, startTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }
}

export const soundService = new SoundService();
