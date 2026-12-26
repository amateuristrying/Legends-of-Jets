import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { JET_MODEL_METAS, parseLojModel } from './jet-models';

describe('LOJ1 aircraft models', () => {
  for (const meta of JET_MODEL_METAS) {
    it(`loads jet-${meta.id}.bin cleanly with finite geometry and valid plumeStart`, () => {
      const filePath = path.resolve(process.cwd(), 'public', meta.url.replace(/^\.\//, ''));
      const raw = readFileSync(filePath);
      const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
      const parsed = parseLojModel(ab);

      expect(parsed.data.length % 21).toBe(0);
      expect(parsed.plumeStart).toBeGreaterThan(1000);
      expect(parsed.plumeStart).toBeLessThan(parsed.data.length / 7);
      expect(parsed.doubleSided).toBe(true);
      expect(parsed.data.every(Number.isFinite)).toBe(true);
    });
  }
});
