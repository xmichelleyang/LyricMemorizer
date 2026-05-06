import { create } from 'zustand';
import {
  AppSettings,
  DEFAULT_SETTINGS,
  MissEvent,
  ProjectManifest
} from '../../shared/types';

export type RecordingState = 'idle' | 'counting-down' | 'recording' | 'paused' | 'stopped';

interface Store {
  projects: ProjectManifest[];
  current: ProjectManifest | null;
  settings: AppSettings;
  recording: RecordingState;
  flash: 'neutral' | 'good' | 'bad';
  currentWordIdx: number;
  heard: string | null;
  misses: MissEvent[];
  totalWords: number;
  setProjects: (p: ProjectManifest[]) => void;
  setCurrent: (p: ProjectManifest | null) => void;
  setSettings: (s: AppSettings) => void;
  setRecording: (r: RecordingState) => void;
  setFlash: (f: 'neutral' | 'good' | 'bad') => void;
  setCurrentWordIdx: (i: number) => void;
  setHeard: (h: string | null) => void;
  pushMiss: (m: MissEvent) => void;
  removeMiss: (lineIdx: number) => void;
  resetSession: (totalWords: number) => void;
}

export const useStore = create<Store>((set) => ({
  projects: [],
  current: null,
  settings: { ...DEFAULT_SETTINGS },
  recording: 'idle',
  flash: 'neutral',
  currentWordIdx: -1,
  heard: null,
  misses: [],
  totalWords: 0,
  setProjects: (projects) => set({ projects }),
  setCurrent: (current) => set({ current }),
  setSettings: (settings) => set({ settings }),
  setRecording: (recording) => set({ recording }),
  setFlash: (flash) => set({ flash }),
  setCurrentWordIdx: (currentWordIdx) => set({ currentWordIdx }),
  setHeard: (heard) => set({ heard }),
  pushMiss: (m) => set((s) => ({ misses: [...s.misses, m] })),
  removeMiss: (lineIdx) =>
    set((s) => ({ misses: s.misses.filter((m) => m.lineIdx !== lineIdx) })),
  resetSession: (totalWords) =>
    set({
      misses: [],
      flash: 'neutral',
      currentWordIdx: -1,
      heard: null,
      totalWords
    })
}));
