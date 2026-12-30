import { describe, expect, it } from 'vitest';
import { RELIEF_SIZE, reliefPixels } from './relief';

describe('terrain relief texture', () => {
  it('uses one repeatable RGBA tile within the mobile texture budget', () => {
    const pixels = reliefPixels();
    expect(pixels.byteLength).toBe(4 * RELIEF_SIZE ** 2);
    expect(pixels.byteLength).toBeLessThanOrEqual(256 * 1024);
    const repeat = reliefPixels();
    expect(pixels.every((value, i) => value === repeat[i])).toBe(true);
  });

  it('derives both slopes across the wrap seam, with no flat border', () => {
    const tile = reliefPixels();
    const n = RELIEF_SIZE;
    const height = (x: number, y: number) => tile[((y + n) % n * n + (x + n) % n) * 4 + 2];
    const slope = (difference: number) => Math.min(255, Math.max(0, 127.5 + difference * 3.5));
    for (let i = 0; i < n; i++) {
      // Quantizing the two heights can shift the packed slope by four levels.
      expect(Math.abs(tile[i * n * 4] - slope(height(1, i) - height(-1, i)))).toBeLessThanOrEqual(4);
      expect(Math.abs(tile[i * 4 + 1] - slope(height(i, 1) - height(i, -1)))).toBeLessThanOrEqual(4);
    }
    expect(tile.some((value, i) => i % 4 === 0 && value > 170)).toBe(true);
    expect(tile.some((value, i) => i % 4 === 1 && value < 85)).toBe(true);
  });
});
