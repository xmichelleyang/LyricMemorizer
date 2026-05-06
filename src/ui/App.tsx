import React, { useEffect, useState } from 'react';
import { useStore } from '../state/store';
import { UploadWizard } from './UploadWizard';
import { PracticeView } from './PracticeView';
import { MissLogPanel } from './MissLogPanel';
import { Settings } from './Settings';
import { PreflightModal } from './PreflightModal';
import { SessionsPanel } from './SessionsPanel';
import { AlignmentEditor } from './AlignmentEditor';
import { PreflightReport, ProjectManifest } from '../../shared/types';

export const App: React.FC = () => {
  const { projects, current, settings, setProjects, setCurrent, setSettings, resetSession } =
    useStore();
  const [showUpload, setShowUpload] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showAlignment, setShowAlignment] = useState(false);
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [preflightDismissed, setPreflightDismissed] = useState(false);

  useEffect(() => {
    void (async () => {
      setSettings(await window.lyricApi.getSettings());
      setProjects(await window.lyricApi.listProjects());
      setPreflight(await window.lyricApi.preflight());
    })();
  }, [setProjects, setSettings]);

  const onProjectCreated = (m: ProjectManifest): void => {
    setProjects([...projects.filter((p) => p.id !== m.id), m]);
    setCurrent(m);
    setShowUpload(false);
  };

  const onDeleteCurrent = async (): Promise<void> => {
    if (!current) return;
    const ok = window.confirm(
      `Delete "${current.title}"?\n\nThis removes the song's audio, alignment, and all practice sessions for it. This can't be undone.`
    );
    if (!ok) return;
    try {
      await window.lyricApi.deleteProject(current.id);
    } catch (err) {
      window.alert(`Failed to delete: ${(err as Error).message ?? err}`);
      return;
    }
    setProjects(projects.filter((p) => p.id !== current.id));
    setCurrent(null);
    resetSession(0);
    setShowHistory(false);
  };

  const showPreflight = preflight && !preflight.ok && !preflightDismissed;

  return (
    <div className="app">
      <div className="topbar">
        <h1>🎤 Lyric Memorizer</h1>
        <div className="spacer" />
        <select
          value={current?.id ?? ''}
          onChange={(e) => {
            const id = e.target.value;
            setCurrent(projects.find((p) => p.id === id) ?? null);
          }}
        >
          <option value="">— pick a song —</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <button onClick={() => setShowUpload(true)}>+ New song</button>
        <button onClick={() => setShowHistory(true)} disabled={!current}>
          History
        </button>
        <button
          onClick={() => setShowAlignment(true)}
          disabled={!current || !current.alignment || current.alignment.length === 0}
          title="Preview & edit lyric timestamps"
        >
          🎯 Alignment
        </button>
        <button onClick={onDeleteCurrent} disabled={!current} title="Delete current song">
          🗑 Delete
        </button>
        <button onClick={() => setShowSettings(true)}>Settings</button>
      </div>
      <div className="content">
        <div className="main">
          {current ? (
            <PracticeView project={current} settings={settings} />
          ) : (
            <div className="empty">
              <div>
                <p>No song loaded.</p>
                <button className="primary" onClick={() => setShowUpload(true)}>
                  Add a song
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="side">
          <MissLogPanel />
        </div>
      </div>
      {showUpload && (
        <UploadWizard onClose={() => setShowUpload(false)} onCreated={onProjectCreated} />
      )}
      {showSettings && <Settings onClose={() => setShowSettings(false)} />}
      {showHistory && current && (
        <SessionsPanel project={current} onClose={() => setShowHistory(false)} />
      )}
      {showAlignment && current && (
        <AlignmentEditor
          project={current}
          onClose={() => setShowAlignment(false)}
          onSaved={(updated) => {
            setProjects(projects.map((p) => (p.id === updated.id ? updated : p)));
            setCurrent(updated);
          }}
        />
      )}
      {showPreflight && (
        <PreflightModal
          report={preflight!}
          onContinue={() => setPreflightDismissed(true)}
          onRecheck={(next) => {
            setPreflight(next);
            if (next.ok) setPreflightDismissed(true);
          }}
        />
      )}
    </div>
  );
};
