/**
 * Utility to robustly parse streaming text containing XML-like tags (e.g. <thought>)
 * separating them from the main content while handling partial/incomplete tags
 * to prevent UI glitches.
 */

export type StreamSegment = 
    | { type: 'text'; content: string; isFinished?: boolean }
    | { type: 'thought'; content: string; isFinished?: boolean }
    | { type: 'tool_call'; name: string; args: any; id: string; isFinished?: boolean }
    | { type: 'tool_result'; name: string; result: any; id: string; isFinished?: boolean }
    | { type: 'phase'; name: string; isFinished?: boolean }
    | { type: 'metadata'; content: string; isFinished?: boolean };

export interface ParsedStream {
    segments: StreamSegment[];
    thought: string;   // Legacy: merged thoughts
    content: string;   // Legacy: merged content
}

const DIRECTIVES_MEMO_CACHE = new Map<string, ParsedStream>();
const MAX_MEMO_CACHE = 128;

export function parseStreamedText(fullText: string): ParsedStream {
    if (typeof fullText !== 'string' || !fullText) return { segments: [], thought: '', content: '' };

    // 1. Fast-Path String Guard (Blueprint Item 6):
    // If the text contains no '<', no thoughts or custom directive markers exist at all.
    if (!fullText.includes('<')) {
        return {
            segments: [{ type: 'text', content: fullText, isFinished: false }],
            thought: '',
            content: fullText
        };
    }

    // 2. LRU Memoization Cache for identical chunks
    const cached = DIRECTIVES_MEMO_CACHE.get(fullText);
    if (cached) return cached;

    const segments: StreamSegment[] = [];
    let i = 0;
    let currentText = '';
    let currentThought = '';
    let inThought = false;

    // Tags we look for (using prefix matching for robustness)
    const startMarkers = [
        { prefix: '<thought', type: 'thought' as const },
        { prefix: '<thinking', type: 'thought' as const },
        { prefix: '<think', type: 'thought' as const },
        { prefix: '<thought_metadata', type: 'metadata' as const }
    ];
    const endMarkers = [
        { tag: '</thought>', type: 'thought' as const },
        { tag: '</thinking>', type: 'thought' as const },
        { tag: '</think>', type: 'thought' as const },
        { tag: '</thought_metadata>', type: 'metadata' as const }
    ];

    let currentSegmentType: 'thought' | 'metadata' = 'thought';

    while (i < fullText.length) {
        // --- 1. Detect Special Action Markers: <<TYPE:DATA>> or << TYPE:DATA >> or << TYPE:DATA > ---
        if (fullText.startsWith('<<', i)) {
            let endMarkerIdx = fullText.indexOf('>>', i);
            let endMarkerLen = 2;
            if (endMarkerIdx === -1) {
                const singleEnd = fullText.indexOf('}>', i);
                if (singleEnd !== -1) {
                    endMarkerIdx = singleEnd + 1;
                    endMarkerLen = 1;
                }
            }

            if (endMarkerIdx !== -1) {
                const markerContent = fullText.slice(i + 2, endMarkerIdx).trim();
                const firstColon = markerContent.indexOf(':');
                if (firstColon !== -1) {
                    const type = markerContent.slice(0, firstColon).trim().toUpperCase();
                    const dataRaw = markerContent.slice(firstColon + 1).trim();
                    
                    try {
                        const data = JSON.parse(dataRaw);
                        
                        // Flush current text/thought before the marker
                        if (inThought) {
                            if (currentThought) segments.push({ type: 'thought', content: currentThought });
                            currentThought = '';
                        } else {
                            if (currentText) segments.push({ type: 'text', content: currentText });
                            currentText = '';
                        }

                        if (type === 'TOOL_CALL') {
                            segments.push({ type: 'tool_call', name: data.name, args: data.args, id: data.id, isFinished: true });
                        } else if (type === 'TOOL_RESULT') {
                            segments.push({ type: 'tool_result', name: data.name, result: data.result, id: data.id, isFinished: true });
                        } else if (type === 'PHASE') {
                            segments.push({ type: 'phase', name: data.name, isFinished: true });
                        }
                        
                        i = endMarkerIdx + endMarkerLen;
                        continue;
                    } catch (e) {
                        // Suppress malformed/partial special action markers from leaking to user as raw text
                        if (type === 'PHASE' || type === 'TOOL_CALL' || type === 'TOOL_RESULT') {
                            i = endMarkerIdx + endMarkerLen;
                            continue;
                        }
                    }
                }
            } else {
                // Potential partial marker at the end of stream
                const pending = fullText.slice(i);
                if (/^<<\s*(?:PHASE|TOOL_CALL|TOOL_RESULT)/i.test(pending) || pending === '<' || pending === '<<') {
                    // Suppress partial marker so it never leaks into currentText while streaming
                    i = fullText.length;
                    break;
                }
                break; 
            }
        }

        if (!inThought) {
            // Check if we are at the start of a tag (greedy prefix match)
            let foundStart = false;
            if (fullText[i] === '<') {
                for (const item of startMarkers) {
                    if (fullText.toLowerCase().startsWith(item.prefix, i)) {
                        // We found a start prefix. Now find the closing '>' of the OPENING tag
                        const closeBraceIdx = fullText.indexOf('>', i);
                        if (closeBraceIdx !== -1) {
                            // Complete opening tag found. Flush current text segment.
                            if (currentText) {
                                segments.push({ type: 'text', content: currentText, isFinished: true });
                                currentText = '';
                            }
                            inThought = true;
                            currentSegmentType = item.type;
                            i = closeBraceIdx + 1;
                            foundStart = true;
                            break;
                        } else {
                            // Tag is incomplete (e.g. "<thought"). 
                            // Stop the while loop and let 'finish' handle the remainder as raw text for now.
                            i = fullText.length; 
                            foundStart = true;
                            break;
                        }
                    }
                }
                
                // If it wasn't a known tag, check for generic '<t' or '<T' that might be a hallucinated tag (like <thouq)
                if (!foundStart && i < fullText.length) {
                    const nextChars = fullText.slice(i, i+8).toLowerCase();
                    if (nextChars.startsWith('<thou') || nextChars.startsWith('<think')) {
                        // Heuristic match for mangled thought tags
                        const closeBraceIdx = fullText.indexOf('>', i);
                        if (closeBraceIdx !== -1) {
                            if (currentText) { segments.push({ type: 'text', content: currentText, isFinished: true }); currentText = ''; }
                            inThought = true;
                            currentSegmentType = 'thought';
                            i = closeBraceIdx + 1;
                            foundStart = true;
                        } else {
                            // Incomplete mangled tag, stop the while loop and wait
                            i = fullText.length;
                            foundStart = true;
                        }
                    }
                }
            }

            if (!foundStart) {
                currentText += fullText[i];
                i += 1;
            } else if (i >= fullText.length) {
                break; // Handled as incomplete tag
            }
        } else {
            // In Thought mode
            let foundEnd = false;
            for (const item of endMarkers) {
                if (fullText.startsWith(item.tag, i)) {
                    // Thought/Metadata segment finished. Flush.
                    segments.push({ type: currentSegmentType, content: currentThought, isFinished: true });
                    currentThought = '';
                    inThought = false;
                    i += item.tag.length;
                    
                    // Consume trailing newlines after a thought block
                    if (i < fullText.length && fullText[i] === '\n') i++;
                    if (i < fullText.length && fullText[i] === '\n') i++;
                    
                    foundEnd = true;
                    break;
                }
            }

            if (!foundEnd) {
                currentThought += fullText[i];
                i += 1;
            }
        }
    }

    return finish(segments, currentText, currentThought, currentSegmentType, fullText, i, inThought);
}

function finish(segments: StreamSegment[], currentText: string, currentThought: string, currentType: 'thought' | 'metadata', fullText: string, currentIndex: number, inThought: boolean): ParsedStream {
    const finalSegments = [...segments];
    
    // Add any pending text that was left over
    let remaining = fullText.slice(currentIndex);
    remaining = remaining.replace(/<<\s*(?:PHASE|TOOL_CALL|TOOL_RESULT)[\s\S]*$/i, '');
    if (inThought) {
        if (currentThought || remaining) {
            finalSegments.push({ type: currentType, content: currentThought + remaining, isFinished: false });
        }
    } else {
        const combined = currentText + remaining;
        if (combined) finalSegments.push({ type: 'text', content: combined, isFinished: false });
    }

    // Merged legacy fields
    const mergedThought = finalSegments.filter(s => s.type === 'thought').map(s => s.content).join('');
    const mergedContent = finalSegments.filter(s => s.type === 'text').map(s => s.content).join('');

    const parsed: ParsedStream = {
        segments: finalSegments,
        thought: mergedThought,
        content: mergedContent
    };

    if (DIRECTIVES_MEMO_CACHE.size >= MAX_MEMO_CACHE) {
        const firstKey = DIRECTIVES_MEMO_CACHE.keys().next().value;
        if (firstKey) DIRECTIVES_MEMO_CACHE.delete(firstKey);
    }
    DIRECTIVES_MEMO_CACHE.set(fullText, parsed);

    return parsed;
}
