import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FullscreenButton,
  FullscreenOptions,
  mobilePortrait,
  rememberFullscreenGuide,
  RotateScreen,
  showInitialFullscreenGuide,
} from './DisplayMode';

function browser({
  userAgent = 'iPhone Version/26.0 Mobile Safari/604.1',
  standalone = false,
  displayMode = false,
  native = false,
} = {}) {
  const saved = new Map<string, string>();
  vi.stubGlobal('document', { documentElement: native ? { requestFullscreen: vi.fn() } : {} });
  vi.stubGlobal('navigator', { userAgent, standalone, maxTouchPoints: 5 });
  vi.stubGlobal('location', { protocol: 'https:' });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: displayMode && query.includes('display-mode') }));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('innerHeight', 844);
}

const control = () =>
  renderToStaticMarkup(createElement(FullscreenButton, { onOptions: vi.fn(), notify: vi.fn() }));
const rotate = (queued: boolean, mode?: string) =>
  renderToStaticMarkup(
    createElement(RotateScreen, {
      online: !mode,
      plane: 0,
      mode,
      queued,
      onQueue: vi.fn(),
      onOptions: vi.fn(),
    })
  );

afterEach(() => vi.unstubAllGlobals());

describe('iPhone launch', () => {
  it('shows Safari setup once and keeps instructions accessible after dismissal', () => {
    browser();
    expect(showInitialFullscreenGuide()).toBe(true);
    const panel = renderToStaticMarkup(createElement(FullscreenOptions, { online: false, close: vi.fn() }));
    for (const action of ['Add to Home Screen', 'Open as Web App', 'Hide Toolbar', 'Continue in Safari']) {
      expect(panel).toContain(action);
    }
    rememberFullscreenGuide();
    expect(showInitialFullscreenGuide()).toBe(false);
    expect(control()).toContain('Fullscreen options');
  });

  it.each([{ standalone: true }, { displayMode: true }])('hides setup in a Home Screen app (%o)', (flags) => {
    browser(flags);
    expect(showInitialFullscreenGuide()).toBe(false);
    expect(control()).toBe('');
    expect(rotate(false, 'Survival')).toContain('Play Survival');
  });

  it('keeps portrait input separate from live flights and supports cancelling', () => {
    browser();
    expect(mobilePortrait()).toBe(true);
    expect(rotate(false, 'Free Flight')).toContain('Play Free Flight');
    expect(rotate(true, 'Free Flight')).toContain('Cancel launch');
    expect(rotate(false)).toContain('Your Crew match is still running');
    expect(rotate(false)).not.toContain('portrait-play');
    vi.stubGlobal('innerWidth', 844);
    vi.stubGlobal('innerHeight', 390);
    expect(mobilePortrait()).toBe(false);
  });

  it('does not suggest installing a local file or block players without browser storage', () => {
    browser();
    vi.stubGlobal('location', { protocol: 'file:' });
    expect(showInitialFullscreenGuide()).toBe(false);
    vi.stubGlobal('location', { protocol: 'https:' });
    vi.stubGlobal('localStorage', undefined);
    expect(showInitialFullscreenGuide()).toBe(false);
    expect(rememberFullscreenGuide).not.toThrow();
    expect(control()).toContain('Fullscreen options');
  });

  it.each(['Android', 'iPad', 'iPhone'])('prefers native fullscreen when supported on %s', (userAgent) => {
    browser({ userAgent, native: true });
    expect(showInitialFullscreenGuide()).toBe(false);
    expect(control()).toContain('Enter fullscreen');
    if (userAgent !== 'iPhone') expect(rotate(false, 'Survival')).toContain('Rotate to fly');
  });
});
