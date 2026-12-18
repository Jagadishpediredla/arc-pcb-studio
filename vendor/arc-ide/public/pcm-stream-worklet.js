// Continuous ring-buffer PCM AudioWorkletProcessor with zero-click fade-in/out and underrun recovery.
class ArcPcmStreamProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.capacity = 24000 * 120; // 120s @ 24kHz initial capacity
        this.ring = new Float32Array(this.capacity);
        this.readIdx = 0;
        this.writeIdx = 0;
        this.queued = 0;
        this.frac = 0;

        this.utteranceId = null;
        this.inputRate = 24000;
        this.streamEnded = false;

        this.fadeInTotal = 128; // ~5.3ms @ 24kHz
        this.fadeInPos = 0;

        this.fadeOutTotal = 96; // ~4ms @ 24kHz
        this.fadeOutActive = false;
        this.fadeOutPos = 0;
        this.fadeOutSpan = 96;

        this.resumeMinSamples = 7200; // ~300ms cushion before resuming after an underrun
        this.inUnderrun = false;
        this.lastOutput = 0;

        this.port.onmessage = (ev) => this.handleMessage(ev.data);
    }

    ensureCapacity(needed) {
        if (needed <= this.capacity) return;
        let nextCap = this.capacity * 2;
        while (nextCap < needed) nextCap *= 2;
        const nextRing = new Float32Array(nextCap);
        for (let i = 0; i < this.queued; i++) {
            nextRing[i] = this.ring[(this.readIdx + i) % this.capacity];
        }
        this.ring = nextRing;
        this.capacity = nextCap;
        this.readIdx = 0;
        this.writeIdx = this.queued;
    }

    resetStreamState() {
        this.readIdx = 0;
        this.writeIdx = 0;
        this.queued = 0;
        this.frac = 0;
        this.streamEnded = false;
        this.fadeInPos = 0;
        this.fadeOutActive = false;
        this.fadeOutPos = 0;
        this.inUnderrun = false;
    }

    handleMessage(msg) {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'clear') {
            this.utteranceId = null;
            this.resetStreamState();
            return;
        }
        if (msg.type === 'start') {
            this.utteranceId = msg.utteranceId || null;
            this.inputRate = Number(msg.inputRate) > 0 ? Number(msg.inputRate) : 24000;
            this.resetStreamState();
            return;
        }
        if (msg.type === 'push') {
            if (!this.utteranceId || msg.utteranceId !== this.utteranceId) return;
            const samples = msg.samples instanceof Float32Array ? msg.samples : new Float32Array(msg.samples || 0);
            const len = samples.length;
            if (len === 0) return;
            this.ensureCapacity(this.queued + len);
            const cap = this.capacity;
            let w = this.writeIdx;
            for (let i = 0; i < len; i++) {
                this.ring[w] = samples[i];
                w++;
                if (w === cap) w = 0;
            }
            this.writeIdx = w;
            this.queued += len;

            if (this.inUnderrun && (this.queued >= this.resumeMinSamples || this.streamEnded)) {
                this.inUnderrun = false;
                this.fadeInPos = 0;
            }
            return;
        }
        if (msg.type === 'end') {
            if (!this.utteranceId || msg.utteranceId !== this.utteranceId) return;
            this.streamEnded = true;
            if (this.inUnderrun && this.queued > 0) {
                this.inUnderrun = false;
                this.fadeInPos = 0;
            }
            if (this.queued <= 0) {
                const finishedId = this.utteranceId;
                this.utteranceId = null;
                this.port.postMessage({ type: 'drained', utteranceId: finishedId });
            }
        }
    }

    process(_inputs, outputs) {
        const output = outputs[0];
        if (!output || output.length === 0) return true;
        const ch0 = output[0];
        const frames = ch0.length;

        if (!this.utteranceId || this.inUnderrun || this.queued === 0) {
            if (this.utteranceId && !this.inUnderrun && this.queued === 0 && this.streamEnded) {
                const finishedId = this.utteranceId;
                this.utteranceId = null;
                this.port.postMessage({ type: 'drained', utteranceId: finishedId });
            }
            for (let i = 0; i < frames; i++) {
                if (Math.abs(this.lastOutput) > 1e-5) {
                    this.lastOutput *= 0.88;
                    ch0[i] = this.lastOutput;
                } else {
                    this.lastOutput = 0;
                    ch0[i] = 0;
                }
            }
            for (let c = 1; c < output.length; c++) output[c].set(ch0);
            return true;
        }

        const outRate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : this.inputRate;
        const ratio = this.inputRate / outRate;
        const oneToOne = Math.abs(ratio - 1) < 1e-6;
        const cap = this.capacity;

        for (let i = 0; i < frames; i++) {
            if (this.queued <= 0 || this.inUnderrun) {
                if (this.utteranceId && this.queued <= 0 && this.streamEnded && !this.inUnderrun) {
                    const finishedId = this.utteranceId;
                    this.utteranceId = null;
                    this.port.postMessage({ type: 'drained', utteranceId: finishedId });
                } else if (!this.streamEnded && this.queued <= 0) {
                    this.inUnderrun = true;
                }
                if (Math.abs(this.lastOutput) > 1e-5) {
                    this.lastOutput *= 0.88;
                    ch0[i] = this.lastOutput;
                } else {
                    this.lastOutput = 0;
                    ch0[i] = 0;
                }
                continue;
            }

            if (!this.streamEnded && !this.fadeOutActive && this.queued <= this.fadeOutTotal) {
                this.fadeOutActive = true;
                this.fadeOutPos = 0;
                this.fadeOutSpan = Math.max(16, this.queued);
            }

            let sample;
            if (oneToOne) {
                sample = this.ring[this.readIdx];
                this.readIdx++;
                if (this.readIdx === cap) this.readIdx = 0;
                this.queued--;
            } else {
                const s0 = this.ring[this.readIdx];
                const s1 = this.queued > 1 ? this.ring[(this.readIdx + 1) % cap] : s0;
                sample = s0 + (s1 - s0) * this.frac;
                this.frac += ratio;
                while (this.frac >= 1 && this.queued > 0) {
                    this.frac -= 1;
                    this.readIdx++;
                    if (this.readIdx === cap) this.readIdx = 0;
                    this.queued--;
                }
            }

            let gain = 1.0;
            if (this.fadeInPos < this.fadeInTotal) {
                const t = this.fadeInPos / this.fadeInTotal;
                gain *= 0.5 * (1 - Math.cos(Math.PI * t));
                this.fadeInPos++;
            }
            if (this.fadeOutActive) {
                const t = Math.min(1, this.fadeOutPos / this.fadeOutSpan);
                gain *= 0.5 * (1 + Math.cos(Math.PI * t));
                this.fadeOutPos++;
                if (this.fadeOutPos >= this.fadeOutSpan) {
                    this.fadeOutActive = false;
                    if (!this.streamEnded) {
                        this.inUnderrun = true;
                    }
                }
            }

            const y = sample * gain;
            ch0[i] = y;
            this.lastOutput = y;
        }

        if (this.utteranceId && this.queued <= 0 && this.streamEnded && !this.inUnderrun) {
            const finishedId = this.utteranceId;
            this.utteranceId = null;
            this.port.postMessage({ type: 'drained', utteranceId: finishedId });
        }

        for (let c = 1; c < output.length; c++) {
            output[c].set(ch0);
        }
        return true;
    }
}

registerProcessor('arc-pcm-stream-processor', ArcPcmStreamProcessor);
