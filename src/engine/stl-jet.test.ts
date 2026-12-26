import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseStlJet } from './stl-jet';

describe('STL test jet parser', () => {
  it('parses public/file-1692913233732.stl into a finite multi-material WebGL buffer', () => {
    const stlPath = path.resolve(process.cwd(), 'public/file-1692913233732.stl');
    const raw = readFileSync(stlPath);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const built = parseStlJet(ab);

    expect(built.data.length % 21).toBe(0);
    expect(built.plumeStart).toBeGreaterThan(0);
    expect(built.plumeStart).toBeLessThan(built.data.length / 7);
    expect(built.data.every(Number.isFinite)).toBe(true);
    expect(built.info.materials.Glass).toBeGreaterThan(50);
    expect(built.info.materials.Wing).toBeGreaterThan(50);
    expect(built.info.materials.Fin).toBeGreaterThan(50);
    expect(built.info.materials.Intake).toBeGreaterThan(10);
    expect(built.info.materials.Exhaust).toBeGreaterThan(10);
    expect(built.info.boundsMax[2]).toBeGreaterThan(10);
    expect(built.info.boundsMin[2]).toBeLessThan(-10);
  });
});
