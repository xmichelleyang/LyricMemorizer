import { spawn } from 'node:child_process';

/**
 * Decode an audio file to 16 kHz mono signed-16-bit little-endian PCM
 * via ffmpeg, returning the raw PCM bytes. This matches the format the
 * Whisper sidecar (`python/whisper_runner.py`) expects on stdin.
 */
export function decodeToPcm16(audioPath: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ff = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        audioPath,
        '-ac',
        '1',
        '-ar',
        '16000',
        '-f',
        's16le',
        '-'
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const chunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    ff.stdout.on('data', (c: Buffer) => chunks.push(c));
    ff.stderr.on('data', (c: Buffer) => errChunks.push(c));
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code === 0) {
        resolve(Buffer.concat(chunks));
      } else {
        const err = Buffer.concat(errChunks).toString('utf8').trim();
        reject(
          new Error(
            `ffmpeg exited with code ${code} decoding ${audioPath}: ${err || '(no stderr)'}`
          )
        );
      }
    });
  });
}

export const PCM_SAMPLE_RATE = 16000;
export const PCM_BYTES_PER_SAMPLE = 2;

export function pcmDurationMs(buf: Buffer): number {
  return (buf.byteLength / PCM_BYTES_PER_SAMPLE / PCM_SAMPLE_RATE) * 1000;
}
