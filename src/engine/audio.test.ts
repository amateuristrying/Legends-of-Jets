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
  const sources = vi.fn(() => ({ ...node(), playbackRate: param() }));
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
  const fly = (sound = true) =>
    audio.update(newFlight(0), true, { ...DEFAULT_SETTINGS, sound }, { hasLock: false, agl: 400 });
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
