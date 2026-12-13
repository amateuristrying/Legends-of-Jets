import { it, expect } from 'vitest';
import { FlightResolution } from './resolution';

it('responds to sustained slow frames and only upscales after stable headroom', () => {
  const scale = new FlightResolution();
  const run = (frames: number, dt: number, width = 1920) => {
    for (let i = 0; i < frames; i++) scale.update(dt, width);
    return scale.width;
  };
  expect(run(40, 1)).toBe(1280);
  expect(run(30, 1 / 28)).toBe(1120);
  expect(run(180, 1 / 60)).toBe(1120);
  expect(run(130, 1 / 60)).toBe(1280);
  expect(run(400, 1 / 60, 1280)).toBe(1280);
  expect(run(450, 1 / 25)).toBe(640);
  expect(run(5000, 1 / 60)).toBe(1920);
  expect(run(8, 1 / 8)).toBe(1600);
});
