/**
 * Encodes one or more Int16 PCM chunks into a canonical RIFF/WAVE blob
 * (16-bit PCM, mono by default). The output is a single contiguous
 * Uint8Array suitable for writing to disk or shipping over IPC.
 *
 *   [RIFF header 12 bytes]
 *   [fmt  subchunk 24 bytes]
 *   [data subchunk 8 + N bytes]
 */
export interface EncodeWavOptions {
  sampleRate: number;
  channels?: number;
}

function writeWavHeader(
  view: DataView,
  channels: number,
  sampleRate: number,
  dataSize: number
): number {
  let off = 0;
  const bytesPerSample = 2;
  const fmtSize = 16;
  const riffSize = 4 + (8 + fmtSize) + (8 + dataSize);
  const writeAscii = (s: string): void => {
    for (let i = 0; i < s.length; i++) view.setUint8(off++, s.charCodeAt(i));
  };
  const writeU32 = (v: number): void => {
    view.setUint32(off, v, true);
    off += 4;
  };
  const writeU16 = (v: number): void => {
    view.setUint16(off, v, true);
    off += 2;
  };
  writeAscii('RIFF');
  writeU32(riffSize);
  writeAscii('WAVE');
  writeAscii('fmt ');
  writeU32(fmtSize);
  writeU16(1); // PCM
  writeU16(channels);
  writeU32(sampleRate);
  writeU32(sampleRate * channels * bytesPerSample); // byteRate
  writeU16(channels * bytesPerSample); // blockAlign
  writeU16(8 * bytesPerSample); // bitsPerSample
  writeAscii('data');
  writeU32(dataSize);
  return off;
}

function validateOpts(opts: EncodeWavOptions): { channels: number } {
  const channels = opts.channels ?? 1;
  if (channels < 1 || !Number.isFinite(channels)) {
    throw new Error(`encodeWav: invalid channels=${channels}`);
  }
  if (!Number.isFinite(opts.sampleRate) || opts.sampleRate <= 0) {
    throw new Error(`encodeWav: invalid sampleRate=${opts.sampleRate}`);
  }
  return { channels };
}

export function encodeWav(
  chunks: Int16Array[],
  opts: EncodeWavOptions
): Uint8Array {
  const { channels } = validateOpts(opts);
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;
  const bytesPerSample = 2;
  const dataSize = totalSamples * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const dataOffStart = writeWavHeader(view, channels, opts.sampleRate, dataSize);
  const out = new Uint8Array(buf);
  let dataOff = dataOffStart;
  for (const c of chunks) {
    const bytes = new Uint8Array(c.buffer, c.byteOffset, c.byteLength);
    out.set(bytes, dataOff);
    dataOff += bytes.length;
  }
  return out;
}

/**
 * Like {@link encodeWav} but accepts Float32 chunks in [-1, 1] (e.g. raw
 * frames straight off an `AudioWorkletProcessor`). Samples are clamped
 * and converted to little-endian 16-bit PCM. The resulting WAV is byte-
 * compatible with what Whisper / ffmpeg / OS players expect for
 * `audioFormat=1` (PCM-16).
 */
export function encodeWavFloat32(
  chunks: Float32Array[],
  opts: EncodeWavOptions
): Uint8Array {
  const { channels } = validateOpts(opts);
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;
  const bytesPerSample = 2;
  const dataSize = totalSamples * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  let off = writeWavHeader(view, channels, opts.sampleRate, dataSize);
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++) {
      const v = c[i];
      const clamped = v < -1 ? -1 : v > 1 ? 1 : v;
      const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      view.setInt16(off, int16 | 0, true);
      off += 2;
    }
  }
  return new Uint8Array(buf);
}
