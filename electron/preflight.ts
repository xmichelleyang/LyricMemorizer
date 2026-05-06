import { spawn } from 'child_process';
import * as https from 'https';
import * as http from 'http';
import { PreflightItem, PreflightReport } from '../shared/types';
import { pythonExecutable, sidecarEnv } from './sidecar/python';

function runCmd(cmd: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    try {
      const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: sidecarEnv() });
      p.stdout.on('data', (c) => (out += c.toString()));
      p.stderr.on('data', (c) => (err += c.toString()));
      p.on('error', () => resolve({ code: -1, out, err }));
      p.on('close', (code) => resolve({ code: code ?? -1, out, err }));
    } catch {
      resolve({ code: -1, out, err });
    }
  });
}

async function checkBinary(
  name: string,
  cmd: string,
  args: string[],
  fixHint: string
): Promise<PreflightItem> {
  const r = await runCmd(cmd, args);
  if (r.code === 0) {
    const firstLine = (r.out || r.err).split(/\r?\n/)[0]?.trim() ?? '';
    return { name, ok: true, message: firstLine || 'present' };
  }
  return { name, ok: false, message: `not found (\`${cmd}\` failed)`, fixHint };
}

async function checkPythonModule(py: string, mod: string, fixHint: string): Promise<PreflightItem> {
  const r = await runCmd(py, ['-c', `import ${mod}; print(${mod}.__name__)`]);
  if (r.code === 0)
    return { name: `python: ${mod}`, ok: true, message: 'importable' };
  return { name: `python: ${mod}`, ok: false, message: 'import failed', fixHint };
}

function headOk(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      if (url.startsWith('file://')) {
        // We can't HEAD a file URL, but the renderer's vosk-browser can still
        // load it. Treat as ok and let the recognizer surface load errors.
        resolve(true);
        return;
      }
      const lib = url.startsWith('https:') ? https : http;
      const req = lib.request(url, { method: 'HEAD', timeout: 5000 }, (res) => {
        resolve(!!res.statusCode && res.statusCode < 400);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.end();
    } catch {
      resolve(false);
    }
  });
}

export interface PreflightInputs {
  voskModelUrl: string;
}

export async function runPreflight(inputs: PreflightInputs): Promise<PreflightReport> {
  const py = pythonExecutable();
  const items: PreflightItem[] = [];

  const python = await checkBinary(
    'Python',
    py,
    ['--version'],
    'Run scripts/setup-python.ps1 to create the python/.venv used by the sidecars, or set LYRIC_PYTHON.'
  );
  items.push(python);

  if (python.ok) {
    items.push(
      await checkPythonModule(
        py,
        'torch',
        'Install with: pip install torch --index-url https://download.pytorch.org/whl/cpu (CPU-only build; required by demucs).'
      )
    );
    items.push(
      await checkPythonModule(
        py,
        'aeneas',
        'Install with: pip install -r python/requirements.txt'
      )
    );
    items.push(
      await checkPythonModule(
        py,
        'demucs',
        'Install with: pip install -r python/requirements.txt (also requires torch — see above).'
      )
    );
    items.push(
      await checkPythonModule(
        py,
        'librosa',
        'Install with: pip install -r python/requirements.txt'
      )
    );
    items.push(
      await checkPythonModule(
        py,
        'vosk',
        'Required for the CLI practice mode. Install with: pip install vosk (or pip install -r python/requirements.txt).'
      )
    );
    items.push(
      await checkPythonModule(
        py,
        'faster_whisper',
        'Required for the Whisper recognizer (better at sung lyrics than Vosk). Install with: pip install -r python/requirements.txt.'
      )
    );
  }

  items.push(
    await checkBinary(
      'ffmpeg',
      'ffmpeg',
      ['-version'],
      'Windows: `winget install Gyan.FFmpeg`. macOS: `brew install ffmpeg`. Required by aeneas + librosa.'
    )
  );
  // Try espeak-ng first (what aeneas is configured to use); fall back to
  // espeak. Either is fine since align_runner passes tts_path explicitly.
  const espeakNg = await checkBinary(
    'espeak-ng',
    'espeak-ng',
    ['--version'],
    'Required by aeneas. Windows: `winget install eSpeak-NG.eSpeak-NG`. macOS: `brew install espeak-ng`.'
  );
  if (espeakNg.ok) {
    items.push(espeakNg);
  } else {
    const espeak = await checkBinary(
      'espeak',
      'espeak',
      ['--version'],
      'Required by aeneas. Windows: `winget install eSpeak-NG.eSpeak-NG`. macOS: `brew install espeak-ng`.'
    );
    items.push(espeak.ok ? espeak : espeakNg);
  }

  if (inputs.voskModelUrl) {
    const ok = await headOk(inputs.voskModelUrl);
    items.push({
      name: 'Vosk model URL',
      ok,
      message: ok ? 'reachable' : 'unreachable',
      fixHint: ok
        ? undefined
        : 'Check the URL in Settings or download a model from alphacephei.com/vosk/models.'
    });
  } else {
    items.push({
      name: 'Vosk model',
      ok: true,
      message: 'not configured — running in VAD-only mode (timing-only matching)'
    });
  }

  // We don't *require* every item to pass — only the hard blockers.
  const hardBlockers = ['Python', 'ffmpeg', 'espeak-ng', 'espeak'];
  const ok = items
    .filter((i) => hardBlockers.includes(i.name))
    .every((i) => i.ok);
  return { ok, items };
}
