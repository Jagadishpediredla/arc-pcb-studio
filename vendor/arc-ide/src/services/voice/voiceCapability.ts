import { getStoredTtsEngine } from './whistleService';

/**
 * Returns true only when the user has actively selected Cloud TTS (Gemini Vertex streaming).
 * When 'local' is selected (default), returns false so speech routes to on-device Phonon 31M streaming.
 */
export function shouldRequestCloudTTS(): boolean {
    const engine = getStoredTtsEngine();
    return engine === 'cloud';
}
