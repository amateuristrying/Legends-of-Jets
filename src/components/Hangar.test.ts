import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Hangar } from './Hangar';
import { planes } from '../engine/world';

vi.mock('./DisplayMode', () => ({ FullscreenButton: () => null }));

function hangar(mode: number, superpowers: boolean) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(Hangar, {
    aircraft: planes[0], map: 'Frostline Reach', atmosphere: 'day', livery: 0,
    mode, superpowers, botDifficulty: 'auto', sound: true, inactive: false, unlockMusic: false,
    paint: noop, configure: noop, open: noop, play: noop, cycle: noop, rotate: noop,
    toggleSound: noop, selectMode: noop, notify: noop,
  }));
}

describe('Hangar flight modes', () => {
  it('puts Story third in a matching row of five modes', () => {
    const page = hangar(0, false);
    const labels = [...page.matchAll(/<button class="mode"[^>]*>.*?<strong>(.*?)<\/strong>/g)];
    expect(labels.map(match => match[1])).toEqual(['Survival', 'Free Flight', 'Story', 'Time Trials', 'Team Battle']);
    expect(page).toContain('aria-label="Play Survival"');
  });

  it.each([false, true])('keeps superpowers optional for Story when enabled is %s', enabled => {
    const page = hangar(2, enabled);
    expect(page).toContain('aria-label="Play Story"');
    expect(page).toContain('aria-label="Bot difficulty"');
    expect(page).toContain('role="switch" aria-label="Superpowers" aria-checked="' + enabled + '"');
    expect(page).not.toMatch(/<button[^>]*role="switch"[^>]*disabled/);
  });
});
