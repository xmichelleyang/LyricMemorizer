import { spawn } from 'child_process';
import { pythonScript } from './paths';
import { pythonExecutable, sidecarEnv } from './python';

export interface OffsetOptions {
  originalPath: string;
  karaokePath: string;
  onProgress?: (percent: number, message?: string) => void;
}

export interface OffsetResult {
  offsetMs: number;
  confidence: number;
}

export function runOffset(opts: OffsetOptions): Promise<OffsetResult> {
  return new Promise((resolve, reject) => {
    const script = pythonScript('offset_runner.py');
    const py = pythonExecutable();
    const proc = spawn(
      py,
      [script, '--original', opts.originalPath, '--karaoke', opts.karaokePath],
      { stdio: ['ignore', 'pipe', 'pipe'], env: sidecarEnv() }
    );

    let stderr = '';
    let buf = '';
    let result: OffsetResult | null = null;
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
          else if (msg.type === 'done')
            result = { offsetMs: msg.offsetMs, confidence: msg.confidence };
          else if (msg.type === 'error') reject(new Error(msg.message));
        } catch {
          /* ignore non-JSON */
        }
      }
    });
    proc.stderr.on('data', (c: Buffer) => {
      stderr += c.toString('utf8');
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) reject(new Error(`offset runner exited ${code}: ${stderr}`));
      else if (!result) reject(new Error('offset runner produced no result'));
      else resolve(result);
    });
  });
}
