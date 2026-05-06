import { spawn } from 'child_process';
import { pythonScript } from './paths';
import { pythonExecutable, sidecarEnv } from './python';

export interface DemucsOptions {
  inputPath: string;
  outputPath: string;
  onProgress?: (percent: number, message?: string) => void;
}

export interface DemucsResult {
  instrumentalPath: string;
  vocalsPath: string | null;
}

/**
 * Spawn the bundled Python demucs runner. Writes the instrumental mix to
 * `outputPath` and (when supported) `vocals.wav` next to it. Reports
 * progress as JSON lines on stdout:
 *   {"type":"progress","percent":42,"message":"separating"}
 *   {"type":"done","outputPath":"...","vocalsPath":"..."}
 *   {"type":"error","message":"..."}
 */
export function runDemucs(opts: DemucsOptions): Promise<DemucsResult> {
  return new Promise((resolve, reject) => {
    const script = pythonScript('demucs_runner.py');
    const py = pythonExecutable();
    const proc = spawn(
      py,
      [script, '--input', opts.inputPath, '--output', opts.outputPath],
      { stdio: ['ignore', 'pipe', 'pipe'], env: sidecarEnv() }
    );

    let stderr = '';
    let buf = '';
    let result: DemucsResult = { instrumentalPath: opts.outputPath, vocalsPath: null };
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
          else if (msg.type === 'done') {
            result = {
              instrumentalPath: msg.outputPath ?? opts.outputPath,
              vocalsPath: msg.vocalsPath ?? null
            };
          } else if (msg.type === 'error') reject(new Error(msg.message));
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
      if (code === 0) resolve(result);
      else reject(new Error(`demucs exited ${code}: ${stderr}`));
    });
  });
}
