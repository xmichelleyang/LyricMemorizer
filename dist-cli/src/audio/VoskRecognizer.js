"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VoskRecognizer = void 0;
class VoskRecognizer {
    constructor(opts) {
        this.startedAtPerf = 0;
        this.inSpeech = false;
        this.speechStartMs = 0;
        this.rmsHistory = [];
        this.active = true;
        this.opts = opts;
    }
    setActive(active) {
        this.active = active;
    }
    start() {
        this.startedAtPerf = performance.now();
        this.inSpeech = false;
        this.rmsHistory = [];
    }
    /**
     * Reset the recognizer's t=0 to "right now". Call this the moment audio
     * playback actually begins so emitted word timestamps line up with the
     * Scheduler's playback clock instead of including countdown/setup time.
     */
    markPlaybackStart() {
        this.startedAtPerf = performance.now();
        this.inSpeech = false;
        this.rmsHistory = [];
    }
    pushPcm(int16, _sampleRate) {
        if (!this.active)
            return;
        // Compute RMS for the chunk.
        let sum = 0;
        for (let i = 0; i < int16.length; i++) {
            const v = int16[i] / 0x8000;
            sum += v * v;
        }
        const rms = Math.sqrt(sum / Math.max(1, int16.length));
        this.rmsHistory.push(rms);
        if (this.rmsHistory.length > 8)
            this.rmsHistory.shift();
        const avg = this.rmsHistory.reduce((a, b) => a + b, 0) / this.rmsHistory.length;
        const nowMs = performance.now() - this.startedAtPerf;
        const SPEECH_ON = 0.04;
        const SPEECH_OFF = 0.02;
        if (!this.inSpeech && avg > SPEECH_ON) {
            this.inSpeech = true;
            this.speechStartMs = nowMs;
        }
        else if (this.inSpeech && avg < SPEECH_OFF) {
            this.inSpeech = false;
            this.opts.onWord({
                word: '<spoken>',
                startMs: this.speechStartMs,
                endMs: nowMs
            });
        }
    }
    stop() {
        if (this.inSpeech) {
            const nowMs = performance.now() - this.startedAtPerf;
            this.opts.onWord({
                word: '<spoken>',
                startMs: this.speechStartMs,
                endMs: nowMs
            });
            this.inSpeech = false;
        }
    }
}
exports.VoskRecognizer = VoskRecognizer;
