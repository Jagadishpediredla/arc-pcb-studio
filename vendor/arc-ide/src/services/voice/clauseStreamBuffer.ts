/**
 * clauseStreamBuffer.ts
 *
 * Real-time Streaming Clause Splitter for sub-100ms TTFT audio synthesis.
 * Buffers incoming LLM tokens and yields text at natural spoken boundaries
 * (punctuation marks, commas, colons, or 6-8 words) so the TTS engine starts
 * generating speech on the first phrase while the LLM is still generating subsequent tokens.
 */

export interface ClauseStreamBufferOptions {
    onClauseReady: (clause: string, isFinal: boolean) => void;
    minWords?: number;
    maxWords?: number;
}

export class ClauseStreamBuffer {
    private buffer = '';
    private wordCount = 0;
    private readonly onClauseReady: (clause: string, isFinal: boolean) => void;
    private readonly minWords: number;
    private readonly maxWords: number;
    private isClosed = false;

    // Natural speech clause delimiters: period, comma, colon, semicolon, exclamation, question mark, newline, em-dash
    private readonly clauseRegex = /[.,!?;:\n—]/;

    constructor(options: ClauseStreamBufferOptions) {
        this.onClauseReady = options.onClauseReady;
        this.minWords = options.minWords ?? 4;
        this.maxWords = options.maxWords ?? 8;
    }

    /**
     * Push a newly arrived token from LLM stream (Gemini / Claude / DeepSeek).
     */
    public push(token: string): void {
        if (this.isClosed || !token) return;

        this.buffer += token;
        const words = token.trim().split(/\s+/).filter(Boolean);
        this.wordCount += words.length;

        // Check for natural punctuation boundary
        const match = this.buffer.match(this.clauseRegex);
        if (match && match.index !== undefined) {
            // Cut at punctuation boundary
            const cutIdx = match.index + 1;
            const clause = this.buffer.slice(0, cutIdx).trim();
            this.buffer = this.buffer.slice(cutIdx);
            this.wordCount = 0;

            if (clause.length >= 2) {
                this.onClauseReady(clause, false);
            }
            return;
        }

        // If the LLM generates a long run-on sentence without punctuation, cut at word cap
        if (this.wordCount >= this.maxWords) {
            const lastSpace = this.buffer.lastIndexOf(' ');
            if (lastSpace > 6) {
                const clause = this.buffer.slice(0, lastSpace).trim();
                this.buffer = this.buffer.slice(lastSpace);
                this.wordCount = 0;
                if (clause.length >= 2) {
                    this.onClauseReady(clause, false);
                }
            }
        }
    }

    /**
     * Finalize the stream and flush any remaining tail text.
     */
    public flush(): void {
        if (this.isClosed) return;
        const remaining = this.buffer.trim();
        this.buffer = '';
        this.wordCount = 0;
        this.isClosed = true;

        if (remaining.length > 0) {
            this.onClauseReady(remaining, true);
        }
    }

    /**
     * Abort / reset immediately on barge-in.
     */
    public reset(): void {
        this.buffer = '';
        this.wordCount = 0;
        this.isClosed = true;
    }
}
