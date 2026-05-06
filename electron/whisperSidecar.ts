import { ChildProcess, spawn } from 'child_process';
import { BrowserWindow } from 'electron';
import { pythonExecutable, sidecarEnv } from './sidecar/python';
import { pythonScript } from './sidecar/paths';
import { WhisperCompute, WhisperModelSize } from '../shared/types';
import { IPC_WHISPER } from '../shared/ipc';

export interface WhisperStartOptions {
  model: WhisperModelSize;
  compute: WhisperCompute;
}

interface QueuedChunk {
  buf: Buffer;
}

export type WhisperReadyState = 'idle' | 'loading' | 'ready' | 'failed';

/**
 * Bridges the Electron renderer to the faster-whisper Python sidecar.
 *
 * Lifecycle:
 *   - Constructed once per Electron `app`. Lives for the entire app
 *     process (not per practice session) so the model stays resident.
 *   - `start({model, compute})` is **idempotent**. Repeated calls with
 *     the same opts return immediately; with different opts they queue
 *     a respawn that is applied as soon as no renderer is using the
 *     sidecar (`useCount === 0`).
 *   - `markPlaybackStart(initialPrompt?)` sends the runtime
 *     `control:reset` message (see python/whisper_runner.py) which
 *     clears all in-flight buffers and optionally swaps the lyric prompt
 *     used to bias decoding for the next song. The Python sidecar
 *     replies with `{"reset":true}` once cleanup is done; that is
 *     forwarded to the renderer as `IPC_WHISPER.reset` so the renderer
 *     can defer un-muting the mic until the slate is clean.
 *
 * Events carry a `gen` (generation id) that increments on every spawn.
 * Renderers attach at a specific gen and ignore events from older gens,
 * which would otherwise leak through if a respawn happens between an
 * old `word` being queued and a new attachment.
 */
export class WhisperSidecar {
  private proc: ChildProcess | null = null;
  private buf = '';
  private getWin: () => BrowserWindow | null;
  private overloaded = false;
  private queue: QueuedChunk[] = [];
  private queuedBytes = 0;
  // ~5 s of 16 kHz mono s16le audio.
  private static readonly MAX_QUEUE_BYTES = 16000 * 2 * 5;

  private readyState: WhisperReadyState = 'idle';
  private gen = 0;
  private currentOpts: WhisperStartOptions | null = null;
  private pendingOpts: WhisperStartOptions | null = null;
  /** When > 0 a renderer is actively using the sidecar; defer respawns. */
  private useCount = 0;
  /**
   * If a spawn fails before any renderer is using the sidecar (e.g.
   * during prewarm), we stash the error here and surface it the moment
   * the user actually starts a Whisper-backed practice session.
   */
  private lastError: string | null = null;
  /** Set when `applyEngineDisable` was deferred while in use. */
  private pendingShutdown = false;

  constructor(getWin: () => BrowserWindow | null) {
    this.getWin = getWin;
  }

  isRunning(): boolean {
    return this.proc !== null;
  }

  isReady(): boolean {
    return this.readyState === 'ready';
  }

  status(): { ready: boolean; state: WhisperReadyState; gen: number } {
    return { ready: this.readyState === 'ready', state: this.readyState, gen: this.gen };
  }

  /**
   * Idempotent start. If the sidecar is already running with the same
   * `(model, compute)`, this returns immediately and reports `{ready,
   * gen}` reflecting the current state. If `useCount > 0` and opts
   * differ, the new opts are stashed and applied on the next release.
   */
  start(opts: WhisperStartOptions): { ready: boolean; gen: number; state: WhisperReadyState } {
    this.pendingShutdown = false;
    if (this.proc && this.currentOpts && optsEqual(this.currentOpts, opts)) {
      // Already up with these opts.
      return this.status();
    }
    if (this.proc && this.currentOpts && !optsEqual(this.currentOpts, opts)) {
      if (this.useCount > 0) {
        // Defer — restarting now would invalidate an in-flight session.
        this.pendingOpts = opts;
        return this.status();
      }
      this.shutdownNow();
    }
    this.spawnNow(opts);
    return this.status();
  }

  /**
   * Tell the sidecar the user no longer wants Whisper at all. Keeps the
   * sidecar warm only while a session is in progress; otherwise stops.
   */
  applyEngineDisable(): void {
    if (this.useCount > 0) {
      this.pendingShutdown = true;
      return;
    }
    this.shutdownNow();
  }

  /** Mark a renderer as actively using the sidecar. */
  use(): { ok: true } | { ok: false; error: string } {
    if (this.readyState === 'failed' && this.lastError) {
      const err = this.lastError;
      // Allow a fresh attempt on the next start() — clear the failure
      // gate so the caller can retry by calling start() again.
      this.lastError = null;
      this.readyState = 'idle';
      return { ok: false, error: err };
    }
    this.useCount += 1;
    return { ok: true };
  }

  /** Renderer is done; apply any deferred opts/shutdown. */
  release(): void {
    if (this.useCount > 0) this.useCount -= 1;
    if (this.useCount > 0) return;
    if (this.pendingShutdown) {
      this.pendingShutdown = false;
      this.pendingOpts = null;
      this.shutdownNow();
      return;
    }
    if (this.pendingOpts) {
      const opts = this.pendingOpts;
      this.pendingOpts = null;
      this.shutdownNow();
      this.spawnNow(opts);
    }
  }

  /**
   * Send `{"control":"reset", "initialPrompt": "..."}` so the sidecar
   * resets its stream clock, drains all buffered audio, and (optionally)
   * swaps the lyric prompt for the next song.
   */
  markPlaybackStart(initialPrompt?: string): void {
    const stdin = this.proc?.stdin;
    if (!stdin || stdin.destroyed) return;
    // Drop any queued PCM and reset overload state so post-reset audio
    // doesn't share the queue with pre-reset audio.
    this.queue = [];
    this.queuedBytes = 0;
    if (this.overloaded) {
      this.overloaded = false;
      this.notifyOverloaded(false);
    }
    const payload: { control: 'reset'; initialPrompt?: string } = { control: 'reset' };
    if (initialPrompt && initialPrompt.trim()) payload.initialPrompt = initialPrompt.trim();
    try {
      stdin.write(JSON.stringify(payload) + '\n');
    } catch {
      /* ignore */
    }
  }

  pushPcm(buf: Buffer): void {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return;
    this.queue.push({ buf });
    this.queuedBytes += buf.byteLength;
    while (this.queuedBytes > WhisperSidecar.MAX_QUEUE_BYTES && this.queue.length > 1) {
      const dropped = this.queue.shift();
      if (dropped) this.queuedBytes -= dropped.buf.byteLength;
    }
    if (!this.overloaded) this.flushQueue();
  }

  /**
   * Stop unconditionally. Used on app `before-quit`. Renderers should
   * use `release()` instead so the sidecar can stay warm.
   */
  stop(): void {
    this.pendingOpts = null;
    this.pendingShutdown = false;
    this.useCount = 0;
    this.shutdownNow();
  }

  private spawnNow(opts: WhisperStartOptions): void {
    const py = pythonExecutable();
    const script = pythonScript('whisper_runner.py');
    const args = [script, '--model', opts.model, '--compute', opts.compute];
    this.gen += 1;
    const myGen = this.gen;
    this.readyState = 'loading';
    this.currentOpts = opts;
    this.proc = spawn(py, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: sidecarEnv()
    });
    this.proc.stdout!.setEncoding('utf8');
    this.proc.stdout!.on('data', (chunk: string) => this.onStdout(chunk, myGen));
    this.proc.stderr!.on('data', (c: Buffer) => process.stderr.write(c));
    this.proc.on('error', (e) => this.handleError(`whisper sidecar: ${e.message}`, myGen));
    this.proc.on('exit', (code) => this.handleExit(code, myGen));
    const stdin = this.proc.stdin!;
    stdin.on('drain', () => {
      this.overloaded = false;
      this.flushQueue();
      if (!this.overloaded) this.notifyOverloaded(false);
    });
    stdin.on('error', (e) => this.handleError(`whisper stdin: ${e.message}`, myGen));
  }

  private shutdownNow(): void {
    if (!this.proc) {
      this.readyState = 'idle';
      this.currentOpts = null;
      this.queue = [];
      this.queuedBytes = 0;
      this.overloaded = false;
      return;
    }
    try {
      this.proc.stdin?.end();
    } catch {
      /* ignore */
    }
    try {
      this.proc.kill();
    } catch {
      /* ignore */
    }
    this.proc = null;
    this.readyState = 'idle';
    this.currentOpts = null;
    this.queue = [];
    this.queuedBytes = 0;
    this.overloaded = false;
  }

  private flushQueue(): void {
    const stdin = this.proc?.stdin;
    if (!stdin || stdin.destroyed) return;
    while (this.queue.length > 0) {
      const chunk = this.queue[0];
      const ok = stdin.write(chunk.buf);
      this.queue.shift();
      this.queuedBytes -= chunk.buf.byteLength;
      if (!ok) {
        this.overloaded = true;
        this.notifyOverloaded(true);
        break;
      }
    }
  }

  private onStdout(chunk: string, eventGen: number): void {
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      // Drop output from a previous-generation process — it must have been
      // emitted before the OS pipe drained on shutdown.
      if (eventGen !== this.gen) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.ready) {
          this.readyState = 'ready';
          this.lastError = null;
          this.send(IPC_WHISPER.ready, { gen: eventGen });
        } else if (msg.reset) {
          this.send(IPC_WHISPER.reset, { gen: eventGen });
        } else if (msg.error) {
          this.handleError(String(msg.error), eventGen);
        } else if (msg.word) {
          this.send(IPC_WHISPER.word, {
            gen: eventGen,
            word: String(msg.word),
            startMs: Number(msg.startMs) || 0,
            endMs: Number(msg.endMs) || 0
          });
        }
      } catch {
        /* ignore non-JSON */
      }
    }
  }

  private handleExit(code: number | null, eventGen: number): void {
    if (eventGen !== this.gen) return;
    if (code !== 0 && code !== null) {
      let message: string;
      if (code === 2) {
        message =
          'Whisper recognizer is not installed in the Python venv. ' +
          'Run: python\\.venv\\Scripts\\python.exe -m pip install -r python\\requirements.txt ' +
          '(or pip install faster-whisper).';
      } else if (code === 4) {
        message =
          `Whisper failed to load the model (exit code ${code}). ` +
          'Check your --model and --compute settings, and that the model can be downloaded.';
      } else {
        message = `whisper sidecar exited with code ${code}`;
      }
      this.handleError(message, eventGen);
    } else {
      this.readyState = 'idle';
    }
    this.proc = null;
    this.currentOpts = null;
    this.queue = [];
    this.queuedBytes = 0;
    this.overloaded = false;
  }

  private handleError(message: string, eventGen: number): void {
    if (eventGen !== this.gen) return;
    this.readyState = 'failed';
    this.lastError = message;
    if (this.useCount > 0) {
      // A renderer is attached — surface the error live.
      this.send(IPC_WHISPER.error, { gen: eventGen, message });
    }
    // Otherwise stash quietly; surfaced when use() is next called.
  }

  private send(channel: string, payload: unknown): void {
    const win = this.getWin();
    if (!win || win.isDestroyed()) return;
    win.webContents.send(channel, payload);
  }

  private notifyOverloaded(overloaded: boolean): void {
    this.send(IPC_WHISPER.overloaded, { gen: this.gen, overloaded });
  }
}

function optsEqual(a: WhisperStartOptions, b: WhisperStartOptions): boolean {
  return a.model === b.model && a.compute === b.compute;
}
