import { describe, it, expect } from 'vitest';
import { encodeWav, encodeWavFloat32 } from '../audio/encodeWav';

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  return Array.from(bytes.subarray(offset, offset + length))
    .map((b) => String.fromCharCode(b))
    .join('');
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) >>> 0;
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

describe('encodeWav', () => {
  it('writes a valid mono 16kHz PCM-16 header and concatenates all chunks', () => {
    const chunkA = new Int16Array([0, 1, -1, 32767, -32768]);
    const chunkB = new Int16Array([100, 200, 300]);
    const wav = encodeWav([chunkA, chunkB], { sampleRate: 16000 });

    expect(readAscii(wav, 0, 4)).toBe('RIFF');
    expect(readAscii(wav, 8, 4)).toBe('WAVE');
    expect(readAscii(wav, 12, 4)).toBe('fmt ');
    expect(readU32LE(wav, 16)).toBe(16); // fmt size
    expect(readU16LE(wav, 20)).toBe(1); // PCM format
    expect(readU16LE(wav, 22)).toBe(1); // mono
    expect(readU32LE(wav, 24)).toBe(16000); // sample rate
    expect(readU32LE(wav, 28)).toBe(16000 * 1 * 2); // byte rate
    expect(readU16LE(wav, 32)).toBe(2); // block align
    expect(readU16LE(wav, 34)).toBe(16); // bits per sample

    expect(readAscii(wav, 36, 4)).toBe('data');
    const dataSize = readU32LE(wav, 40);
    const totalSamples = chunkA.length + chunkB.length;
    expect(dataSize).toBe(totalSamples * 2);

    // Total file length = 44 (header) + dataSize.
    expect(wav.byteLength).toBe(44 + dataSize);

    // Round-trip the PCM bytes.
    const pcm = new Int16Array(
      wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + 44 + dataSize)
    );
    expect(Array.from(pcm)).toEqual([
      ...Array.from(chunkA),
      ...Array.from(chunkB)
    ]);
  });

  it('rejects invalid sample rates and channel counts', () => {
    expect(() => encodeWav([], { sampleRate: 0 })).toThrow();
    expect(() => encodeWav([], { sampleRate: 16000, channels: 0 })).toThrow();
    expect(() =>
      encodeWav([], { sampleRate: Number.NaN })
    ).toThrow();
  });

  it('produces a header-only file when given no audio', () => {
    const wav = encodeWav([], { sampleRate: 16000 });
    expect(wav.byteLength).toBe(44);
    expect(readU32LE(wav, 40)).toBe(0); // data size
  });
});

describe('encodeWavFloat32', () => {
  it('converts Float32 [-1, 1] to little-endian 16-bit PCM with clamping', () => {
    // 0 -> 0, 1 -> 32767, -1 -> -32768, 0.5 -> 16383 (0.5 * 0x7fff floored),
    // -0.5 -> -16384 (-0.5 * 0x8000), 2 -> clamped to 32767, -2 -> clamped to -32768.
    const chunk = new Float32Array([0, 1, -1, 0.5, -0.5, 2, -2]);
    const wav = encodeWavFloat32([chunk], { sampleRate: 48000 });

    expect(readU32LE(wav, 24)).toBe(48000); // native rate preserved
    expect(readU16LE(wav, 20)).toBe(1); // PCM
    expect(readU16LE(wav, 34)).toBe(16); // bits per sample
    const dataSize = readU32LE(wav, 40);
    expect(dataSize).toBe(chunk.length * 2);

    const view = new DataView(wav.buffer, wav.byteOffset + 44, dataSize);
    const got: number[] = [];
    for (let i = 0; i < chunk.length; i++) got.push(view.getInt16(i * 2, true));
    expect(got).toEqual([0, 32767, -32768, 16383, -16384, 32767, -32768]);
  });

  it('concatenates multiple Float32 chunks in order', () => {
    const a = new Float32Array([0.25, -0.25]);
    const b = new Float32Array([0.75]);
    const wav = encodeWavFloat32([a, b], { sampleRate: 44100 });
    expect(readU32LE(wav, 40)).toBe(3 * 2);
    const view = new DataView(wav.buffer, wav.byteOffset + 44, 6);
    expect([
      view.getInt16(0, true),
      view.getInt16(2, true),
      view.getInt16(4, true)
    ]).toEqual([
      Math.floor(0.25 * 0x7fff),
      Math.floor(-0.25 * 0x8000),
      Math.floor(0.75 * 0x7fff)
    ]);
  });
});
