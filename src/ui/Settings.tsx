import React, { useEffect, useState } from 'react';
import { AppSettings } from '../../shared/types';
import { useStore } from '../state/store';

interface Props {
  onClose: () => void;
}

export const Settings: React.FC<Props> = ({ onClose }) => {
  const { settings, setSettings } = useStore();
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [micTest, setMicTest] = useState<string | null>(null);
  const [voskDl, setVoskDl] = useState<string | null>(null);

  const downloadModel = async (): Promise<void> => {
    setVoskDl('Downloading… (~40 MB, this may take a minute)');
    try {
      const url = await window.lyricApi.downloadVoskModel();
      const next = { ...draft, voskModelUrl: url };
      setDraft(next);
      // Persist immediately so the user doesn't have to remember to Save —
      // the model only takes effect on the next session start.
      await window.lyricApi.setSettings(next);
      setSettings(next);
      setVoskDl(`✓ Downloaded & saved. Recognizer model is ready.`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setVoskDl(`✗ Download failed: ${msg}`);
    }
  };

  const testRecognizer = async (): Promise<void> => {
    if (!draft.voskModelUrl) {
      setVoskDl('✗ No model URL set. Click "Download" first.');
      return;
    }
    setVoskDl('Testing model load… (may take ~30s)');
    // Lazy-import so failures don't break the Settings dialog mount.
    try {
      const { VoskWordRecognizer } = await import('../audio/VoskWordRecognizer');
      const rec = new VoskWordRecognizer({
        modelUrl: draft.voskModelUrl,
        sampleRate: 16000,
        onWord: () => {
          /* ignore */
        }
      });
      await rec.start();
      rec.stop();
      setVoskDl('✓ Model loaded successfully — Record will use real transcription.');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setVoskDl(`✗ Model failed to load: ${msg}`);
    }
  };

  const testMic = async (): Promise<void> => {
    setMicTest('testing…');
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: draft.preferredMicDeviceId
          ? { deviceId: { exact: draft.preferredMicDeviceId } }
          : true
      });
      const tracks = s.getAudioTracks();
      const label = tracks[0]?.label || '(unlabeled)';
      tracks.forEach((t) => t.stop());
      setMicTest(`✓ OK — captured from "${label}"`);
    } catch (e) {
      const name = e instanceof Error ? e.name : 'Error';
      const msg = e instanceof Error ? e.message : String(e);
      let hint = '';
      if (name === 'NotAllowedError' || /aborted|denied|permission/i.test(msg)) {
        hint =
          ' — On Windows, open Settings → Privacy & security → Microphone and turn ON ' +
          '"Microphone access" and "Let desktop apps access your microphone".';
      } else if (name === 'NotFoundError') {
        hint = ' — No microphone detected on the system.';
      }
      setMicTest(`✗ ${name}: ${msg}${hint}`);
    }
  };

  useEffect(() => {
    void (async () => {
      try {
        // Request permission first so device labels are populated.
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
      } catch {
        /* user may decline - we'll still list devices, just unlabeled */
      }
      const d = await navigator.mediaDevices.enumerateDevices();
      setDevices(d.filter((x) => x.kind === 'audioinput'));
    })();
  }, []);

  const save = async (): Promise<void> => {
    const saved = await window.lyricApi.setSettings(draft);
    setSettings(saved);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Settings</h2>
        <div className="row">
          <label>Recognizer</label>
          <select
            value={draft.asrEngine}
            onChange={(e) =>
              setDraft({ ...draft, asrEngine: e.target.value as AppSettings['asrEngine'] })
            }
          >
            <option value="whisper">Whisper (best for singing)</option>
            <option value="vosk">Vosk (low latency, talking only)</option>
          </select>
          <span className="muted">
            Whisper handles sung lyrics far better than Vosk.
          </span>
        </div>
        {draft.asrEngine === 'whisper' && (
          <>
            <div className="row">
              <label>Whisper model</label>
              <select
                value={draft.whisperModel}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    whisperModel: e.target.value as AppSettings['whisperModel']
                  })
                }
              >
                <option value="tiny.en">tiny.en (~75 MB, fastest)</option>
                <option value="base.en">base.en (~140 MB, default)</option>
                <option value="small.en">small.en (~480 MB, more accurate)</option>
                <option value="medium.en">medium.en (~1.5 GB, slow)</option>
              </select>
            </div>
            <div className="row">
              <label>Compute</label>
              <select
                value={draft.whisperCompute}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    whisperCompute: e.target.value as AppSettings['whisperCompute']
                  })
                }
              >
                <option value="int8">int8 (CPU friendly)</option>
                <option value="int8_float16">int8_float16</option>
                <option value="float16">float16 (GPU)</option>
                <option value="float32">float32 (GPU)</option>
              </select>
            </div>
            <div className="row">
              <label>Lyric prompt</label>
              <input
                type="checkbox"
                checked={draft.whisperLyricPrompt}
                onChange={(e) =>
                  setDraft({ ...draft, whisperLyricPrompt: e.target.checked })
                }
              />
              <span className="muted">
                Bias Whisper toward the song's lyrics. May increase
                hallucinations during instrumental sections — off by default.
              </span>
            </div>
            <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
              The model is downloaded automatically the first time you press
              Record. After that it loads from disk in ~1–2s.
            </p>
          </>
        )}
        <div className="row">
          <label>Mic device</label>
          <select
            value={draft.preferredMicDeviceId ?? ''}
            onChange={(e) =>
              setDraft({ ...draft, preferredMicDeviceId: e.target.value || null })
            }
          >
            <option value="">System default</option>
            {devices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Mic ${d.deviceId.slice(0, 6)}`}
              </option>
            ))}
          </select>
          <button onClick={() => void testMic()}>Test mic</button>
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <label>Mic processing</label>
          <label style={{ width: 'auto', display: 'inline-flex', gap: 4, alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={draft.micEchoCancellation}
              onChange={(e) => setDraft({ ...draft, micEchoCancellation: e.target.checked })}
            />
            Echo cancellation
          </label>
          <label style={{ width: 'auto', display: 'inline-flex', gap: 4, alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={draft.micNoiseSuppression}
              onChange={(e) => setDraft({ ...draft, micNoiseSuppression: e.target.checked })}
            />
            Noise suppression
          </label>
          <label style={{ width: 'auto', display: 'inline-flex', gap: 4, alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={draft.micAutoGainControl}
              onChange={(e) => setDraft({ ...draft, micAutoGainControl: e.target.checked })}
            />
            Auto gain control
          </label>
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
          All three default <strong>off</strong>. Browsers ship them on for
          calls, but they fight singing — AGC drops mic gain when the song
          plays, AEC subtracts the playback (which you're singing along to),
          NS gates sustained tones. Turn them on only if the mic also picks
          up the song from your speakers.
        </p>
        {micTest && (
          <p
            className="muted"
            style={{
              fontSize: 12,
              marginTop: -4,
              color: micTest.startsWith('✓') ? 'var(--good)' : micTest.startsWith('✗') ? 'var(--bad)' : undefined
            }}
          >
            {micTest}
          </p>
        )}
        <div className="row">
          <label>Tolerance (auto)</label>
          <input
            type="number"
            value={draft.toleranceMsAuto}
            onChange={(e) =>
              setDraft({ ...draft, toleranceMsAuto: Number(e.target.value) || 0 })
            }
          />
          <span className="muted">ms</span>
        </div>
        <div className="row">
          <label>Tolerance (karaoke)</label>
          <input
            type="number"
            value={draft.toleranceMsKaraoke}
            onChange={(e) =>
              setDraft({ ...draft, toleranceMsKaraoke: Number(e.target.value) || 0 })
            }
          />
          <span className="muted">ms</span>
        </div>
        <div className="row">
          <label>Countdown</label>
          <input
            type="number"
            min="0"
            max="10"
            value={draft.countdownSeconds}
            onChange={(e) =>
              setDraft({ ...draft, countdownSeconds: Number(e.target.value) || 0 })
            }
          />
          <span className="muted">seconds before recording starts</span>
        </div>
        <div className="row">
          <label>Vosk model URL</label>
          <input
            style={{ flex: 1 }}
            placeholder="https://… or file:///path/to/vosk-model.zip"
            value={draft.voskModelUrl}
            onChange={(e) => setDraft({ ...draft, voskModelUrl: e.target.value })}
          />
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
          Leave empty for VAD-only mode (timing is checked but not the actual words).
          Download a small English Vosk model from alphacephei.com/vosk/models and point
          to its <code>.zip</code> here.
        </p>
        <div className="row">
          <button onClick={() => void downloadModel()}>
            ⬇ Download English model (~40 MB)
          </button>
          <button onClick={() => void testRecognizer()} disabled={!draft.voskModelUrl}>
            🧪 Test recognizer
          </button>
          {voskDl && <span className="muted" style={{ fontSize: 12 }}>{voskDl}</span>}
        </div>
        <div className="row">
          <label>Fuzzy threshold</label>
          <input
            type="number"
            step="0.05"
            min="0"
            max="1"
            value={draft.fuzzyThreshold}
            onChange={(e) =>
              setDraft({ ...draft, fuzzyThreshold: Number(e.target.value) || 0 })
            }
          />
          <span className="muted">per-word similarity 0..1</span>
        </div>
        <div className="row">
          <label>Line pass</label>
          <input
            type="number"
            step="0.05"
            min="0.1"
            max="1"
            value={draft.lineMatchThreshold}
            onChange={(e) =>
              setDraft({ ...draft, lineMatchThreshold: Number(e.target.value) || 0 })
            }
          />
          <span className="muted">
            fraction of words in a line that must match for a green flash (0.1..1)
          </span>
        </div>
        <div className="row">
          <div style={{ flex: 1 }} />
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={save}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
};
