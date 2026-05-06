import type { Model, KaldiRecognizer } from 'vosk-browser';
import { RecognizerWord } from './VoskRecognizer';

export interface VoskWordRecognizerOptions {
  modelUrl: string;
  sampleRate: number;
  onWord: (w: RecognizerWord) => void;
  onError?: (err: Error) => void;
}

/**
 * Real Vosk speech recognizer. Loads a Vosk model (a zip URL or `file://`
 * path to an extracted model directory) and emits word-level events with
 * start/end timestamps in milliseconds, relative to `start()` time.
 */
export class VoskWordRecognizer {
  private opts: VoskWordRecognizerOptions;
  private model: Model | null = null;
  private rec: KaldiRecognizer | null = null;
  private startedAtPerf = 0;
  private emitted = new Set<string>();
  private active = true;
  private blobUrl: string | null = null;

  constructor(opts: VoskWordRecognizerOptions) {
    this.opts = opts;
  }

  setActive(active: boolean): void {
    this.active = active;
  }

  private async resolveModelUrl(): Promise<string> {
    const url = this.opts.modelUrl;
    // vosk-model:// (custom Electron protocol) and http(s):// URLs work
    // natively inside the vosk-browser worker. Only legacy file:// URLs
    // need conversion — try the custom protocol first, then fall back to
    // the IPC-bytes-into-Blob workaround.
    if (!url.startsWith('file://')) return url;
    // Auto-upgrade: if the URL points at a file in our managed vosk-models
    // directory, just rewrite it to use the custom protocol.
    const m = url.match(/\/vosk-models\/([^/]+\.tar\.gz)$/i);
    if (m) {
      return `vosk-model://model/${encodeURIComponent(m[1])}`;
    }
    const api = (window as unknown as { lyricApi?: { readVoskModelBytes?: (u: string) => Promise<ArrayBuffer> } }).lyricApi;
    if (!api?.readVoskModelBytes) return url;
    const buf = await api.readVoskModelBytes(url);
    const blob = new Blob([buf], { type: 'application/gzip' });
    this.blobUrl = URL.createObjectURL(blob);
    return this.blobUrl;
  }

  async start(): Promise<void> {
    const { createModel } = await import('vosk-browser');
    const url = await this.resolveModelUrl();
    // Race against a timeout — vosk-browser's createModel hangs forever if
    // the worker can't load the model (e.g., bad URL, fetch blocked), so
    // surface that as a real error rather than a silent UI freeze.
    const TIMEOUT_MS = 60_000;
    this.model = await new Promise<Model>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Vosk model failed to load within ${TIMEOUT_MS / 1000}s. ` +
              `Try re-downloading the model from Settings.`
          )
        );
      }, TIMEOUT_MS);
      createModel(url).then(
        (m) => {
          clearTimeout(timer);
          resolve(m);
        },
        (err) => {
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err) || 'Vosk model load rejected'));
        }
      );
    });
    this.rec = new this.model.KaldiRecognizer(this.opts.sampleRate);
    this.rec.setWords(true);
    this.rec.on('result', (msg) => {
      if (msg.event !== 'result') return;
      const wordsArr = msg.result?.result;
      if (!Array.isArray(wordsArr)) return;
      for (const w of wordsArr) {
        // Vosk returns the same word inside multiple final results when
        // the recognizer resets - dedupe by start+word.
        const key = `${w.start.toFixed(3)}-${w.word}`;
        if (this.emitted.has(key)) continue;
        this.emitted.add(key);
        this.opts.onWord({
          word: w.word,
          startMs: Math.floor(w.start * 1000),
          endMs: Math.floor(w.end * 1000)
        });
      }
    });
    this.rec.on('error', (msg) => {
      if (msg.event === 'error' && this.opts.onError) {
        this.opts.onError(new Error(msg.error));
      }
    });
    this.startedAtPerf = performance.now();
  }

  /**
   * Reset the recognizer's t=0 to "right now" so emitted word timestamps
   * align with the Scheduler's playback clock. Call when audio playback
   * actually begins (after the countdown).
   */
  markPlaybackStart(): void {
    this.startedAtPerf = performance.now();
    this.emitted.clear();
  }

  pushPcm(int16: Int16Array, sampleRate: number): void {
    if (!this.active) return;
    if (!this.rec) return;
    const float = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) float[i] = int16[i] / 0x8000;
    this.rec.acceptWaveformFloat(float, sampleRate);
  }

  stop(): void {
    try {
      this.rec?.retrieveFinalResult();
      this.rec?.remove();
    } catch {
      /* ignore */
    }
    this.rec = null;
    try {
      this.model?.terminate();
    } catch {
      /* ignore */
    }
    this.model = null;
    if (this.blobUrl) {
      try {
        URL.revokeObjectURL(this.blobUrl);
      } catch {
        /* ignore */
      }
      this.blobUrl = null;
    }
  }

  /** Convenience: time since start(), in ms. */
  elapsedMs(): number {
    return performance.now() - this.startedAtPerf;
  }
}
