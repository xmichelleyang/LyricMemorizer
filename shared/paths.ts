import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Roaming app-data root used by Electron's app.getPath('userData') for the
 * `lyric-memorizer` app. Computed identically here so the CLI and the
 * Electron main process see the same projects folder.
 */
export function userDataDir(appName = 'lyric-memorizer'): string {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, appName);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  }
  const xdg = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config');
  return path.join(xdg, appName);
}

export function projectsDir(): string {
  const dir = path.join(userDataDir(), 'projects');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function settingsPath(): string {
  return path.join(userDataDir(), 'settings.json');
}

/** Where the CLI caches downloaded ASR models. Same for both processes. */
export function voskModelDir(): string {
  const root = path.join(os.homedir(), '.lyric-memorizer', 'vosk-model-small-en-us-0.15');
  return root;
}
