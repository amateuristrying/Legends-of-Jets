import type { FlightState, GameSettings } from './types';
import { planes } from './world';

export type SoundCue =
  | 'gun'
  | 'missile'
  | 'rocket'
  | 'flare'
  | 'hit'
  | 'kill'
  | 'ring'
  | 'jammed'
  | 'restored'
  | 'incoming'
  | 'boom'
  | 'pullup'
  | 'bingo';

const samples = {
  gun: new URL('../audio/cannon.wav', import.meta.url).href,
  missile: new URL('../audio/launch.wav', import.meta.url).href,
  rocket: new URL('../audio/rocket.wav', import.meta.url).href,
  pass: new URL('../audio/flyby.wav', import.meta.url).href,
};
type Sample = keyof typeof samples;

export class TacticalAudio {
  private clips = new Map<Sample, AudioBuffer>();
  private sampleAbort = new AbortController();
  private effects: GainNode;
  private weaponFilter: BiquadFilterNode;
  private weaponLevel: GainNode;
  private cockpit = false;
  private lastGun = -1;
  private primed = false;
  context: AudioContext;
  noise: AudioBuffer;
  filter: BiquadFilterNode;
  level: GainNode;
  turbineOsc: OscillatorNode;
  turbineGain: GainNode;
  seekerOsc: OscillatorNode;
  seekerGain: GainNode;
  lastBoost = 0;
  lastPullup = 0;
  lastBingo = 0;

  constructor() {
    // Use the same playback category for Web Audio as the streaming player on iOS.
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    try {
      if (session && session.type === 'auto') session.type = 'playback';
    } catch { /* Unsupported session categories must not disable effects. */ }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.context = new AudioCtx();
    const ctx = this.context;

    // Keep transients clear of the continuous engine bed, even during a burst.
    this.effects = ctx.createGain();
    this.effects.gain.value = 0;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.ratio.value = 4;
    compressor.attack.value = .003;
    compressor.release.value = .13;
    this.effects.connect(compressor);
    compressor.connect(ctx.destination);
    // One shared path for weapon fire. Flybys and warnings keep their own tone.
    this.weaponFilter = ctx.createBiquadFilter();
    this.weaponFilter.type = 'lowpass';
    this.weaponFilter.Q.value = -3;
    this.weaponFilter.frequency.value = 3800;
    this.weaponLevel = ctx.createGain();
    this.weaponLevel.gain.value = .6;
    this.weaponFilter.connect(this.weaponLevel);
    this.weaponLevel.connect(this.effects);

    for (const key of Object.keys(samples) as Sample[]) {
      fetch(samples[key], { signal: this.sampleAbort.signal }).then(res => {
        if (!res.ok) throw Error(res.statusText);
        return res.arrayBuffer();
      }).then(data => {
        if (ctx.state === 'closed') throw new Error('AudioContext closed');
        return ctx.decodeAudioData(data);
      }).then(buffer => {
        if (ctx.state !== 'closed') this.clips.set(key, buffer);
      }).catch(() => {}); // The existing cues remain usable while loading or offline.
    }

    // White noise buffer for jet roar & explosions
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buffer;

    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = buffer;
    noiseSrc.loop = true;
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.level = ctx.createGain();
    this.level.gain.value = 0;
    noiseSrc.connect(this.filter);
    this.filter.connect(this.level);
    this.level.connect(ctx.destination);
    noiseSrc.start();

    // Per-jet turbine whine oscillator
    this.turbineOsc = ctx.createOscillator();
    this.turbineOsc.type = 'sawtooth';
    const turbineFilter = ctx.createBiquadFilter();
    turbineFilter.type = 'bandpass';
    turbineFilter.frequency.value = 420;
    turbineFilter.Q.value = 3;
    this.turbineGain = ctx.createGain();
    this.turbineGain.gain.value = 0;
    this.turbineOsc.connect(turbineFilter);
    turbineFilter.connect(this.turbineGain);
    this.turbineGain.connect(ctx.destination);
    this.turbineOsc.start();

    // IR missile seeker growl (classic Sidewinder tone that shifts pitch on lock)
    this.seekerOsc = ctx.createOscillator();
    this.seekerOsc.type = 'triangle';
    this.seekerOsc.frequency.value = 260;
    this.seekerGain = ctx.createGain();
    this.seekerGain.gain.value = 0;
    this.seekerOsc.connect(this.seekerGain);
    this.seekerGain.connect(ctx.destination);
    this.seekerOsc.start();
  }

  // Safari can interrupt the context independently of the music element.
  // Retry directly during a gesture even if a previous resume is still pending.
  resume(fromGesture = false): void {
    const ctx = this.context;
    if (ctx.state === 'closed') return;
    if (ctx.state !== 'running') {
      this.primed = false;
      void ctx.resume().catch(() => {});
    }
    // Start a source in the tap itself. Safari may have created the continuous
    // engine nodes before the touch ended, while playback was still suspended.
    if (fromGesture && !this.primed) {
      const pulse = ctx.createBufferSource();
      pulse.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      pulse.connect(ctx.destination);
      pulse.onended = () => pulse.disconnect();
      pulse.start();
      this.primed = true;
    }
  }

  playSample(key: Sample, settings: GameSettings, rate = 1, gain = 1): boolean {
    const buffer = this.clips.get(key);
    const ctx = this.context;
    if (!buffer || ctx.state !== 'running' || !settings.sound) return false;
    const source = ctx.createBufferSource();
    const trim = ctx.createGain();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    trim.gain.value = gain;
    source.connect(trim);
    trim.connect(key === 'pass' ? this.effects : this.weaponFilter);
    source.onended = () => {
      source.disconnect();
      trim.disconnect();
    };
    source.start();
    return true;
  }

  feedback(kind: SoundCue, settings: GameSettings): void {
    const ctx = this.context;
    const now = ctx.currentTime;
    if (ctx.state !== 'running' || !settings.sound) return;

    const weapon = kind === 'gun' || kind === 'missile' || kind === 'rocket';
    if (kind === 'gun') {
      // Suppress duplicate updates without imposing a fixed burst rate on the jets.
      if (now - this.lastGun < .045) return;
      this.lastGun = now;
      if (this.playSample('gun', settings, .97 + Math.random() * .06, .43)) return;
    }
    if (kind === 'missile' && this.playSample('missile', settings, 1, .62)) return;
    if (kind === 'rocket' && this.playSample('rocket', settings, 1, .54)) return;

    const cues: Record<SoundCue, [number, number, number, 'noise' | OscillatorType]> = {
      gun: [1250, 0.07, 0.14, 'noise'],
      missile: [950, 0.62, 0.32, 'noise'],
      rocket: [1550, 0.34, 0.26, 'noise'],
      flare: [550, 0.19, 0.16, 'noise'],
      hit: [110, 0.22, 0.28, 'noise'],
      kill: [740, 0.28, 0.22, 'sine'],
      ring: [880, 0.22, 0.18, 'triangle'],
      jammed: [880, 0.82, 0.35, 'noise'],
      restored: [660, 0.42, 0.19, 'sine'],
      incoming: [690, 0.35, 0.2, 'triangle'],
      boom: [72, 0.34, 0.34, 'noise'],
      pullup: [980, 0.26, 0.22, 'square'],
      bingo: [540, 0.24, 0.2, 'square'],
    };

    const [frequency, duration, volume, type] = cues[kind];
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    // The weapon path already applies SFX volume, including while samples load.
    const peak = weapon ? volume : settings.volume * volume;
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak), now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    gain.connect(weapon ? this.weaponFilter : ctx.destination);

    if (type === 'noise') {
      const source = ctx.createBufferSource();
      source.buffer = this.noise;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      if (kind === 'missile' || kind === 'rocket') {
        filter.frequency.setValueAtTime(frequency, now);
        filter.frequency.exponentialRampToValueAtTime(350, now + duration);
      } else filter.frequency.value = frequency;
      filter.Q.value = kind === 'boom' ? 0.5 : 0.85;
      source.connect(filter);
      filter.connect(gain);
      source.onended = () => {
        source.disconnect();
        filter.disconnect();
        gain.disconnect();
      };
      source.start(now);
      source.stop(now + duration + 0.01);
    } else {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(frequency, now);
      const targetFreq =
        kind === 'restored' || kind === 'kill' || kind === 'ring'
          ? frequency * 1.45
          : kind === 'pullup'
            ? frequency * 1.18
            : frequency * 0.66;
      osc.frequency.exponentialRampToValueAtTime(targetFreq, now + duration);
      osc.connect(gain);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
      osc.start(now);
      osc.stop(now + duration + 0.01);
    }
  }

  update(
    flight: FlightState | null,
    playing: boolean,
    settings: GameSettings,
    opts: {
      hasLock: boolean;
      agl: number;
      cockpit: boolean;
    }
  ): void {
    // Avoid queuing hundreds of gain ramps against a stopped audio clock.
    if (this.context.state !== 'running') return;
    const now = this.context.currentTime;
    this.effects.gain.setTargetAtTime(playing && settings.sound ? settings.volume : 0, now, .017);

    if (this.cockpit !== opts.cockpit) {
      this.cockpit = opts.cockpit;
      // Quieter at a distance, more low-mid weight through the cockpit canopy.
      this.weaponLevel.gain.setTargetAtTime(this.cockpit ? .85 : .6, now, .08);
      this.weaponFilter.frequency.setTargetAtTime(this.cockpit ? 2400 : 3800, now, .08);
    }

    const spec = flight ? (planes[flight.type] ?? planes[0]) : planes[0];
    const active = playing && Boolean(flight) && settings.sound && (flight?.death ?? 1) <= 0;

    // Afterburner sonic boom thump on boost engage
    if (active && flight && !flight.flameout && flight.boost > 0.55 && this.lastBoost <= 0.55) {
      this.feedback('boom', settings);
    }
    this.lastBoost = flight?.boost ?? 0;

    // GPWS PULL UP warning
    if (active && flight && opts.agl < 26 && flight.pitch < -0.15 && now - this.lastPullup > 1.1) {
      this.lastPullup = now;
      this.feedback('pullup', settings);
    }

    // Bingo / Low-Fuel caution tone (<20% fuel)
    if (active && flight && flight.lowFuel && now - this.lastBingo > 3.2) {
      this.lastBingo = now;
      this.feedback('bingo', settings);
    }

    const engineRunning = active && Boolean(flight) && !flight?.flameout;
    this.level.gain.setTargetAtTime(
      active && flight
        ? settings.volume * (flight.flameout ? 0.08 : 0.21 + flight.boost * 0.20)
        : 0,
      now,
      0.14
    );
    this.filter.frequency.setTargetAtTime(
      flight?.flameout ? 170 : 250 + (flight?.speed || 0) * 5.2,
      now,
      0.18
    );

    this.turbineOsc.frequency.setTargetAtTime(
      (115 + (flight?.speed || 90) * 1.35) * spec.enginePitch,
      now,
      0.12
    );
    this.turbineGain.gain.setTargetAtTime(engineRunning ? settings.volume * 0.06 : 0, now, 0.15);

    // Classic IR seeker growl when target locked
    this.seekerOsc.frequency.setTargetAtTime(opts.hasLock ? 840 : 280, now, 0.05);
    this.seekerGain.gain.setTargetAtTime(
      active && opts.hasLock ? settings.volume * 0.045 : 0,
      now,
      0.06
    );
  }

  dispose(): void {
    this.sampleAbort.abort();
    this.context.close().catch(() => {});
  }
}
