import type { LyricApi } from '../../electron/preload';

declare global {
  interface Window {
    lyricApi: LyricApi;
  }
}
export {};
