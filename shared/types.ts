export interface AlignedWord {
  word: string;
  startMs: number;
  endMs: number;
  lineIdx: number;
}

export type TimingMode = 'autoStripped' | 'userKaraoke';

export interface ProjectManifest {
  id: string;
  title: string;
  createdAt: string;
  originalMp3Path: string;
  instrumentalPath: string | null;
  vocalsPath: string | null;
  timingMode: TimingMode;
  lyricsText: string;
  alignment: AlignedWord[] | null;
  globalOffsetMs: number;
}

export type MissReason = 'missing' | 'wrong' | 'late' | 'early';

export interface MissEvent {
  atMs: number;
  expected: string;
  heard: string | null;
  reason: MissReason;
  lineIdx: number;
}

export interface SessionRecord {
  id: string;
  songId: string;
  startedAt: string;
  endedAt: string;
  misses: MissEvent[];
  totalWords: number;
  accuracy: number;
}

export type AsrEngine = 'vosk' | 'whisper';
export type WhisperModelSize =
  | 'tiny.en'
  | 'base.en'
  | 'small.en'
  | 'medium.en';
export type WhisperCompute =
  | 'int8'
  | 'int8_float16'
  | 'float16'
  | 'float32';

export interface AppSettings {
  toleranceMsAuto: number;
  toleranceMsKaraoke: number;
  fuzzyThreshold: number;
  preferredMicDeviceId: string | null;
  countdownSeconds: number;
  voskModelUrl: string;
  lineMatchThreshold: number;
  /**
   * Speech recognizer engine. `whisper` uses faster-whisper via a Python
   * sidecar — far better at recognizing **sung** words than Vosk, which is
   * trained on conversational speech. Default `whisper`.
   */
  asrEngine: AsrEngine;
  /** faster-whisper model size. Default `base.en` (good accuracy + low CPU latency). */
  whisperModel: WhisperModelSize;
  /** faster-whisper compute precision. Default `int8` (CPU friendly). */
  whisperCompute: WhisperCompute;
  /**
   * When true, the Whisper sidecar receives upcoming lyric lines as an
   * `initial_prompt` to bias recognition toward expected words. Off by
   * default — prompts can amplify hallucinations during instrumental
   * sections.
   */
  whisperLyricPrompt: boolean;
  /**
   * Browser audio constraints for the mic. All default to `false` because
   * they fight singing: AGC drops gain when the song plays, AEC tries to
   * subtract the playback (which the user is also singing), NS gates
   * sustained singing tones as noise.
   */
  micEchoCancellation: boolean;
  micNoiseSuppression: boolean;
  micAutoGainControl: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  toleranceMsAuto: 400,
  toleranceMsKaraoke: 700,
  fuzzyThreshold: 0.8,
  preferredMicDeviceId: null,
  countdownSeconds: 3,
  voskModelUrl: '',
  lineMatchThreshold: 0.8,
  asrEngine: 'whisper',
  whisperModel: 'base.en',
  whisperCompute: 'int8',
  whisperLyricPrompt: false,
  micEchoCancellation: false,
  micNoiseSuppression: false,
  micAutoGainControl: false
};

/**
 * Approximate worst-case ASR emission latency (ms) for each engine. Used by
 * `LineScheduler.asrMaxLatencyMs` to delay line resolution so batched
 * Whisper output isn't dropped before the words arrive.
 */
export const ASR_MAX_LATENCY_MS: Record<AsrEngine, number> = {
  vosk: 0,
  whisper: 8000
};

export interface PreflightItem {
  name: string;
  ok: boolean;
  message: string;
  fixHint?: string;
}

export interface PreflightReport {
  ok: boolean;
  items: PreflightItem[];
}

export interface SessionSummary {
  id: string;
  startedAt: string;
  endedAt: string;
  accuracy: number;
  missCount: number;
  totalWords: number;
}

export interface LrcHit {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  hasSynced: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}
