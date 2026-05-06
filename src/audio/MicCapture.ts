/**
 * Captures the microphone and emits two parallel streams:
 *
 *   1. `onAudio`   — mono Int16 at 16 kHz (anti-alias filtered + downsampled),
 *                    suitable for the Whisper sidecar.
 *   2. `onRawAudio` — mono Float32 at the AudioContext's native sample rate
 *                    (typically 44.1/48 kHz), suitable for high-quality
 *                    recording / save-to-WAV.
 *
 * The Whisper branch routes the source through two cascaded biquad
 * lowpass filters (~7500 Hz, Q=0.707, ≈24 dB/oct) before the linear-
 * interp decimation. This eliminates aliasing of high-frequency content
 * (8–24 kHz on a 48k mic) back into the audible band — important for
 * sung input, where strong harmonics in that range would otherwise
 * smear into the formants Whisper relies on.
 */
const PROCESSOR_SRC = `
class CaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    // Send a copy; the buffer is reused.
    this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor('capture-processor', CaptureProcessor);

class RawProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor('raw-processor', RawProcessor);
`;

export interface MicCaptureOptions {
  deviceId?: string | null;
  /** Called with mono Int16 PCM at 16 kHz (anti-alias filtered). */
  onAudio: (pcm16: Int16Array, sampleRate: number) => void;
  /**
   * Optional callback with the raw native-rate mono Float32 audio,
   * tapped directly off the source before any filtering or decimation.
   * Use this for saving high-quality recordings.
   */
  onRawAudio?: (frame: Float32Array, sampleRate: number) => void;
  /**
   * Optional level callback, invoked roughly every audio frame with the
   * RMS amplitude of that frame in [0..1]. Use to render a level meter.
   */
  onLevel?: (rms: number) => void;
  /** Browser audio constraints — default false (better for singing). */
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
}

export class MicCapture {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private rawNode: AudioWorkletNode | null = null;
  private lpf1: BiquadFilterNode | null = null;
  private lpf2: BiquadFilterNode | null = null;
  private targetRate = 16000;
  private resampleAcc = 0;
  private muted = false;

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  async start(opts: MicCaptureOptions): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: opts.deviceId ? { exact: opts.deviceId } : undefined,
        channelCount: 1,
        echoCancellation: opts.echoCancellation ?? false,
        noiseSuppression: opts.noiseSuppression ?? false,
        autoGainControl: opts.autoGainControl ?? false
      }
    });

    this.ctx = new AudioContext();
    const blob = new Blob([PROCESSOR_SRC], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    await this.ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);

    const source = this.ctx.createMediaStreamSource(this.stream);
    const inputRate = this.ctx.sampleRate;
    const ratio = inputRate / this.targetRate;

    // Anti-alias filter for the Whisper branch only. Two cascaded
    // biquad lowpasses give ~24 dB/octave rolloff. Cutoff is set well
    // below the 16 kHz Nyquist (8000 Hz) so the transition band lands
    // mostly in the inaudible/aliased region.
    const cutoff = Math.min(7500, inputRate / 2 - 100);
    this.lpf1 = this.ctx.createBiquadFilter();
    this.lpf1.type = 'lowpass';
    this.lpf1.frequency.value = cutoff;
    this.lpf1.Q.value = 0.707;
    this.lpf2 = this.ctx.createBiquadFilter();
    this.lpf2.type = 'lowpass';
    this.lpf2.frequency.value = cutoff;
    this.lpf2.Q.value = 0.707;

    this.node = new AudioWorkletNode(this.ctx, 'capture-processor');
    this.rawNode = new AudioWorkletNode(this.ctx, 'raw-processor');

    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      if (this.muted) return;
      const inSamples = e.data;
      // RMS level (always emit, even before downsample) so the meter shows
      // mic activity regardless of resample state.
      if (opts.onLevel) {
        let sumSq = 0;
        for (let i = 0; i < inSamples.length; i++) {
          const v = inSamples[i];
          sumSq += v * v;
        }
        opts.onLevel(Math.sqrt(sumSq / Math.max(1, inSamples.length)));
      }
      // Linear-interpolation decimation to 16k. Input is already
      // band-limited by the upstream LPF cascade, so aliasing is
      // suppressed.
      const outLen = Math.floor((inSamples.length + this.resampleAcc) / ratio);
      if (outLen <= 0) {
        this.resampleAcc += inSamples.length;
        return;
      }
      const out = new Int16Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const srcIdx = i * ratio - this.resampleAcc;
        const i0 = Math.floor(srcIdx);
        const i1 = Math.min(i0 + 1, inSamples.length - 1);
        const frac = srcIdx - i0;
        const sample =
          i0 < 0
            ? inSamples[0]
            : inSamples[i0] * (1 - frac) + inSamples[i1] * frac;
        const s = Math.max(-1, Math.min(1, sample));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      this.resampleAcc = (inSamples.length + this.resampleAcc) - outLen * ratio;
      opts.onAudio(out, this.targetRate);
    };

    this.rawNode.port.onmessage = (e: MessageEvent<Float32Array>) => {
      if (this.muted) return;
      if (!opts.onRawAudio) return;
      // Frame is already a copy from the worklet; pass through directly.
      opts.onRawAudio(e.data, inputRate);
    };

    // Whisper branch: source -> LPF -> LPF -> downsample worklet
    source.connect(this.lpf1);
    this.lpf1.connect(this.lpf2);
    this.lpf2.connect(this.node);
    // Raw save branch: source -> raw passthrough worklet (no filter)
    source.connect(this.rawNode);
    // Do NOT connect to destination - we don't want to hear ourselves.
  }

  async stop(): Promise<void> {
    this.node?.disconnect();
    this.node = null;
    this.rawNode?.disconnect();
    this.rawNode = null;
    this.lpf1?.disconnect();
    this.lpf1 = null;
    this.lpf2?.disconnect();
    this.lpf2 = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.ctx) {
      await this.ctx.close();
      this.ctx = null;
    }
    this.resampleAcc = 0;
  }
}
