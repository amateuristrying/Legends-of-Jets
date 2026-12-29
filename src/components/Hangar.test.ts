import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Hangar } from './Hangar';
import { planes } from '../engine/world';

vi.mock('./DisplayMode', () => ({ FullscreenButton: () => null }));

function hangar(mode: number, superpowers: boolean) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(Hangar, {
    callsign: 'Tango-123', aircraft: planes[0], map: 'Frostline Reach', atmosphere: 'day', livery: 0,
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
    expect(page).toContain('Tango-123');
    expect(page.match(/class="mode-arrow"/g)).toHaveLength(6);
    const descriptions = [...page.matchAll(/<small id="mode-caption-(\d)">(.*?)<\/small>/g)];
    expect(descriptions).toHaveLength(5);
    for (const [i, [, id, caption]] of descriptions.entries()) {
      expect(labels[i][0]).toContain('aria-describedby="mode-caption-' + id + '"');
      expect(caption).not.toBe('');
    }
  });

  it('places the guide after Team Battle without adding a selectable mode', () => {
    const dock = hangar(4, false).split('class="mode-dock"')[1];
    const buttons = [...dock.matchAll(/<button [^>]*aria-label="([^"]+)"[^>]*>/g)];
    expect(buttons.slice(-3).map(match => match[1])).toEqual(['Team Battle', 'How to Play', 'Play Team Battle']);
    expect(buttons[4][0]).toContain('aria-pressed="true"');
    expect(buttons[5][0]).toContain('aria-haspopup="dialog"');
    expect(buttons[5][0]).not.toContain('aria-pressed');
  });

  it.each([false, true])('keeps superpowers optional for Story when enabled is %s', enabled => {
    const page = hangar(2, enabled);
    expect(page).toContain('aria-label="Play Story"');
    expect(page).toContain('aria-label="Bot difficulty"');
    expect(page).toContain('role="switch" aria-label="Superpowers" aria-checked="' + enabled + '"');
    expect(page).not.toMatch(/<button[^>]*role="switch"[^>]*disabled/);
  });
});
