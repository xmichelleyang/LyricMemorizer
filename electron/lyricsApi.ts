import * as https from 'https';
import { LrcHit } from '../shared/types';

const UA = 'LyricMemorizer/0.1 (https://github.com/local/lyric-memorizer)';
const HOST = 'lrclib.net';
const TIMEOUT = 15000;

interface LrclibRaw {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  instrumental?: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

function getJson<T>(path: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: HOST,
        path,
        method: 'GET',
        timeout: TIMEOUT,
        headers: { 'User-Agent': UA, Accept: 'application/json' }
      },
      (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (buf += c));
        res.on('end', () => {
          if (!res.statusCode || res.statusCode >= 400) {
            reject(new Error(`LRCLIB ${res.statusCode}: ${buf.slice(0, 200)}`));
            return;
          }
          try {
            resolve(JSON.parse(buf) as T);
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('LRCLIB request timed out'));
    });
    req.end();
  });
}

function toHit(r: LrclibRaw): LrcHit {
  return {
    id: r.id,
    trackName: r.trackName,
    artistName: r.artistName,
    albumName: r.albumName,
    duration: r.duration,
    hasSynced: !!r.syncedLyrics && r.syncedLyrics.trim().length > 0,
    plainLyrics: r.plainLyrics,
    syncedLyrics: r.syncedLyrics
  };
}

export async function searchLrclib(opts: {
  track: string;
  artist?: string;
}): Promise<LrcHit[]> {
  const params = new URLSearchParams();
  params.set('track_name', opts.track);
  if (opts.artist) params.set('artist_name', opts.artist);
  const arr = await getJson<LrclibRaw[]>(`/api/search?${params.toString()}`);
  return Array.isArray(arr) ? arr.map(toHit) : [];
}

export async function getLrclibById(id: number): Promise<LrcHit> {
  const r = await getJson<LrclibRaw>(`/api/get/${id}`);
  return toHit(r);
}
