import { RecognizerWord } from './VoskRecognizer';
import type { WhisperCompute, WhisperModelSize } from '../../shared/types';

interface LyricApi {
  whisperStart: (opts: {
    model: WhisperModelSize;
    compute: WhisperCompute;
    initialPrompt?: string;
  }) => Promise<{ ok: boolean; ready: boolean; state: string; gen: number }>;
  whisperStop: () => Promise<{ ok: boolean }>;
  whisperReset: (opts?: { initialPrompt?: string }) => Promise<{ ok: boolean }>;
  whisperIsReady: () => Promise<{ ready: boolean; state: string; gen: number }>;
  whisperUse: () => Promise<{ ok: boolean; error?: string }>;
  whisperRelease: () => Promise<{ ok: boolean }>;
  whisperPushPcm: (pcm: ArrayBuffer) => void;
  onWhisperReady: (cb: (e: { gen: number }) => void) => () => void;
  onWhisperReset: (cb: (e: { gen: number }) => void) => () => void;
  onWhisperWord: (
    cb: (w: { gen: number; word: string; startMs: number; endMs: number }) => void
  ) => () => void;
  onWhisperError: (cb: (e: { gen: number; message: string }) => void) => () => void;
  onWhisperOverloaded: (
    cb: (e: { gen: number; overloaded: boolean }) => void
  ) => () => void;
}

export interface WhisperRecognizerOptions {
  model: WhisperModelSize;
  compute: WhisperCompute;
  /**
   * Lyric prompt used to bias decoding. Sent via the runtime control
   * protocol on `markPlaybackStart()` (NOT a process arg) so the warm
   * sidecar doesn't respawn between songs.
   */
  initialPrompt?: string;
  /**
   * Optional callback fired once the recognizer has confirmed the
   * sidecar is "ready" — used by the UI to branch the loading-step
   * copy. Emitted whether ready was instant (warm sidecar) or after a
   * cold load.
   */
  onReady?: () => void;
  onWord: (w: RecognizerWord) => void;
  onError?: (err: Error) => void;
  onOverloaded?: (overloaded: boolean) => void;
}

/**
 * Renderer-side recognizer that proxies PCM to the Electron main process,
 * which in turn drives the faster-whisper Python sidecar. Implements the
 * same surface as `VoskWordRecognizer`/`VoskRecognizer` so it slots into
 * `PracticeView` behind the existing `RecognizerLike` interface.
 *
 * Stream-time alignment: the sidecar reports word timestamps in
 * "stream ms" (relative to the first PCM sample it ingested). We reset the
 * sidecar on `markPlaybackStart()` so its stream clock restarts at 0 the
 * moment audio playback begins. After that point, sidecar stream-ms is
 * directly comparable with the player's `getCurrentMs()` and works
 * unmodified with `LineScheduler`.
 *
 * Warm-cache lifecycle: `start()` calls `whisperUse` (incrementing the
 * sidecar's "in-use" count so settings changes are deferred) and
 * `stop()` calls `whisperRelease` (NOT `whisperStop`). This keeps the
 * Python sidecar alive across practice sessions so the model stays
 * resident.
 */
export class WhisperRecognizer {
  private opts: WhisperRecognizerOptions;
  private active = true;
  private started = false;
  private listeners: Array<() => void> = [];
  private readyResolve: (() => void) | null = null;
  private readyReject: ((err: Error) => void) | null = null;
  private gen: number | null = null;
  private resetResolve: (() => void) | null = null;
  private released = false;

  constructor(opts: WhisperRecognizerOptions) {
    this.opts = opts;
  }

  setActive(active: boolean): void {
    this.active = active;
  }

  async start(): Promise<void> {
    const api = (window as unknown as { lyricApi?: LyricApi }).lyricApi;
    if (!api?.whisperStart) {
      throw new Error('Whisper is only available in the Electron desktop app.');
    }

    // Mark the sidecar as in-use so settings changes are deferred.
    const useResp = await api.whisperUse();
    if (!useResp.ok) {
      throw new Error(useResp.error || 'Whisper sidecar is not available.');
    }
    this.released = false;

    // Subscribe BEFORE calling start, so we don't miss the ready event
    // for a fast-path (already warm) sidecar.
    const ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });

    this.listeners.push(
      api.onWhisperReady((ev) => {
        if (this.gen != null && ev.gen !== this.gen) return;
        this.opts.onReady?.();
        this.readyResolve?.();
        this.readyResolve = null;
        this.readyReject = null;
      })
    );
    this.listeners.push(
      api.onWhisperReset((ev) => {
        if (this.gen != null && ev.gen !== this.gen) return;
        this.resetResolve?.();
        this.resetResolve = null;
      })
    );
    this.listeners.push(
      api.onWhisperWord((w) => {
        if (this.gen != null && w.gen !== this.gen) return;
        this.opts.onWord({
          word: w.word,
          startMs: w.startMs,
          endMs: w.endMs
        });
      })
    );
    this.listeners.push(
      api.onWhisperError((e) => {
        if (this.gen != null && e.gen !== this.gen) return;
        const err = new Error(e.message);
        if (this.readyReject) {
          this.readyReject(err);
          this.readyResolve = null;
          this.readyReject = null;
        }
        this.opts.onError?.(err);
      })
    );
    this.listeners.push(
      api.onWhisperOverloaded((e) => {
        if (this.gen != null && e.gen !== this.gen) return;
        this.opts.onOverloaded?.(e.overloaded);
      })
    );

    const status = await api.whisperStart({
      model: this.opts.model,
      compute: this.opts.compute
    });
    this.gen = status.gen;

    if (status.ready) {
      // Warm sidecar — no waiting.
      this.opts.onReady?.();
      this.readyResolve?.();
      this.readyResolve = null;
      this.readyReject = null;
      this.started = true;
      return;
    }

    // Cold path: hard timeout so a stuck sidecar surfaces as a real error.
    const TIMEOUT_MS = 120_000;
    const timeout = new Promise<void>((_resolve, reject) =>
      setTimeout(
        () =>
          reject(
            new Error(
              `Whisper sidecar didn't become ready within ${TIMEOUT_MS / 1000}s ` +
                `(model download or load may have failed).`
            )
          ),
        TIMEOUT_MS
      )
    );

    await Promise.race([ready, timeout]);
    this.started = true;
  }

  /**
   * Reset the sidecar's stream clock and swap the lyric prompt for the
   * next song. Resolves once the sidecar acknowledges the reset, so the
   * caller can defer un-muting the mic until all stale buffers are
   * drained.
   */
  async markPlaybackStart(initialPrompt?: string): Promise<void> {
    const api = (window as unknown as { lyricApi?: LyricApi }).lyricApi;
    if (!api?.whisperReset) return;
    const ack = new Promise<void>((resolve) => {
      this.resetResolve = resolve;
    });
    await api.whisperReset({ initialPrompt: initialPrompt ?? this.opts.initialPrompt });
    // Cap the wait — if for some reason the ack never arrives we still
    // want practice to start rather than hang forever.
    const RESET_TIMEOUT_MS = 2000;
    await Promise.race([
      ack,
      new Promise<void>((resolve) => setTimeout(resolve, RESET_TIMEOUT_MS))
    ]);
    this.resetResolve = null;
  }

  pushPcm(int16: Int16Array, _rate: number): void {
    if (!this.active || !this.started) return;
    const api = (window as unknown as { lyricApi?: LyricApi }).lyricApi;
    if (!api?.whisperPushPcm) return;
    // Copy into a fresh ArrayBuffer for transfer (Int16Array may share a
    // larger underlying buffer that we must not pass wholesale to IPC).
    const ab = new ArrayBuffer(int16.byteLength);
    new Uint8Array(ab).set(
      new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength)
    );
    api.whisperPushPcm(ab);
  }

  /**
   * Detach from the warm sidecar. Does NOT call `whisperStop` — the
   * sidecar stays running so the next practice session starts instantly.
   */
  async stop(): Promise<void> {
    this.started = false;
    for (const off of this.listeners) {
      try {
        off();
      } catch {
        /* ignore */
      }
    }
    this.listeners = [];
    if (this.released) return;
    this.released = true;
    const api = (window as unknown as { lyricApi?: LyricApi }).lyricApi;
    if (api?.whisperRelease) {
      try {
        await api.whisperRelease();
      } catch {
        /* ignore */
      }
    }
  }
}
