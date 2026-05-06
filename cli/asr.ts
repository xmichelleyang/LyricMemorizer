import { ChildProcess, spawn } from 'child_process';
import { pythonExecutable, pythonScript } from './pythonPath';

export type AsrEngine = 'vosk' | 'whisper';

export interface AsrWord {
  word: string;
  startMs: number;
  endMs: number;
}

export interface AsrOptions {
  engine?: AsrEngine;
  whisperModel?: string;
  whisperCompute?: string;
  whisperPrompt?: string;
  micName?: string;
  ffmpegCmd?: string;
  onWord: (w: AsrWord) => void;
  onReady?: () => void;
  onError?: (msg: string) => void;
}

function dshowArg(mic: string): string {
  return `audio=${mic}`;
}

function defaultMic(): { format: string; arg: string } {
  if (process.platform === 'win32') {
    return { format: 'dshow', arg: dshowArg('Microphone') };
  }
  if (process.platform === 'darwin') {
    return { format: 'avfoundation', arg: ':0' };
  }
  return { format: 'alsa', arg: 'default' };
}

export class AsrPipeline {
  private ffmpeg: ChildProcess | null = null;
  private py: ChildProcess | null = null;
  private buf = '';
  private stopped = false;

  constructor(private opts: AsrOptions) {}

  start(): void {
    const py = pythonExecutable();
    const engine: AsrEngine = this.opts.engine ?? 'whisper';
    const scriptName = engine === 'whisper' ? 'whisper_runner.py' : 'asr_runner.py';
    const script = pythonScript(scriptName);
    const args: string[] = [script];
    if (engine === 'whisper') {
      if (this.opts.whisperModel) args.push('--model', this.opts.whisperModel);
      if (this.opts.whisperCompute) args.push('--compute', this.opts.whisperCompute);
      // initial-prompt is no longer a process arg — it's sent via the
      // runtime control protocol once the sidecar is ready (see below).
    }
    this.py = spawn(py, args, { stdio: ['pipe', 'pipe', 'pipe'] });

    this.py.stdout!.setEncoding('utf8');
    this.py.stdout!.on('data', (chunk: string) => {
      this.buf += chunk;
      let nl: number;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.ready) {
            // Send the lyric prompt as a runtime control before mic
            // starts, so the warm-cache control protocol stays the
            // single source of truth for prompt biasing.
            if (engine === 'whisper' && this.opts.whisperPrompt && this.py?.stdin) {
              const payload = JSON.stringify({
                control: 'reset',
                initialPrompt: this.opts.whisperPrompt
              });
              try {
                this.py.stdin.write(payload + '\n');
              } catch {
                /* ignore */
              }
            }
            this.startMic();
            this.opts.onReady?.();
          } else if (msg.reset) {
            // ack — no-op for CLI
          } else if (msg.error) {
            this.opts.onError?.(msg.error);
          } else if (msg.word) {
            this.opts.onWord({
              word: String(msg.word),
              startMs: Number(msg.startMs) || 0,
              endMs: Number(msg.endMs) || 0
            });
          }
        } catch {
          /* ignore non-JSON */
        }
      }
    });
    this.py.stderr!.on('data', (c: Buffer) => process.stderr.write(c));
    this.py.on('error', (e) => this.opts.onError?.(`python sidecar: ${e.message}`));
    this.py.on('exit', (code) => {
      if (!this.stopped && code !== 0)
        this.opts.onError?.(`python sidecar exited with code ${code}`);
    });
  }

  private startMic(): void {
    const cmd = this.opts.ffmpegCmd ?? 'ffmpeg';
    const dev = this.opts.micName
      ? { format: defaultMic().format, arg: dshowArg(this.opts.micName) }
      : defaultMic();
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      dev.format,
      '-i',
      dev.arg,
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      '-'
    ];
    this.ffmpeg = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.ffmpeg.stdout!.on('data', (chunk: Buffer) => {
      if (this.py && this.py.stdin && !this.py.stdin.destroyed) {
        this.py.stdin.write(chunk);
      }
    });
    this.ffmpeg.stderr!.on('data', (c: Buffer) => process.stderr.write(c));
    this.ffmpeg.on('error', (e) =>
      this.opts.onError?.(`ffmpeg: ${e.message} — is ffmpeg on PATH?`)
    );
    this.ffmpeg.on('exit', (code) => {
      if (!this.stopped && code !== 0)
        this.opts.onError?.(`ffmpeg exited with code ${code}`);
      try {
        this.py?.stdin?.end();
      } catch {
        /* ignore */
      }
    });
  }

  stop(): void {
    this.stopped = true;
    try {
      this.ffmpeg?.kill();
    } catch {
      /* ignore */
    }
    try {
      this.py?.stdin?.end();
    } catch {
      /* ignore */
    }
    try {
      this.py?.kill();
    } catch {
      /* ignore */
    }
  }
}
