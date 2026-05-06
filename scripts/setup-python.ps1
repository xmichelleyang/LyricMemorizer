<#
  Sets up a Python venv at python\.venv with all sidecar dependencies for
  Lyric Memorizer (demucs + aeneas). Idempotent: safe to re-run.

  Prereqs:
    * Python 3.12 installed (py launcher with -3.12 works).
    * eSpeak NG installed (winget install eSpeak-NG.eSpeak-NG).
    * ffmpeg on PATH.

  Usage from repo root:
    powershell -ExecutionPolicy Bypass -File scripts\setup-python.ps1
#>
$ErrorActionPreference = 'Stop'

$repo = Resolve-Path "$PSScriptRoot\.."
$venv = Join-Path $repo 'python\.venv'
$py   = Join-Path $venv 'Scripts\python.exe'

if (-not (Test-Path $py)) {
    Write-Host "[setup] Creating venv at $venv"
    py -3.12 -m venv $venv
}

Write-Host "[setup] Upgrading pip + wheel"
& $py -m pip install -U pip wheel | Out-Null

Write-Host "[setup] Installing CPU PyTorch"
& $py -m pip install --index-url https://download.pytorch.org/whl/cpu torch torchaudio

Write-Host "[setup] Installing demucs + numpy<2 + scientific stack"
# numpy<2 is required because aeneas's setup.py imports numpy.distutils,
# which was removed in NumPy 2.0. demucs works fine with numpy 1.26.
& $py -m pip install "numpy<2" scipy librosa demucs

Write-Host "[setup] Installing faster-whisper (sung-lyric ASR)"
& $py -m pip install "faster-whisper>=1.0.0"

Write-Host "[setup] Installing aeneas (patched, CEW disabled)"
$work = Join-Path $env:TEMP "aeneas-setup-$(Get-Random)"
New-Item -ItemType Directory $work | Out-Null
try {
    $url = 'https://files.pythonhosted.org/packages/e5/92/88d421001bb257588df4864ceca24d570e2e822db4f40f48737a78b648b2/aeneas-1.7.3.0.tar.gz'
    Invoke-WebRequest $url -OutFile (Join-Path $work 'aeneas.tar.gz')
    Push-Location $work
    tar xzf aeneas.tar.gz
    $src = Join-Path $work 'aeneas-1.7.3.0'
    # Patch setup.py: numpy.distutils.misc_util.get_numpy_include_dirs() ->
    # numpy.get_include(). The former was removed in NumPy 2.0 / Python 3.12.
    $setup = Join-Path $src 'setup.py'
    $content = Get-Content $setup -Raw
    $content = $content -replace '\s*from numpy\.distutils import misc_util\r?\n', "`r`n"
    $content = $content -replace '\[misc_util\.get_numpy_include_dirs\(\)\]', '[get_include()]'
    Set-Content -Path $setup -Value $content
    $env:AENEAS_WITH_CEW = 'False'
    & $py -m pip install --no-build-isolation $src
    Pop-Location
} finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}

Write-Host "[setup] Verifying imports"
& $py -c "import torch, demucs.pretrained, aeneas.executetask, faster_whisper; print('all sidecar deps OK')"

Write-Host "[setup] Done. The Electron app auto-detects this venv."
