"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Playback = void 0;
const child_process_1 = require("child_process");
class Playback {
    constructor(opts) {
        this.opts = opts;
        this.proc = null;
        this.startedPerf = 0;
        this.exited = false;
        this.latency = opts.startupLatencyMs ?? 200;
    }
    start() {
        const cmd = this.opts.ffplayCmd ?? 'ffplay';
        this.proc = (0, child_process_1.spawn)(cmd, ['-nodisp', '-autoexit', '-loglevel', 'quiet', this.opts.filePath], { stdio: ['ignore', 'ignore', 'ignore'] });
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
    nowMs() {
        if (!this.startedPerf)
            return 0;
        return performance.now() - this.startedPerf - this.latency;
    }
    isExited() {
        return this.exited;
    }
    stop() {
        if (this.proc && !this.proc.killed) {
            try {
                this.proc.kill();
            }
            catch {
                /* ignore */
            }
        }
    }
}
exports.Playback = Playback;
