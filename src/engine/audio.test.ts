import { afterEach, describe, expect, it, vi } from 'vitest';
import { TacticalAudio } from './audio';
import { newFlight } from './flight';
import { DEFAULT_SETTINGS } from './storage';

function effects() {
  const param = () => ({
    value: 0,
    setTargetAtTime: vi.fn(),
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  });
  // Older audio nodes return void from connect().
  const node = () => ({ connect: vi.fn(), start: vi.fn(), stop: vi.fn(), frequency: param(), Q: param() });
  const sources = vi.fn(() => ({ ...node(), buffer: null as AudioBuffer | null, playbackRate: param() }));
  const session = { type: 'auto' };
  class Context {
    state = 'suspended';
    currentTime = 1;
    sampleRate = 44100;
    destination = node();
    resume = vi.fn(async () => {});
    createBuffer = () => ({ getChannelData: () => new Float32Array(10) });
    createBufferSource = sources;
    createGain = () => ({ ...node(), gain: param() });
    createBiquadFilter = node;
    createOscillator = node;
    createDynamicsCompressor = () => ({
      ...node(),
      threshold: param(),
      ratio: param(),
      attack: param(),
      release: param(),
    });
    decodeAudioData = async () => this.createBuffer();
  }
  vi.stubGlobal('navigator', { audioSession: session });
  vi.stubGlobal('window', { webkitAudioContext: Context });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(12) }))
  );
  const audio = new TacticalAudio();
  const context = audio.context as unknown as Context;
  const fly = (sound = true, cockpit = false) =>
    audio.update(newFlight(0), true, { ...DEFAULT_SETTINGS, sound }, { hasLock: false, agl: 400, cockpit });
  return { audio, context, session, sources, fly };
}

afterEach(() => vi.unstubAllGlobals());

describe('Flight audio on mobile', () => {
  it('recovers effects after a suspended start and an independent interruption', async () => {
    const { audio, context, session, sources, fly } = effects();
    expect(session.type).toBe('playback');
    audio.resume(true);
    fly();
    expect(audio.level.gain.setTargetAtTime).not.toHaveBeenCalled();
    expect(context.resume).toHaveBeenCalledTimes(1);
    context.state = 'running';
    fly();
    expect(audio.level.gain.setTargetAtTime).toHaveBeenCalledWith(expect.any(Number), 1, 0.14);
    expect(vi.mocked(audio.level.gain.setTargetAtTime).mock.calls[0][0]).toBeGreaterThan(0);
    const before = sources.mock.calls.length;
    audio.resume(true);
    expect(sources.mock.calls.length).toBe(before);
    context.state = 'interrupted';
    audio.resume();
    expect(context.resume).toHaveBeenCalledTimes(2);
    audio.feedback('gun', DEFAULT_SETTINGS);
    expect(sources.mock.calls.length).toBe(before);
    context.state = 'running';
    audio.resume(true);
    await vi.waitFor(() => expect(audio.playSample('gun', DEFAULT_SETTINGS)).toBe(true));
    const ready = sources.mock.calls.length;
    audio.feedback('gun', DEFAULT_SETTINGS);
    expect(sources.mock.calls.length).toBe(ready + 1);
    expect(sources.mock.results.at(-1)?.value.start).toHaveBeenCalledOnce();
  });

  it('follows the fastest gun cadence and uses a separate buffer for each launcher', async () => {
    const { audio, context, sources, fly } = effects();
    context.state = 'running';
    fly();
    await vi.waitFor(() => expect(audio.playSample('rocket', DEFAULT_SETTINGS)).toBe(true));
    const before = sources.mock.calls.length;
    for (let i = 0; i < 12; i++) {
      context.currentTime += .08;
      audio.feedback('gun', DEFAULT_SETTINGS);
      audio.feedback('gun', DEFAULT_SETTINGS);
    }
    expect(sources.mock.calls.length).toBe(before + 12);
    const gun = sources.mock.results.at(-1)?.value.buffer;
    audio.feedback('rocket', DEFAULT_SETTINGS);
    const rocket = sources.mock.results.at(-1)?.value.buffer;
    audio.feedback('missile', DEFAULT_SETTINGS);
    const missile = sources.mock.results.at(-1)?.value.buffer;
    expect(new Set([gun, rocket, missile, audio.noise]).size).toBe(4);
  });

  it('changes the weapon perspective smoothly and keeps flybys on the main effects path', async () => {
    const { audio, context, sources, fly } = effects();
    context.state = 'running';
    fly();
    await vi.waitFor(() => expect(audio.playSample('gun', DEFAULT_SETTINGS)).toBe(true));
    const trim = sources.mock.results.at(-1)?.value.connect.mock.calls[0][0];
    const filter = trim.connect.mock.calls[0][0];
    const level = filter.connect.mock.calls[0][0];
    const master = level.connect.mock.calls[0][0];
    expect(level.gain.value).toBeLessThan(1);
    fly(true, true);
    fly(true, true);
    expect(level.gain.setTargetAtTime).toHaveBeenCalledOnce();
    expect(level.gain.setTargetAtTime.mock.calls[0][0]).toBeGreaterThan(level.gain.value);
    expect(filter.frequency.setTargetAtTime.mock.calls[0][0]).toBeLessThan(filter.frequency.value);
    fly();
    expect(level.gain.setTargetAtTime.mock.calls[1][0]).toBe(level.gain.value);
    audio.playSample('pass', DEFAULT_SETTINGS);
    expect(sources.mock.results.at(-1)?.value.connect.mock.calls[0][0].connect).toHaveBeenCalledWith(master);
    fly(false);
    expect(master.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, context.currentTime, .017);
  });

  it('uses the synthesized gun while samples are loading and respects the effects switch', () => {
    const { audio, context, sources, fly } = effects();
    context.state = 'running';
    fly();
    audio.feedback('gun', DEFAULT_SETTINGS);
    expect(sources.mock.results.at(-1)?.value.stop).toHaveBeenCalledOnce();
    fly(false);
    expect(audio.turbineGain.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 1, 0.15);
    const before = sources.mock.calls.length;
    context.currentTime++;
    audio.feedback('gun', { ...DEFAULT_SETTINGS, sound: false });
    expect(sources.mock.calls.length).toBe(before);
  });
});
