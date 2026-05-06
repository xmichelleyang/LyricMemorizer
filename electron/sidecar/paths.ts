import { app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Resolve a python sidecar script path that works both in dev (script lives
 * at <repo>/python/) and when the app is packaged (script lives at
 * <resourcesPath>/python/).
 */
export function pythonScript(name: string): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'python', name);
  }
  // dev: __dirname is dist-electron/sidecar
  const candidates = [
    path.join(__dirname, '..', '..', 'python', name),
    path.join(__dirname, '..', 'python', name),
    path.join(process.cwd(), 'python', name)
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}
