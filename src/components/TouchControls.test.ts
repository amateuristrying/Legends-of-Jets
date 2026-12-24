import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { STARTING_AMMO } from '../../shared/combat-rules.js';
import { TouchControls } from './TouchControls';

function render(options: Partial<ComponentProps<typeof TouchControls>> = {}) {
  return renderToStaticMarkup(
    createElement(TouchControls, {
      ...STARTING_AMMO,
      race: false,
      inactive: false,
      locked: false,
      flareReady: true,
      overheated: false,
      steer: vi.fn(),
      hold: vi.fn(),
      press: vi.fn(),
      ...options,
    })
  );
}

describe('Mobile flight controls', () => {
  it('separates cannon fire, the rocket launcher and the missile switch', () => {
    const controls = render();
    expect(controls).toContain('Fire gun');
    expect(controls).toContain('Launch rocket, 6 remaining');
    expect(controls).toContain('Switch to missiles, 2 remaining');
  });

  it('disables the empty launcher and still offers the other weapon', () => {
    const controls = render({ rockets: 0, missiles: 1 });
    expect(controls).toMatch(/<button[^>]*disabled[^>]*Launch rocket, 0 remaining/);
    expect(controls).toContain('Switch to missiles, 1 remaining');
  });

  it('keeps only the stick, boost, brake and roll in races', () => {
    const controls = render({ race: true });
    for (const name of ['Flight stick', 'Boost', 'Brake', 'Roll']) expect(controls).toContain(name);
    expect(controls.match(/<button/g)).toHaveLength(3);
  });

  it('removes every control while input is blocked', () => {
    expect(render({ inactive: true })).toBe('');
  });
});
