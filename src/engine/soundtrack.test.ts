import { afterEach, describe, expect, it, vi } from 'vitest';
import { Soundtrack } from './soundtrack';

const settings = { music: true, musicVolume: 0.35 };

function player() {
  const page = { hidden: false };
  vi.stubGlobal('document', page);
  const media = {
    volume: 1,
    paused: true,
    currentTime: 0,
    error: null,
    play: vi.fn(async () => {
      media.paused = false;
    }),
    pause: vi.fn(() => {
      media.paused = true;
    }),
  };
  const onTapNeeded = vi.fn();
  return { page, media, onTapNeeded, music: new Soundtrack(media as unknown as HTMLAudioElement, onTapNeeded) };
}

afterEach(() => vi.unstubAllGlobals());

describe('Streaming music', () => {
  it('starts in the hangar and lowers the same stream during flight', () => {
    const { media, music } = player();
    music.update(settings, false, false);
    expect(media.paused).toBe(false);
    expect(media.volume).toBeCloseTo(settings.musicVolume);
    media.currentTime = 123.4;
    music.update(settings, true, false);
    expect(media.volume).toBeLessThan(settings.musicVolume);
    music.update(settings, false, false);
    expect(media.volume).toBeCloseTo(settings.musicVolume);
    expect(media.play).toHaveBeenCalledTimes(1);
    expect(media.currentTime).toBe(123.4);
  });

  it('waits in portrait, starts on rotation, and resumes at the same point', () => {
    const { media, music } = player();
    music.update(settings, false, true);
    music.sync();
    expect(media.play).not.toHaveBeenCalled();
    music.update(settings, false, false);
    expect(media.paused).toBe(false);
    media.currentTime = 3;
    music.update(settings, true, true);
    expect(media.paused).toBe(true);
    music.update(settings, true, false);
    expect(media.paused).toBe(false);
    expect(media.currentTime).toBe(3);
  });

  it('retries rejected autoplay on input and skips subsequent gestures', async () => {
    const { media, music, onTapNeeded } = player();
    media.play.mockRejectedValueOnce(new DOMException('Gesture required', 'NotAllowedError'));
    music.update(settings, false, false);
    await Promise.resolve();
    expect(onTapNeeded).toHaveBeenLastCalledWith(true);
    expect(media.paused).toBe(true);
    music.sync();
    music.sync();
    await Promise.resolve();
    expect(onTapNeeded).toHaveBeenLastCalledWith(false);
    expect(media.paused).toBe(false);
    expect(media.play).toHaveBeenCalledTimes(2);
  });

  it('honors mute, zero volume and page visibility across user gestures', () => {
    const { page, media, music } = player();
    music.update({ ...settings, music: false }, false, false);
    music.sync();
    music.update({ ...settings, musicVolume: 0 }, false, false);
    music.sync();
    expect(media.play).not.toHaveBeenCalled();
    music.update(settings, false, false);
    page.hidden = true;
    music.sync();
    expect(media.paused).toBe(true);
    page.hidden = false;
    music.sync();
    expect(media.paused).toBe(false);
    music.update({ ...settings, music: false }, false, false);
    music.sync();
    expect(media.paused).toBe(true);
  });

  it('binds one gain node when mobile hardware owns media volume', () => {
    const { media, music } = player();
    Object.defineProperty(media, 'volume', { get: () => 1 });
    const gain = { value: 1, setTargetAtTime: vi.fn() };
    const node = { gain, context: { currentTime: 1 }, connect: vi.fn() };
    const context = {
      createGain: () => node,
      createMediaElementSource: vi.fn(() => ({ connect: () => node })),
    } as unknown as AudioContext;
    music.update(settings, false, false);
    music.connectVolume(context);
    music.connectVolume(context);
    expect(context.createMediaElementSource).toHaveBeenCalledTimes(1);
    expect(gain.value).toBeCloseTo(settings.musicVolume);
    music.update({ ...settings, musicVolume: 0.2 }, false, false);
    expect(gain.setTargetAtTime).toHaveBeenCalledWith(0.2, 1, expect.any(Number));
  });
});
