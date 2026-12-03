/**
 * ARC Voice Engines (On-Device Offline & Optional Cloud)
 *
 * - STT: Moonshine v2 English Streaming (Standalone ONNX Runtime, on-device)
 * - TTS: Phonon 31M (pure-Rust streaming neural TTS, default & sole local TTS)
 */

export * from './whistleService';
export * from './turnEndDetector';
export * from './voiceTurnCoordinator';
export * from './echoTelemetry';
export * from './echoContextBuilder';
export * from './voiceCapability';
export * from './cloudTtsPreferences';
export * from './localTtsPreferences';
export * from './clauseStreamBuffer';
export * from './cloudAudioPlayer';
export * from './voiceResponseDispatcher';
export * from './phononService';
