import { app, BrowserWindow, ipcMain, dialog, Menu, session, protocol, net } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as url from 'url';
import { IPC } from '../shared/ipc';
import {
  AppSettings,
  AlignedWord,
  DEFAULT_SETTINGS,
  ProjectManifest,
  SessionRecord,
  WhisperCompute,
  WhisperModelSize
} from '../shared/types';
import { runDemucs } from './sidecar/demucs';
import { runAlign } from './sidecar/aligner';
import { runOffset } from './sidecar/offset';
import { runPreflight } from './preflight';
import { searchLrclib, getLrclibById } from './lyricsApi';
import { WhisperSidecar } from './whisperSidecar';
import { slugifyTitle } from '../shared/slug';

const isDev = !app.isPackaged;

function projectsDir(): string {
  const dir = path.join(app.getPath('userData'), 'projects');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function settingsPath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function readSettings(): AppSettings {
  try {
    const raw = fs.readFileSync(settingsPath(), 'utf8');
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function writeSettings(s: AppSettings): void {
  fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2), 'utf8');
}

function projectDir(id: string): string {
  return path.join(projectsDir(), id);
}

function readManifest(id: string): ProjectManifest {
  const p = path.join(projectDir(id), 'project.json');
  const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<ProjectManifest>;
  // Back-compat: older manifests don't have vocalsPath. If a vocals.wav was
  // produced by a later Demucs run, pick it up automatically.
  const dir = projectDir(id);
  const inferredVocals = path.join(dir, 'vocals.wav');
  const filled = { ...(raw as ProjectManifest) };
  if (filled.vocalsPath == null) {
    filled.vocalsPath = fs.existsSync(inferredVocals) ? inferredVocals : null;
  }
  return filled;
}

function writeManifest(m: ProjectManifest): void {
  const dir = projectDir(m.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(m, null, 2), 'utf8');
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: '#101114',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    void win.loadURL(process.env.VITE_DEV_SERVER_URL);
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    void win.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'));
  }

  return win;
}

function fmtMs(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  const cs = Math.floor((ms % 1000) / 10);
  return `${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}.${cs.toString().padStart(2, '0')}`;
}

function renderReport(s: SessionRecord): string {
  const lines: string[] = [];
  lines.push(`Session ${s.id}`);
  lines.push(`Started: ${s.startedAt}`);
  lines.push(`Ended:   ${s.endedAt}`);
  lines.push(
    `Accuracy: ${(s.accuracy * 100).toFixed(1)}% (${s.misses.length} misses / ${s.totalWords} words)`
  );
  lines.push('');
  for (const m of s.misses) {
    const heard = m.heard ?? '<silence>';
    lines.push(`[${fmtMs(m.atMs)}] expected "${m.expected}"  heard "${heard}"  (${m.reason})`);
  }
  return lines.join('\n');
}

function registerIpc(getWin: () => BrowserWindow | null): void {
  ipcMain.handle(IPC.pickMp3, async () => {
    const r = await dialog.showOpenDialog({
      title: 'Pick the song MP3',
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'm4a', 'flac'] }]
    });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle(IPC.pickKaraoke, async () => {
    const r = await dialog.showOpenDialog({
      title: 'Pick the karaoke (no vocals) track',
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'm4a', 'flac'] }]
    });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle(IPC.createProject, async (_e, m: ProjectManifest) => {
    writeManifest(m);
    return m;
  });

  ipcMain.handle(IPC.listProjects, async () => {
    const dir = projectsDir();
    const ids = fs
      .readdirSync(dir)
      .filter((f) => fs.existsSync(path.join(dir, f, 'project.json')));
    return ids.map((id) => readManifest(id));
  });

  ipcMain.handle(IPC.loadProject, async (_e, id: string) => readManifest(id));

  ipcMain.handle(IPC.deleteProject, async (_e, id: string) => {
    if (!id || /[\\/:*?"<>|]/.test(id) || id.includes('..')) {
      throw new Error(`invalid project id: ${id}`);
    }
    const root = projectsDir();
    const target = path.resolve(projectDir(id));
    if (!target.startsWith(path.resolve(root) + path.sep)) {
      throw new Error('refusing to delete outside projects dir');
    }
    await fs.promises.rm(target, { recursive: true, force: true });
    return { ok: true };
  });

  ipcMain.handle(IPC.saveAlignment, async (_e, id: string, alignment: AlignedWord[]) => {
    if (!Array.isArray(alignment)) throw new Error('alignment must be an array');
    const m = readManifest(id);
    m.alignment = alignment;
    writeManifest(m);
    return m;
  });

  ipcMain.handle(IPC.searchLyrics, async (_e, opts: { track: string; artist?: string }) => {
    return searchLrclib(opts);
  });
  ipcMain.handle(IPC.fetchLyrics, async (_e, id: number) => {
    return getLrclibById(id);
  });

  ipcMain.handle(IPC.runDemucs, async (_e, projectId: string) => {
    const m = readManifest(projectId);
    const outPath = path.join(projectDir(projectId), 'instrumental.wav');
    const r = await runDemucs({
      inputPath: m.originalMp3Path,
      outputPath: outPath,
      onProgress: (percent, message) => {
        getWin()?.webContents.send(IPC.sidecarProgress, {
          job: 'demucs',
          projectId,
          percent,
          message
        });
      }
    });
    m.instrumentalPath = r.instrumentalPath;
    m.vocalsPath = r.vocalsPath;
    m.timingMode = 'autoStripped';
    writeManifest(m);
    return m;
  });

  ipcMain.handle(IPC.runAlign, async (_e, projectId: string) => {
    const m = readManifest(projectId);
    // Prefer the vocals-only stem when available: aeneas's head detection
    // sees real silence during instrumental intros and places word
    // boundaries correctly. Falls back to the original mp3 for projects
    // without a vocals stem (e.g., userKaraoke flow or older projects).
    const audioPath =
      m.vocalsPath && fs.existsSync(m.vocalsPath) ? m.vocalsPath : m.originalMp3Path;
    const result = await runAlign({
      audioPath,
      lyricsText: m.lyricsText,
      onProgress: (percent, message) => {
        getWin()?.webContents.send(IPC.sidecarProgress, {
          job: 'align',
          projectId,
          percent,
          message
        });
      }
    });
    m.alignment = result;
    writeManifest(m);
    return m;
  });

  ipcMain.handle(IPC.runOffset, async (_e, projectId: string) => {
    const m = readManifest(projectId);
    if (!m.instrumentalPath) throw new Error('project has no instrumental track');
    const r = await runOffset({
      originalPath: m.originalMp3Path,
      karaokePath: m.instrumentalPath,
      onProgress: (percent, message) => {
        getWin()?.webContents.send(IPC.sidecarProgress, {
          job: 'offset',
          projectId,
          percent,
          message
        });
      }
    });
    m.globalOffsetMs = r.offsetMs;
    writeManifest(m);
    return m;
  });

  ipcMain.handle(IPC.saveSession, async (_e, songId: string, session: SessionRecord) => {
    const dir = path.join(projectDir(songId), 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${session.id}.json`), JSON.stringify(session, null, 2), 'utf8');
    return session;
  });

  ipcMain.handle(IPC.exportSessionReport, async (_e, songId: string, session: SessionRecord) => {
    const dir = path.join(projectDir(songId), 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    const txtPath = path.join(dir, `${session.id}.txt`);
    fs.writeFileSync(txtPath, renderReport(session), 'utf8');
    return txtPath;
  });

  ipcMain.handle(
    IPC.saveRecording,
    async (_e, songId: string, sessionId: string, wavBytes: Uint8Array) => {
      const repoRoot = app.getAppPath() || process.cwd();
      const dir = path.join(repoRoot, 'recordings');
      fs.mkdirSync(dir, { recursive: true });
      let slug = 'untitled';
      try {
        const m = readManifest(songId);
        slug = slugifyTitle(m.title);
      } catch {
        // Project may have been deleted; fall back to songId.
        slug = songId;
      }
      const filePath = path.join(dir, `${slug}-${sessionId}.wav`);
      fs.writeFileSync(filePath, Buffer.from(wavBytes));
      return filePath;
    }
  );

  ipcMain.handle(IPC.preflight, async () => {
    const s = readSettings();
    return runPreflight({ voskModelUrl: s.voskModelUrl });
  });

  ipcMain.handle(IPC.listSessions, async (_e, songId: string) => {
    const dir = path.join(projectDir(songId), 'sessions');
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as SessionRecord;
          return {
            id: raw.id,
            startedAt: raw.startedAt,
            endedAt: raw.endedAt,
            accuracy: raw.accuracy,
            missCount: raw.misses.length,
            totalWords: raw.totalWords
          };
        } catch {
          return null;
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  });

  ipcMain.handle(IPC.readSession, async (_e, songId: string, sessionId: string) => {
    const file = path.join(projectDir(songId), 'sessions', `${sessionId}.json`);
    return JSON.parse(fs.readFileSync(file, 'utf8')) as SessionRecord;
  });

  ipcMain.handle(IPC.getSettings, async () => readSettings());
  ipcMain.handle(IPC.setSettings, async (_e, s: AppSettings) => {
    const prev = readSettings();
    writeSettings(s);
    syncWhisperToSettings(prev, s);
    return s;
  });

  ipcMain.handle(IPC.downloadVoskModel, async () => {
    return ensureVoskModel((percent, msg) => {
      const win = getWin();
      if (!win) return;
      win.webContents.send(IPC.sidecarProgress, {
        job: 'demucs', // reuse existing channel for progress UI
        projectId: '__vosk__',
        percent,
        message: msg
      });
    });
  });

  ipcMain.handle(IPC.readVoskModelBytes, async (_e, fileUrl: string) => {
    let p = fileUrl;
    if (p.startsWith('file:///')) p = decodeURIComponent(p.slice('file:///'.length));
    else if (p.startsWith('file://')) p = decodeURIComponent(p.slice('file://'.length));
    p = p.replace(/\//g, path.sep);
    const buf = fs.readFileSync(p);
    // Return a copy of the underlying ArrayBuffer slice for transferring.
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  });

  // Whisper sidecar lifecycle. App-lifetime singleton (kept warm
  // across practice sessions so the model stays resident).
  const whisper = new WhisperSidecar(getWin);
  ipcMain.handle(
    IPC.whisperStart,
    async (
      _e,
      opts: { model: WhisperModelSize; compute: WhisperCompute; initialPrompt?: string }
    ) => {
      const status = whisper.start({ model: opts.model, compute: opts.compute });
      return { ok: true, ...status };
    }
  );
  ipcMain.handle(IPC.whisperStop, async () => {
    // Hard-stop on explicit request (used on app teardown). Renderers
    // should prefer whisperRelease so the sidecar stays warm.
    whisper.stop();
    return { ok: true };
  });
  ipcMain.handle(IPC.whisperReset, async (_e, opts?: { initialPrompt?: string }) => {
    whisper.markPlaybackStart(opts?.initialPrompt);
    return { ok: true };
  });
  ipcMain.handle(IPC.whisperIsReady, async () => whisper.status());
  ipcMain.handle(IPC.whisperUse, async () => whisper.use());
  ipcMain.handle(IPC.whisperRelease, async () => {
    whisper.release();
    return { ok: true };
  });
  // PCM is fire-and-forget on a one-way channel to avoid round-trip latency.
  ipcMain.on(IPC.whisperPushPcm, (_e, pcm: ArrayBuffer) => {
    if (!pcm || pcm.byteLength === 0) return;
    whisper.pushPcm(Buffer.from(pcm));
  });
  app.on('before-quit', () => whisper.stop());

  // Keep settings changes coordinated with the live sidecar. Disabling
  // whisper while a session is live defers the shutdown; toggling
  // model/compute mid-session defers the respawn until release.
  function syncWhisperToSettings(prev: AppSettings, next: AppSettings): void {
    const wasWhisper = prev.asrEngine === 'whisper';
    const isWhisper = next.asrEngine === 'whisper';
    if (wasWhisper && !isWhisper) {
      whisper.applyEngineDisable();
      return;
    }
    if (isWhisper) {
      whisper.start({ model: next.whisperModel, compute: next.whisperCompute });
    }
  }

  // Prewarm at app start when the user is on Whisper, so the model is
  // already resident by the time they hit "Practice".
  try {
    const settings = readSettings();
    if (settings.asrEngine === 'whisper') {
      whisper.start({ model: settings.whisperModel, compute: settings.whisperCompute });
    }
  } catch {
    /* settings unreadable — skip prewarm */
  }
}

const VOSK_MODEL_URL =
  'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.tar.gz';

async function ensureVoskModel(
  onProgress: (percent: number, msg: string) => void
): Promise<string> {
  const dir = path.join(app.getPath('userData'), 'vosk-models');
  fs.mkdirSync(dir, { recursive: true });
  // vosk-browser requires .tar.gz (not .zip). Clean up any old .zip from
  // earlier versions of this app.
  const stalePath = path.join(dir, 'vosk-model-small-en-us-0.15.zip');
  if (fs.existsSync(stalePath)) {
    try {
      fs.unlinkSync(stalePath);
    } catch {
      /* ignore */
    }
  }
  const archivePath = path.join(dir, 'vosk-model-small-en-us-0.15.tar.gz');
  // Serve via custom protocol so the vosk-browser worker can fetch it
  // (blob:/file:// inside spawned Workers is unreliable in Electron).
  const protocolUrl = 'vosk-model://model/vosk-model-small-en-us-0.15.tar.gz';
  if (fs.existsSync(archivePath) && fs.statSync(archivePath).size > 1_000_000) {
    onProgress(100, 'Model already downloaded');
    return protocolUrl;
  }
  onProgress(0, 'Downloading Vosk small English model (~40 MB)…');
  await downloadFile(VOSK_MODEL_URL, archivePath, onProgress);
  onProgress(100, 'Done');
  return protocolUrl;
}

function downloadFile(
  url: string,
  destPath: string,
  onProgress: (percent: number, msg: string) => void
): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const https = require('https') as typeof import('https');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const http = require('http') as typeof import('http');
  return new Promise((resolve, reject) => {
    const tmp = `${destPath}.part`;
    const file = fs.createWriteStream(tmp);
    const fetch = (u: string, redirects: number): void => {
      const lib = u.startsWith('https:') ? https : http;
      lib
        .get(u, (res) => {
          if (
            res.statusCode &&
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location
          ) {
            if (redirects > 5) {
              reject(new Error('Too many redirects'));
              return;
            }
            res.resume();
            fetch(new URL(res.headers.location, u).toString(), redirects + 1);
            return;
          }
          if (res.statusCode !== 200) {
            reject(new Error(`Download failed: HTTP ${res.statusCode}`));
            return;
          }
          const total = Number(res.headers['content-length'] || 0);
          let received = 0;
          res.on('data', (chunk: Buffer) => {
            received += chunk.length;
            if (total > 0) {
              const pct = Math.min(99, Math.floor((received / total) * 100));
              onProgress(pct, `Downloading… ${(received / 1e6).toFixed(1)} MB`);
            }
          });
          res.pipe(file);
          file.on('finish', () => {
            file.close((err) => {
              if (err) {
                reject(err);
                return;
              }
              try {
                fs.renameSync(tmp, destPath);
                resolve();
              } catch (e) {
                reject(e);
              }
            });
          });
        })
        .on('error', (err) => {
          file.close();
          try {
            fs.unlinkSync(tmp);
          } catch {
            /* ignore */
          }
          reject(err);
        });
    };
    fetch(url, 0);
  });
}

let mainWin: BrowserWindow | null = null;

// Register before app.whenReady so the renderer can use it as a fetchable
// origin from inside Workers (vosk-browser fetches the model archive from
// inside its Web Worker, where blob: URLs and file:// URLs are unreliable).
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'vosk-model',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
      corsEnabled: true
    }
  }
]);

void app.whenReady().then(() => {
  // Serve model files from <userData>/vosk-models/ via a custom scheme.
  // URLs look like: vosk-model://model/<filename>
  protocol.handle('vosk-model', (req) => {
    try {
      const u = new URL(req.url);
      // host is "model"; pathname is "/<filename>"
      const fname = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
      const filePath = path.join(app.getPath('userData'), 'vosk-models', fname);
      if (!fs.existsSync(filePath)) {
        return new Response(`not found: ${fname}`, { status: 404 });
      }
      const fileUrl = url.pathToFileURL(filePath).toString();
      return net.fetch(fileUrl);
    } catch (e) {
      return new Response(String(e), { status: 500 });
    }
  });

  // Standard application menu so Cmd/Ctrl+C/V/X/A and friends work in inputs.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'pasteAndMatchStyle' },
          { role: 'delete' },
          { role: 'selectAll' }
        ]
      },
      {
        label: 'View',
        submenu: [
          { role: 'reload' },
          { role: 'forceReload' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' }
        ]
      }
    ])
  );
  registerIpc(() => mainWin);

  // Allow getUserMedia (mic) without a permission prompt. Chromium treats
  // file:// as a non-secure origin and aborts media requests by default with
  // "The user aborted a request"; this handler grants media permission so
  // the Record button works in dev and production alike.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === 'media' || permission === 'mediaKeySystem') {
      callback(true);
      return;
    }
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return permission === 'media' || permission === 'mediaKeySystem';
  });

  mainWin = createWindow();
  // Belt-and-suspenders: also wire the same permission handler on the
  // window's session in case it differs from defaultSession.
  if (mainWin) {
    const ws = mainWin.webContents.session;
    ws.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'media' || permission === 'mediaKeySystem');
    });
    ws.setPermissionCheckHandler((_wc, permission) =>
      permission === 'media' || permission === 'mediaKeySystem'
    );
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWin = createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
