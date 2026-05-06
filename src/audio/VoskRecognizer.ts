/**
 * Lightweight stub for a streaming word-level recognizer. The production build
 * is intended to wire this up to Vosk (vosk-browser or Node `vosk` bindings).
 *
 * For now we emit a synthesized "heard word" stream by detecting voice
 * activity (RMS over a short window) and emitting an `<unknown>` token at the
 * VAD boundary. The Matcher already handles unknown-but-spoken words by
 * checking timing only, which is enough to demo the pipeline; swapping in
 * real Vosk word events is a drop-in replacement of this class.
 */
export interface RecognizerWord {
  word: string;
  /** Time (ms) since recognizer started. */
  startMs: number;
  endMs: number;
}

export interface RecognizerOptions {
  onWord: (w: RecognizerWord) => void;
}

export class VoskRecognizer {
  private opts: RecognizerOptions;
  private startedAtPerf = 0;
  private inSpeech = false;
  private speechStartMs = 0;
  private rmsHistory: number[] = [];
  private active = true;

  constructor(opts: RecognizerOptions) {
    this.opts = opts;
  }

  setActive(active: boolean): void {
    this.active = active;
  }

  start(): void {
    this.startedAtPerf = performance.now();
    this.inSpeech = false;
    this.rmsHistory = [];
  }

  /**
   * Reset the recognizer's t=0 to "right now". Call this the moment audio
   * playback actually begins so emitted word timestamps line up with the
   * Scheduler's playback clock instead of including countdown/setup time.
   */
  markPlaybackStart(): void {
    this.startedAtPerf = performance.now();
    this.inSpeech = false;
    this.rmsHistory = [];
  }

  pushPcm(int16: Int16Array, _sampleRate: number): void {
    if (!this.active) return;
    // Compute RMS for the chunk.
    let sum = 0;
    for (let i = 0; i < int16.length; i++) {
      const v = int16[i] / 0x8000;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / Math.max(1, int16.length));
    this.rmsHistory.push(rms);
    if (this.rmsHistory.length > 8) this.rmsHistory.shift();
    const avg = this.rmsHistory.reduce((a, b) => a + b, 0) / this.rmsHistory.length;

    const nowMs = performance.now() - this.startedAtPerf;
    const SPEECH_ON = 0.04;
    const SPEECH_OFF = 0.02;

    if (!this.inSpeech && avg > SPEECH_ON) {
      this.inSpeech = true;
      this.speechStartMs = nowMs;
    } else if (this.inSpeech && avg < SPEECH_OFF) {
      this.inSpeech = false;
      this.opts.onWord({
        word: '<spoken>',
        startMs: this.speechStartMs,
        endMs: nowMs
      });
    }
  }

  stop(): void {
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
