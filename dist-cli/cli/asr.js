"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AsrPipeline = void 0;
const child_process_1 = require("child_process");
const pythonPath_1 = require("./pythonPath");
function dshowArg(mic) {
    return `audio=${mic}`;
}
function defaultMic() {
    if (process.platform === 'win32') {
        return { format: 'dshow', arg: dshowArg('Microphone') };
    }
    if (process.platform === 'darwin') {
        return { format: 'avfoundation', arg: ':0' };
    }
    return { format: 'alsa', arg: 'default' };
}
class AsrPipeline {
    constructor(opts) {
        this.opts = opts;
        this.ffmpeg = null;
        this.py = null;
        this.buf = '';
        this.stopped = false;
    }
    start() {
        const py = (0, pythonPath_1.pythonExecutable)();
        const engine = this.opts.engine ?? 'whisper';
        const scriptName = engine === 'whisper' ? 'whisper_runner.py' : 'asr_runner.py';
        const script = (0, pythonPath_1.pythonScript)(scriptName);
        const args = [script];
        if (engine === 'whisper') {
            if (this.opts.whisperModel)
                args.push('--model', this.opts.whisperModel);
            if (this.opts.whisperCompute)
                args.push('--compute', this.opts.whisperCompute);
            // initial-prompt is no longer a process arg — it's sent via the
            // runtime control protocol once the sidecar is ready (see below).
        }
        this.py = (0, child_process_1.spawn)(py, args, { stdio: ['pipe', 'pipe', 'pipe'] });
        this.py.stdout.setEncoding('utf8');
        this.py.stdout.on('data', (chunk) => {
            this.buf += chunk;
            let nl;
            while ((nl = this.buf.indexOf('\n')) >= 0) {
                const line = this.buf.slice(0, nl).trim();
                this.buf = this.buf.slice(nl + 1);
                if (!line)
                    continue;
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
                            }
                            catch {
                                /* ignore */
                            }
                        }
                        this.startMic();
                        this.opts.onReady?.();
                    }
                    else if (msg.reset) {
                        // ack — no-op for CLI
                    }
                    else if (msg.error) {
                        this.opts.onError?.(msg.error);
                    }
                    else if (msg.word) {
                        this.opts.onWord({
                            word: String(msg.word),
                            startMs: Number(msg.startMs) || 0,
                            endMs: Number(msg.endMs) || 0
                        });
                    }
                }
                catch {
                    /* ignore non-JSON */
                }
            }
        });
        this.py.stderr.on('data', (c) => process.stderr.write(c));
        this.py.on('error', (e) => this.opts.onError?.(`python sidecar: ${e.message}`));
        this.py.on('exit', (code) => {
            if (!this.stopped && code !== 0)
                this.opts.onError?.(`python sidecar exited with code ${code}`);
        });
    }
    startMic() {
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
        this.ffmpeg = (0, child_process_1.spawn)(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        this.ffmpeg.stdout.on('data', (chunk) => {
            if (this.py && this.py.stdin && !this.py.stdin.destroyed) {
                this.py.stdin.write(chunk);
            }
        });
        this.ffmpeg.stderr.on('data', (c) => process.stderr.write(c));
        this.ffmpeg.on('error', (e) => this.opts.onError?.(`ffmpeg: ${e.message} — is ffmpeg on PATH?`));
        this.ffmpeg.on('exit', (code) => {
            if (!this.stopped && code !== 0)
                this.opts.onError?.(`ffmpeg exited with code ${code}`);
            try {
                this.py?.stdin?.end();
            }
            catch {
                /* ignore */
            }
        });
    }
    stop() {
        this.stopped = true;
        try {
            this.ffmpeg?.kill();
        }
        catch {
            /* ignore */
        }
        try {
            this.py?.stdin?.end();
        }
        catch {
            /* ignore */
        }
        try {
            this.py?.kill();
        }
        catch {
            /* ignore */
        }
    }
}
exports.AsrPipeline = AsrPipeline;
