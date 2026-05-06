import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';

export interface WhisperWord {
  word: string;
  startMs: number;
  endMs: number;
  /**
   * Wall-clock receive time relative to first PCM byte fed (ms).
   * Captured by the test driver — useful for diagnosing latency
   * regressions in failure dumps.
   */
  receivedAtBytesFedMs?: number;
}

export interface SidecarOptions {
  pythonPath: string;
  scriptPath: string;
  model: string;
  compute: string;
  /**
   * Optional override for the model cache directory. Defaults to the
   * sidecar's own `~/.lyric-memorizer/whisper-models` so the test
   * shares the cache the production app populates.
   */
  modelDir?: string;
}

/**
 * Minimal Node wrapper around `python/whisper_runner.py` for tests.
 *
 * Mirrors the parts of `electron/whisperSidecar.ts` we actually need:
 * spawn, parse JSONL stdout into typed events, write PCM with
 * backpressure handling, send `control:reset` with optional prompt,
 * close stdin and drain trailing words, kill on shutdown.
 *
 * Events:
 *   - 'ready'   — `{}`
 *   - 'reset'   — `{}` (ack of a control:reset)
 *   - 'word'    — `WhisperWord`
 *   - 'error'   — `{ message: string }`  (a sidecar-emitted JSON error)
 *   - 'exit'    — `{ code: number | null }` (process exited)
 *   - 'stderr'  — `string` (best-effort stderr line for diagnostics)
 */
export class WhisperSidecarTestDriver extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuf = '';
  private stderrBuf = '';
  private killed = false;

  constructor(private opts: SidecarOptions) {
    super();
  }

  start(): void {
    if (this.proc) throw new Error('sidecar already started');
    if (!fs.existsSync(this.opts.pythonPath)) {
      throw new Error(`python not found: ${this.opts.pythonPath}`);
    }
    if (!fs.existsSync(this.opts.scriptPath)) {
      throw new Error(`script not found: ${this.opts.scriptPath}`);
    }
    const args = [
      this.opts.scriptPath,
      '--model',
      this.opts.model,
      '--compute',
      this.opts.compute
    ];
    if (this.opts.modelDir) {
      args.push('--model-dir', this.opts.modelDir);
    }
    this.proc = spawn(this.opts.pythonPath, args, {
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => this.onStdout(chunk));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk: string) => this.onStderr(chunk));
    this.proc.on('exit', (code) => this.emit('exit', { code }));
    this.proc.on('error', (e) => this.emit('error', { message: e.message }));
    this.proc.stdin.on('error', (e) => {
      // EPIPE on early sidecar exit is expected; surface anything else.
      if ((e as NodeJS.ErrnoException).code !== 'EPIPE') {
        this.emit('error', { message: `stdin: ${e.message}` });
      }
    });
  }

  private onStdout(chunk: string): void {
    this.stdoutBuf += chunk;
    let nl: number;
    while ((nl = this.stdoutBuf.indexOf('\n')) >= 0) {
      const line = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.ready) this.emit('ready', {});
        else if (msg.reset) this.emit('reset', {});
        else if (msg.error) this.emit('error', { message: String(msg.error) });
        else if (msg.word) {
          this.emit('word', {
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

  private onStderr(chunk: string): void {
    this.stderrBuf += chunk;
    let nl: number;
    while ((nl = this.stderrBuf.indexOf('\n')) >= 0) {
      const line = this.stderrBuf.slice(0, nl).trim();
      this.stderrBuf = this.stderrBuf.slice(nl + 1);
      if (line) this.emit('stderr', line);
    }
  }

  /** Wait for `{"ready":true}` or fail on error/exit. */
  async awaitReady(timeoutMs: number): Promise<void> {
    return this.awaitEventOrError('ready', timeoutMs, 'ready');
  }

  /** Wait for `{"reset":true}` ack or fail on error/exit. */
  async awaitReset(timeoutMs: number): Promise<void> {
    return this.awaitEventOrError('reset', timeoutMs, 'reset');
  }

  private awaitEventOrError(
    event: 'ready' | 'reset',
    timeoutMs: number,
    label: string
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const onOk = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onErr = (e: { message: string }): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`sidecar error before ${label}: ${e.message}`));
      };
      const onExit = (e: { code: number | null }): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(
          new Error(
            `sidecar exited (code ${e.code}) before ${label}; stderr=${this.stderrBuf}`
          )
        );
      };
      const t = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`timed out (${timeoutMs} ms) waiting for ${label}`));
      }, timeoutMs);
      const cleanup = (): void => {
        clearTimeout(t);
        this.off(event, onOk);
        this.off('error', onErr);
        this.off('exit', onExit);
      };
      this.once(event, onOk);
      this.once('error', onErr);
      this.once('exit', onExit);
    });
  }

  /**
   * Send a `control:reset` JSON line (with optional initial prompt).
   * MUST be a separate write that doesn't straddle PCM bytes — the
   * sidecar's `StdinReader` parses control messages as whole lines.
   */
  sendReset(initialPrompt?: string): void {
    const stdin = this.proc?.stdin;
    if (!stdin || stdin.destroyed) throw new Error('stdin not writable');
    const payload: Record<string, unknown> = { control: 'reset' };
    if (initialPrompt && initialPrompt.trim()) {
      payload.initialPrompt = initialPrompt.trim();
    }
    stdin.write(JSON.stringify(payload) + '\n');
  }

  /**
   * Write a PCM chunk, awaiting `'drain'` if the kernel buffer fills.
   * Throws on stdin errors or premature sidecar exit.
   */
  writePcm(chunk: Buffer): Promise<void> {
    const stdin = this.proc?.stdin;
    if (!stdin || stdin.destroyed) {
      return Promise.reject(new Error('stdin not writable'));
    }
    return new Promise((resolve, reject) => {
      const ok = stdin.write(chunk, (err) => {
        if (err) reject(err);
      });
      if (ok) {
        resolve();
      } else {
        stdin.once('drain', () => resolve());
      }
    });
  }

  /** Close stdin so the sidecar runs its trailing-flush path. */
  endStdin(): void {
    try {
      this.proc?.stdin.end();
    } catch {
      /* ignore */
    }
  }

  /**
   * Wait for the sidecar to exit on its own after stdin closed (so
   * trailing words get flushed). Resolves on exit or after the
   * quiescence timeout (whichever first), then kills if still running.
   */
  async drain(quiescenceMs: number): Promise<void> {
    if (!this.proc || this.proc.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const onExit = (): void => {
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(() => {
        this.proc?.off('exit', onExit);
        resolve();
      }, quiescenceMs);
      this.proc!.once('exit', onExit);
    });
  }

  kill(): void {
    if (this.killed) return;
    this.killed = true;
    try {
      this.proc?.stdin?.destroy();
    } catch {
      /* ignore */
    }
    try {
      this.proc?.kill();
    } catch {
      /* ignore */
    }
  }

  /** Best-effort tail of stderr for diagnostic messages. */
  recentStderr(): string {
    return this.stderrBuf;
  }
}

export interface RuntimeEnv {
  ok: boolean;
  pythonPath: string;
  scriptPath: string;
  ffmpegOk: boolean;
  fixtureAudio: string;
  fixtureProject: string;
  reasonsMissing: string[];
}

/**
 * Resolve the integration-test environment. Returns `ok: false` with
 * a list of human-readable reasons if any prerequisite is missing.
 */
export function resolveEnv(repoRoot: string): RuntimeEnv {
  const reasons: string[] = [];
  const pythonPath = path.join(repoRoot, 'python', '.venv', 'Scripts', 'python.exe');
  const scriptPath = path.join(repoRoot, 'python', 'whisper_runner.py');
  const fixtureDir = path.join(repoRoot, 'tests', 'fixtures', 'whisper-creep-3lines');
  const fixtureAudio = path.join(fixtureDir, 'recording.m4a');
  const fixtureProject = path.join(fixtureDir, 'project.json');
  if (!fs.existsSync(pythonPath)) reasons.push(`missing python venv: ${pythonPath}`);
  if (!fs.existsSync(scriptPath)) reasons.push(`missing whisper_runner.py: ${scriptPath}`);
  if (!fs.existsSync(fixtureAudio)) reasons.push(`missing fixture audio: ${fixtureAudio}`);
  if (!fs.existsSync(fixtureProject))
    reasons.push(`missing fixture project: ${fixtureProject}`);
  // ffmpeg presence is checked synchronously by trying to spawn -version below.
  let ffmpegOk = false;
  try {
    const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
    const r = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    ffmpegOk = r.status === 0;
  } catch {
    ffmpegOk = false;
  }
  if (!ffmpegOk) reasons.push('ffmpeg not on PATH');
  return {
    ok: reasons.length === 0,
    pythonPath,
    scriptPath,
    ffmpegOk,
    fixtureAudio,
    fixtureProject,
    reasonsMissing: reasons
  };
}
