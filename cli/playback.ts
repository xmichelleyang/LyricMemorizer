import { ChildProcess, spawn } from 'child_process';

export interface PlaybackOptions {
  filePath: string;
  startupLatencyMs?: number;
  ffplayCmd?: string;
  onExit?: () => void;
}

export class Playback {
  private proc: ChildProcess | null = null;
  private startedPerf = 0;
  private latency: number;
  private exited = false;

  constructor(private opts: PlaybackOptions) {
    this.latency = opts.startupLatencyMs ?? 200;
  }

  start(): void {
    const cmd = this.opts.ffplayCmd ?? 'ffplay';
    this.proc = spawn(
      cmd,
      ['-nodisp', '-autoexit', '-loglevel', 'quiet', this.opts.filePath],
      { stdio: ['ignore', 'ignore', 'ignore'] }
    );
    this.startedPerf = performance.now();
    this.proc.on('exit', () => {
      this.exited = true;
      this.opts.onExit?.();
    });
    this.proc.on('error', (e) => {
      this.exited = true;
      console.error(`[ffplay] ${e.message} — is ffplay on PATH?`);
      this.opts.onExit?.();
    });
  }

  /** ms since playback started, with startup-latency offset applied. */
  nowMs(): number {
    if (!this.startedPerf) return 0;
    return performance.now() - this.startedPerf - this.latency;
  }

  isExited(): boolean {
    return this.exited;
  }

  stop(): void {
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill();
      } catch {
        /* ignore */
      }
    }
  }
}
