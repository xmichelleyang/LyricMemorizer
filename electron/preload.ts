import { contextBridge, ipcRenderer } from 'electron';
import {
  IPC,
  IPC_WHISPER,
  SidecarProgress,
  WhisperErrorEvent,
  WhisperOverloadedEvent,
  WhisperReadyEvent,
  WhisperResetEvent,
  WhisperStatus,
  WhisperWordEvent
} from '../shared/ipc';
import {
  AppSettings,
  AlignedWord,
  LrcHit,
  PreflightReport,
  ProjectManifest,
  SessionRecord,
  SessionSummary,
  WhisperCompute,
  WhisperModelSize
} from '../shared/types';

const api = {
  pickMp3: (): Promise<string | null> => ipcRenderer.invoke(IPC.pickMp3),
  pickKaraoke: (): Promise<string | null> => ipcRenderer.invoke(IPC.pickKaraoke),
  createProject: (m: ProjectManifest): Promise<ProjectManifest> =>
    ipcRenderer.invoke(IPC.createProject, m),
  listProjects: (): Promise<ProjectManifest[]> => ipcRenderer.invoke(IPC.listProjects),
  loadProject: (id: string): Promise<ProjectManifest> => ipcRenderer.invoke(IPC.loadProject, id),
  deleteProject: (id: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke(IPC.deleteProject, id),
  saveAlignment: (id: string, alignment: AlignedWord[]): Promise<ProjectManifest> =>
    ipcRenderer.invoke(IPC.saveAlignment, id, alignment),
  searchLyrics: (opts: { track: string; artist?: string }): Promise<LrcHit[]> =>
    ipcRenderer.invoke(IPC.searchLyrics, opts),
  fetchLyrics: (id: number): Promise<LrcHit> => ipcRenderer.invoke(IPC.fetchLyrics, id),
  runDemucs: (id: string): Promise<ProjectManifest> => ipcRenderer.invoke(IPC.runDemucs, id),
  runAlign: (id: string): Promise<ProjectManifest> => ipcRenderer.invoke(IPC.runAlign, id),
  runOffset: (id: string): Promise<ProjectManifest> => ipcRenderer.invoke(IPC.runOffset, id),
  saveSession: (songId: string, s: SessionRecord): Promise<SessionRecord> =>
    ipcRenderer.invoke(IPC.saveSession, songId, s),
  exportSessionReport: (songId: string, s: SessionRecord): Promise<string> =>
    ipcRenderer.invoke(IPC.exportSessionReport, songId, s),
  saveRecording: (
    songId: string,
    sessionId: string,
    wavBytes: Uint8Array
  ): Promise<string> =>
    ipcRenderer.invoke(IPC.saveRecording, songId, sessionId, wavBytes),
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke(IPC.getSettings),
  setSettings: (s: AppSettings): Promise<AppSettings> => ipcRenderer.invoke(IPC.setSettings, s),
  preflight: (): Promise<PreflightReport> => ipcRenderer.invoke(IPC.preflight),
  downloadVoskModel: (): Promise<string> => ipcRenderer.invoke(IPC.downloadVoskModel),
  readVoskModelBytes: (fileUrl: string): Promise<ArrayBuffer> =>
    ipcRenderer.invoke(IPC.readVoskModelBytes, fileUrl),
  listSessions: (songId: string): Promise<SessionSummary[]> =>
    ipcRenderer.invoke(IPC.listSessions, songId),
  readSession: (songId: string, sessionId: string): Promise<SessionRecord> =>
    ipcRenderer.invoke(IPC.readSession, songId, sessionId),
  onSidecarProgress: (cb: (p: SidecarProgress) => void): (() => void) => {
    const listener = (_e: unknown, p: SidecarProgress): void => cb(p);
    ipcRenderer.on(IPC.sidecarProgress, listener);
    return () => ipcRenderer.removeListener(IPC.sidecarProgress, listener);
  },

  whisperStart: (opts: {
    model: WhisperModelSize;
    compute: WhisperCompute;
    initialPrompt?: string;
  }): Promise<{ ok: boolean; ready: boolean; state: string; gen: number }> =>
    ipcRenderer.invoke(IPC.whisperStart, opts),
  whisperStop: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.whisperStop),
  whisperReset: (opts?: { initialPrompt?: string }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke(IPC.whisperReset, opts ?? {}),
  whisperIsReady: (): Promise<WhisperStatus> => ipcRenderer.invoke(IPC.whisperIsReady),
  whisperUse: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.whisperUse),
  whisperRelease: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.whisperRelease),
  whisperPushPcm: (pcm: ArrayBuffer): void => {
    ipcRenderer.send(IPC.whisperPushPcm, pcm);
  },
  onWhisperReady: (cb: (e: WhisperReadyEvent) => void): (() => void) => {
    const listener = (_e: unknown, ev: WhisperReadyEvent): void => cb(ev);
    ipcRenderer.on(IPC_WHISPER.ready, listener);
    return () => ipcRenderer.removeListener(IPC_WHISPER.ready, listener);
  },
  onWhisperReset: (cb: (e: WhisperResetEvent) => void): (() => void) => {
    const listener = (_e: unknown, ev: WhisperResetEvent): void => cb(ev);
    ipcRenderer.on(IPC_WHISPER.reset, listener);
    return () => ipcRenderer.removeListener(IPC_WHISPER.reset, listener);
  },
  onWhisperWord: (cb: (w: WhisperWordEvent) => void): (() => void) => {
    const listener = (_e: unknown, w: WhisperWordEvent): void => cb(w);
    ipcRenderer.on(IPC_WHISPER.word, listener);
    return () => ipcRenderer.removeListener(IPC_WHISPER.word, listener);
  },
  onWhisperError: (cb: (e: WhisperErrorEvent) => void): (() => void) => {
    const listener = (_e: unknown, ev: WhisperErrorEvent): void => cb(ev);
    ipcRenderer.on(IPC_WHISPER.error, listener);
    return () => ipcRenderer.removeListener(IPC_WHISPER.error, listener);
  },
  onWhisperOverloaded: (cb: (e: WhisperOverloadedEvent) => void): (() => void) => {
    const listener = (_e: unknown, ev: WhisperOverloadedEvent): void => cb(ev);
    ipcRenderer.on(IPC_WHISPER.overloaded, listener);
    return () => ipcRenderer.removeListener(IPC_WHISPER.overloaded, listener);
  }
};

contextBridge.exposeInMainWorld('lyricApi', api);

export type LyricApi = typeof api;
