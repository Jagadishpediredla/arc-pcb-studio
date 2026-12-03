import React, { useState, useRef, useEffect, useCallback } from 'react';
import { whistleService, getStoredSttEngine, VoiceEngineMode } from '../../../services/voice/whistleService';
import { requestLocalVoiceModelsModal } from '../../Modals/LocalVoiceDownloadModal';
import { arcToast } from '../../../utils/toast';
import { moveCaretToEnd } from './chatInputTokens';

interface UseChatInputVoiceProps {
    segments: (string | any)[];
    updateLastSegment: (text: string) => void;
    inputRef: React.RefObject<HTMLTextAreaElement | null>;
}

export const useChatInputVoice = ({
    segments,
    updateLastSegment,
    inputRef,
}: UseChatInputVoiceProps) => {
    const [isDictating, setIsDictating] = useState(false);
    const [dictationInterimText, setDictationInterimText] = useState('');
    const [recordingSeconds, setRecordingSeconds] = useState(0);
    const [voiceMode, setVoiceMode] = useState<VoiceEngineMode>(() => getStoredSttEngine());
    const dictationBaseTextRef = useRef('');
    const latestInterimRef = useRef('');
    const isDictatingRef = useRef(false);
    const isStoppingRef = useRef(false);

    const renderInterimTextToDOM = useCallback((text: string) => {
        if (!inputRef.current) return;
        const el = inputRef.current as any;
        const base = dictationBaseTextRef.current;
        const prefix = base ? `${base.trimEnd()} ` : '';
        const escapeHtml = (str: string) =>
            str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

        el.innerHTML =
            escapeHtml(prefix) +
            `<span class="text-text-secondary opacity-75 font-normal" data-dictation-interim="true">${escapeHtml(text)}</span>`;

        const placeholder = el.parentElement?.querySelector('[data-placeholder="true"]') as HTMLElement | null;
        if (placeholder) placeholder.style.display = 'none';

        // Position cursor at the very end trailing the latest transcribed word
        moveCaretToEnd(el);
    }, [inputRef]);

    useEffect(() => {
        isDictatingRef.current = isDictating;
    }, [isDictating]);

    // Listen for engine preference changes
    useEffect(() => {
        const handleEngineChanged = (e: any) => {
            if (e.detail?.mode) {
                setVoiceMode(e.detail.mode);
            }
        };
        window.addEventListener('arc-stt-engine-changed', handleEngineChanged);
        window.addEventListener('arc-voice-engine-changed', handleEngineChanged);
        return () => {
            window.removeEventListener('arc-stt-engine-changed', handleEngineChanged);
            window.removeEventListener('arc-voice-engine-changed', handleEngineChanged);
        };
    }, []);

    // Active recording timer
    useEffect(() => {
        if (!isDictating) {
            isStoppingRef.current = false;
        setRecordingSeconds(0);
            return;
        }
        setRecordingSeconds(0);
        const timer = setInterval(() => {
            setRecordingSeconds(prev => prev + 1);
        }, 1000);
        return () => clearInterval(timer);
    }, [isDictating]);

    const stopAndGetFinalText = useCallback(async (): Promise<string> => {
        if (isStoppingRef.current) return latestInterimRef.current.trim();
        if (!isDictating && !isDictatingRef.current && !whistleService.getIsRecording()) return '';
        isStoppingRef.current = true;

        // Mark recording as stopped in ref so audio stops, but keep isDictating until text replaces the grey text
        isDictatingRef.current = false;
        setRecordingSeconds(0);

        let final = '';
        try {
            final = await whistleService.stopRecording();
        } catch (err: any) {
            console.error('[Whistle] Error stopping recording:', err);
            const msg = err?.message || String(err);
            const modeLabel = getStoredSttEngine() === 'local' ? 'Local STT' : 'Cloud STT';
            arcToast.error(`${modeLabel} failed: ${msg}`);
        }

        // Prioritize final offline/cloud transcription; if empty or failed, fallback to latest accumulated interim text
        const textToAppend = (final && final.trim()) ? final.trim() : latestInterimRef.current.trim();
        let fullResult = textToAppend;
        if (textToAppend) {
            const base = dictationBaseTextRef.current.trim();
            fullResult = base ? `${base} ${textToAppend}` : textToAppend;
            updateLastSegment(fullResult);

            // Directly inject into the contentEditable DOM element to prevent focus-drop or empty races
            if (inputRef.current) {
                const el = inputRef.current as any;
                try {
                    el.innerText = fullResult;
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                    moveCaretToEnd(el);
                } catch {
                    try { el.focus(); } catch {}
                }
            }
        } else {
            fullResult = dictationBaseTextRef.current.trim();
        }

        // Atomically clear interim text and transition isDictating to false so there is never an empty gap
        setDictationInterimText('');
        latestInterimRef.current = '';
        dictationBaseTextRef.current = '';
        setIsDictating(false);
        isStoppingRef.current = false;
        inputRef.current?.focus();
        return fullResult;
    }, [isDictating, updateLastSegment, inputRef]);

    const cancelDictation = useCallback(async () => {
        isDictatingRef.current = false;
        setIsDictating(false);
        setRecordingSeconds(0);
        if (inputRef.current) {
            const el = inputRef.current as any;
            try {
                el.innerText = dictationBaseTextRef.current;
                el.dispatchEvent(new Event('input', { bubbles: true }));
            } catch {}
        }
        setDictationInterimText('');
        dictationBaseTextRef.current = '';
        latestInterimRef.current = '';
        try {
            whistleService.cancelRecording();
        } catch (err) {
            console.warn('[Whistle] Cancel notice:', err);
        }
    }, [inputRef]);

    const startDictationNow = async () => {
        const currentMode = getStoredSttEngine();
        setVoiceMode(currentMode);
        const lastSeg = segments[segments.length - 1];
        const baseContent = typeof lastSeg === 'string' ? lastSeg : '';
        dictationBaseTextRef.current = baseContent;
        setDictationInterimText('');
        setIsDictating(true);
        isDictatingRef.current = true;

        if (inputRef.current) {
            moveCaretToEnd(inputRef.current as any);
        }

        try {
            await whistleService.startRecording({
                onInterim: (interim) => {
                    if (!isDictatingRef.current) return;
                    const text = interim || '';
                    latestInterimRef.current = text;
                    setDictationInterimText(text);
                    renderInterimTextToDOM(text);
                },
                onFinal: (final) => {
                    if (!isDictatingRef.current) return;
                    const textToAppend = (final && final.trim()) ? final.trim() : latestInterimRef.current.trim();
                    if (textToAppend) {
                        const base = dictationBaseTextRef.current.trim();
                        const joined = base ? `${base} ${textToAppend}` : textToAppend;
                        updateLastSegment(joined);
                        if (inputRef.current) {
                            const el = inputRef.current as any;
                            try {
                                el.innerText = joined;
                                el.dispatchEvent(new Event('input', { bubbles: true }));
                                moveCaretToEnd(el);
                            } catch {}
                        }
                    }
                    setDictationInterimText('');
                    latestInterimRef.current = '';
                    setIsDictating(false);
                    isDictatingRef.current = false;
                    dictationBaseTextRef.current = '';
                    inputRef.current?.focus();
                },
                onError: (err) => {
                    console.error('[Whistle] Recording error:', err);
                    isDictatingRef.current = false;
                    setIsDictating(false);
                    setDictationInterimText('');
                },
                onStatusChange: (status) => {
                    if (status === 'idle') {
                        isDictatingRef.current = false;
                        setIsDictating(false);
                    }
                }
            });
        } catch (err) {
            console.error('[Whistle] Failed to start recording:', err);
            isDictatingRef.current = false;
            setIsDictating(false);
        }
    };

    const toggleDictation = async () => {
        if (isDictating || isDictatingRef.current) {
            await stopAndGetFinalText();
            return;
        }

        const currentMode = getStoredSttEngine();
        if (currentMode === 'local') {
            const ready = await whistleService.isReady();
            if (!ready) {
                requestLocalVoiceModelsModal({
                    mode: 'stt',
                    onReady: () => {
                        void startDictationNow();
                    },
                });
                return;
            }
        }

        await startDictationNow();
    };

    // Ensure closing or opening Echo Agent immediately aborts any stray dictation recording
    // so background STT never continues writing into the chat input box.
    useEffect(() => {
        const handleAbortDictation = () => {
            if (isDictatingRef.current || whistleService.getIsRecording()) {
                isDictatingRef.current = false;
                setIsDictating(false);
                setRecordingSeconds(0);
                setDictationInterimText('');
                dictationBaseTextRef.current = '';
                latestInterimRef.current = '';
                whistleService.cancelRecording();
            }
        };
        window.addEventListener('arc-echo-agent-closed', handleAbortDictation);
        window.addEventListener('arc-echo-agent-opened', handleAbortDictation);
        window.addEventListener('arc-voice-stop-agent', handleAbortDictation);
        return () => {
            window.removeEventListener('arc-echo-agent-closed', handleAbortDictation);
            window.removeEventListener('arc-echo-agent-opened', handleAbortDictation);
            window.removeEventListener('arc-voice-stop-agent', handleAbortDictation);
            if (whistleService.getIsRecording()) {
                whistleService.cancelRecording();
            }
        };
    }, []);

    const formattedDuration = `${Math.floor(recordingSeconds / 60)}:${(recordingSeconds % 60).toString().padStart(2, '0')}`;

    return {
        isDictating,
        dictationInterimText,
        recordingSeconds,
        formattedDuration,
        voiceMode,
        toggleDictation,
        cancelDictation,
        stopAndGetFinalText,
    };
};
