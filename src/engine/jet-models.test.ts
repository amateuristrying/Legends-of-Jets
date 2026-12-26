import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { jetVertex } from './airframe';
import { FOREST_SPACING, PineForest, pineMesh } from './forest';
import { JET_MODEL_METAS, parseLojModel } from './jet-models';
import { planes, setModelWingtipOffset, TERRAIN_HEIGHT, WINGTIP_OFFSETS, wingtipPositions } from './world';

describe('LOJ1 aircraft models', () => {
  for (const meta of JET_MODEL_METAS) {
    it(`loads jet-${meta.id}.bin cleanly with finite geometry, accurate bytes, and valid plumeStart`, () => {
      const filePath = path.resolve(process.cwd(), 'public', meta.url.replace(/^\.\//, ''));
      const raw = readFileSync(filePath);
      const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
      const parsed = parseLojModel(ab);

      expect(raw.byteLength).toBe(meta.bytes);
      expect(parsed.data.length % 21).toBe(0);
      expect(parsed.plumeStart).toBeGreaterThan(1000);
      expect(parsed.plumeStart).toBeLessThan(parsed.data.length / 7);
      expect(parsed.doubleSided).toBe(true);
      expect(parsed.data.every(Number.isFinite)).toBe(true);
    });
  }

  it('overrides wingtipPositions() to match loaded LOJ1 model wingtips and resets cleanly', () => {
    const meta = JET_MODEL_METAS[1]; // Mirage III
    const s = planes[1].size;
    setModelWingtipOffset(1, meta.tipOffset);
    try {
      const tips = wingtipPositions([0, 0, 0], 1, 0, 0, 0);
      expect(tips.right[0]).toBeCloseTo(meta.tipOffset.x * s, 5);
      expect(tips.left[0]).toBeCloseTo(-meta.tipOffset.x * s, 5);
      expect(tips.right[1]).toBeCloseTo(meta.tipOffset.y * s, 5);
      expect(tips.right[2]).toBeCloseTo(meta.tipOffset.z * s, 5);
    } finally {
      setModelWingtipOffset(1, null);
    }
    const fallback = wingtipPositions([0, 0, 0], 1, 0, 0, 0);
    expect(fallback.right[0]).toBeCloseTo(WINGTIP_OFFSETS[1].x, 5);
  });

  it('anchors jetVertex afterburner plume stretch using isModel and nozzleZ', () => {
    expect(jetVertex).toMatch(/isModel,\s*nozzleZ/);
    expect(jetVertex).toMatch(/isModel\s*>\s*\.5\s*\?\s*nozzleZ\s*:/);
  });

  it('builds pineMesh with Uint16Array indices and smooth sparse PineForest placement', () => {
    const mesh = pineMesh();
    expect(mesh.indices).toBeInstanceOf(Uint16Array);
    expect(FOREST_SPACING).toBeGreaterThanOrEqual(24);

    const stride = 64;
    const buffer = new Uint8Array(stride * stride * 2);
    for (let i = 0; i < stride * stride; i++) {
      buffer[i * 2] = 35; // Smooth height ~ (35 * TERRAIN_HEIGHT / 255)
      buffer[i * 2 + 1] = 0;
    }
    const forest = new PineForest();
    forest.update(0, 0, true, { originX: -512, originZ: -512, revision: 1, buffer });
    expect(forest.count).toBeGreaterThan(0);
    const expectedY = (35 * TERRAIN_HEIGHT) / 255;
    expect(forest.instances[1]).toBeCloseTo(expectedY, 3);
  });
});
