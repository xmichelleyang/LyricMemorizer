import * as fs from 'fs';
import * as path from 'path';

/** CLI-side mirror of electron/sidecar/python.ts (no electron import). */
export function pythonExecutable(): string {
  const override = process.env.LYRIC_PYTHON;
  if (override) return override;
  const isWin = process.platform === 'win32';
  const venvRel = isWin
    ? path.join('python', '.venv', 'Scripts', 'python.exe')
    : path.join('python', '.venv', 'bin', 'python');
  const roots = [
    path.resolve(__dirname, '..', '..'),
    path.resolve(__dirname, '..'),
    process.cwd()
  ];
  for (const root of roots) {
    const candidate = path.join(root, venvRel);
    if (fs.existsSync(candidate)) return candidate;
  }
  return isWin ? 'python.exe' : 'python';
}

export function pythonScript(name: string): string {
  const roots = [
    path.resolve(__dirname, '..', '..', 'python'),
    path.resolve(__dirname, '..', 'python'),
    path.resolve(process.cwd(), 'python')
  ];
  for (const root of roots) {
    const candidate = path.join(root, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.resolve(process.cwd(), 'python', name);
}
