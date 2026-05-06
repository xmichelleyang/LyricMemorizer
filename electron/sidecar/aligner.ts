import { spawn } from 'child_process';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { AlignedWord } from '../../shared/types';
import { pythonScript } from './paths';
import { pythonExecutable, sidecarEnv } from './python';

export interface AlignOptions {
  audioPath: string;
  lyricsText: string;
  onProgress?: (percent: number, message?: string) => void;
}

/**
 * Spawn the bundled Python aligner (aeneas). Reports progress lines and
 * finally an aligned result like:
 *   {"type":"done","words":[{"word":"hello","startMs":120,"endMs":380,"lineIdx":0}, ...]}
 */
export function runAlign(opts: AlignOptions): Promise<AlignedWord[]> {
  return new Promise((resolve, reject) => {
    const script = pythonScript('align_runner.py');
    const py = pythonExecutable();

    const lyricsTmp = path.join(os.tmpdir(), `lyrics-${Date.now()}.txt`);
    fs.writeFileSync(lyricsTmp, opts.lyricsText, 'utf8');

    const proc = spawn(
      py,
      [script, '--audio', opts.audioPath, '--lyrics', lyricsTmp],
      { stdio: ['ignore', 'pipe', 'pipe'], env: sidecarEnv() }
    );

    let stderr = '';
    let buf = '';
    let result: AlignedWord[] | null = null;
    proc.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.type === 'progress') opts.onProgress?.(msg.percent, msg.message);
          else if (msg.type === 'done') result = msg.words as AlignedWord[];
          else if (msg.type === 'error') reject(new Error(msg.message));
        } catch {
          /* non-JSON lines are ignored */
        }
      }
    });
    proc.stderr.on('data', (c: Buffer) => {
      stderr += c.toString('utf8');
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      try {
        fs.unlinkSync(lyricsTmp);
      } catch {
        /* ignore */
      }
      if (code !== 0) reject(new Error(`aligner exited ${code}: ${stderr}`));
      else if (!result) reject(new Error('aligner finished but produced no result'));
      else resolve(result);
    });
  });
}
