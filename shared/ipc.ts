export const IPC = {
  pickMp3: 'project:pickMp3',
  pickKaraoke: 'project:pickKaraoke',
  createProject: 'project:create',
  listProjects: 'project:list',
  loadProject: 'project:load',
  deleteProject: 'project:delete',
  saveAlignment: 'project:saveAlignment',
  searchLyrics: 'lyrics:search',
  fetchLyrics: 'lyrics:fetch',
  runDemucs: 'sidecar:demucs',
  runAlign: 'sidecar:align',
  runOffset: 'sidecar:offset',
  saveSession: 'session:save',
  exportSessionReport: 'session:export',
  saveRecording: 'session:saveRecording',
  listSessions: 'session:list',
  readSession: 'session:read',
  getSettings: 'settings:get',
  setSettings: 'settings:set',
  preflight: 'preflight:check',
  downloadVoskModel: 'vosk:download',
  readVoskModelBytes: 'vosk:readBytes',
  sidecarProgress: 'sidecar:progress',
  whisperStart: 'whisper:start',
  whisperStop: 'whisper:stop',
  whisperPushPcm: 'whisper:pushPcm',
  whisperReset: 'whisper:reset',
  whisperIsReady: 'whisper:isReady',
  whisperUse: 'whisper:use',
  whisperRelease: 'whisper:release',
  whisperApplyEngine: 'whisper:applyEngine'
} as const;

/** Renderer-bound channels (main → renderer events). */
export const IPC_WHISPER = {
  ready: 'whisper:event:ready',
  word: 'whisper:event:word',
  error: 'whisper:event:error',
  overloaded: 'whisper:event:overloaded',
  reset: 'whisper:event:reset'
} as const;

export interface WhisperReadyEvent {
  gen: number;
}

export interface WhisperWordEvent {
  gen: number;
  word: string;
  startMs: number;
  endMs: number;
}

export interface WhisperErrorEvent {
  gen: number;
  message: string;
}

export interface WhisperOverloadedEvent {
  gen: number;
  overloaded: boolean;
}

export interface WhisperResetEvent {
  gen: number;
}

export interface WhisperStatus {
  ready: boolean;
  state: 'idle' | 'loading' | 'ready' | 'failed';
  gen: number;
}

export interface SidecarProgress {
  job: 'demucs' | 'align' | 'offset';
  projectId: string;
  percent: number;
  message?: string;
}
