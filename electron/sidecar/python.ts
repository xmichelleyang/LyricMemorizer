import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Resolve the Python interpreter to use for sidecar scripts.
 *
 * Resolution order:
 *   1. LYRIC_PYTHON env var (explicit override).
 *   2. python/.venv/Scripts/python.exe (Windows) or python/.venv/bin/python
 *      (mac/linux), relative to the repo root in dev or process.resourcesPath
 *      when packaged.
 *   3. "python" on PATH.
 */
export function pythonExecutable(): string {
  const override = process.env.LYRIC_PYTHON;
  if (override && fs.existsSync(override)) return override;
  if (override) return override; // user set it, trust them even if missing

  const isWin = process.platform === 'win32';
  const venvRel = isWin
    ? path.join('python', '.venv', 'Scripts', 'python.exe')
    : path.join('python', '.venv', 'bin', 'python');

  const roots = app.isPackaged
    ? [process.resourcesPath]
    : [
        path.join(__dirname, '..', '..'),
        path.join(__dirname, '..', '..', '..'),
        process.cwd()
      ];

  for (const root of roots) {
    const candidate = path.join(root, venvRel);
    if (fs.existsSync(candidate)) return candidate;
  }

  return isWin ? 'python.exe' : 'python';
}

/**
 * Augment a child process's PATH so eSpeak NG (needed by aeneas) is found
 * even if the system PATH wasn't refreshed since the installer ran.
 */
export function sidecarEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (process.platform === 'win32') {
    const espeakDirs = [
      'C:\\Program Files\\eSpeak NG',
      'C:\\Program Files (x86)\\eSpeak NG'
    ];
    const existing = env.PATH ?? env.Path ?? '';
    const parts = existing.split(';').filter(Boolean);
    for (const dir of espeakDirs) {
      if (fs.existsSync(dir) && !parts.some((p) => p.toLowerCase() === dir.toLowerCase())) {
        parts.unshift(dir);
      }
    }
    env.PATH = parts.join(';');
  }
  return env;
}
