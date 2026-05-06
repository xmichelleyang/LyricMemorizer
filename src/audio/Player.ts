/**
 * Audio player wrapper using HTMLAudioElement plus an AudioContext clock so
 * we can read playback position with sub-frame precision (much steadier than
 * `audio.currentTime`, which only updates every ~250ms in some browsers).
 */
export class Player {
  private audio: HTMLAudioElement;
  private ctx: AudioContext;
  private node: MediaElementAudioSourceNode | null = null;
  private startCtxTime = 0;
  private startMediaTime = 0;
  private playing = false;

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.ctx = new AudioContext();
  }

  load(src: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.audio.src = src;
      this.audio.onloadedmetadata = () => resolve();
      this.audio.onerror = () => reject(new Error('failed to load audio'));
    });
  }

  async play(): Promise<void> {
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    if (!this.node) {
      this.node = this.ctx.createMediaElementSource(this.audio);
      this.node.connect(this.ctx.destination);
    }
    await this.audio.play();
    this.startCtxTime = this.ctx.currentTime;
    this.startMediaTime = this.audio.currentTime;
    this.playing = true;
  }

  pause(): void {
    this.audio.pause();
    this.playing = false;
  }

  stop(): void {
    this.pause();
    this.audio.currentTime = 0;
  }

  /** Current playback position in milliseconds. */
  getCurrentMs(): number {
    if (!this.playing) return Math.floor(this.audio.currentTime * 1000);
    const elapsed = this.ctx.currentTime - this.startCtxTime;
    return Math.floor((this.startMediaTime + elapsed) * 1000);
  }

  isPlaying(): boolean {
    return this.playing;
  }
}
