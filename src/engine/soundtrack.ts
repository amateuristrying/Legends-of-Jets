import type { GameSettings } from './types';

type MusicSettings = Pick<GameSettings, 'music' | 'musicVolume'>;

// Keep the long recording in the browser's streaming decoder. No AudioBuffer,
// per-frame polling or separate playhead for each game mode.
export class Soundtrack {
  private enabled = false;
  private level = 0;
  private gain?: GainNode;

  constructor(
    private readonly track: HTMLAudioElement,
    private readonly onTapNeeded?: (needed: boolean) => void
  ) {}

  update(settings: MusicSettings, flying: boolean, blocked: boolean) {
    this.level = settings.musicVolume * (flying ? 0.52 : 1);
    this.enabled = settings.music && this.level > 0 && !blocked;
    if (this.gain) {
      if (this.gain.context.state !== 'closed') {
        this.gain.gain.setTargetAtTime(this.level, this.gain.context.currentTime, 0.12);
      }
    } else {
      try {
        this.track.volume = this.level;
      } catch {
        // Some mobile browsers only expose hardware volume. Use Web Audio on unlock.
      }
    }
    this.sync();
  }

  get needsGain() {
    return this.enabled && !this.gain && Math.abs(this.track.volume - this.level) > 0.001;
  }

  connectVolume(context: AudioContext) {
    if (!this.needsGain) return;
    const gain = context.createGain();
    gain.gain.value = this.level;
    context.createMediaElementSource(this.track).connect(gain);
    gain.connect(context.destination);
    this.gain = gain;
  }

  pause = () => {
    this.track.pause();
  };

  sync = () => {
    if (!this.enabled || document.hidden) {
      if (!this.track.paused) this.pause();
      return;
    }
    if (!this.track.paused || this.track.error) return;
    // A rejected autoplay request is retried directly in the next user gesture.
    // Pausing during initial buffering can also reject the pending promise.
    void this.track.play().then(
      () => this.onTapNeeded?.(false),
      (error) => {
        if (error?.name === 'NotAllowedError' && this.enabled && this.track.paused && !document.hidden) {
          this.onTapNeeded?.(true);
        }
      }
    );
  };
}
