import { TERRAIN_GRID } from './world';

export const patchSize = 512;

// Reduced detail inside distant tiles. Keep an 8 m edge on every side so that
// neighboring resolutions meet at exactly the same terrain samples.
export function terrainPatch(step: 1 | 2 | 4) {
  const cells = patchSize / TERRAIN_GRID;
  const vertices: number[] = [],
    indices: number[] = [];
  const ids = new Map<number, number>();
  function point(x: number, z: number) {
    const key = z * (cells + 1) + x;
    const id = ids.get(key);
    if (id !== undefined) return id;
    const next = vertices.length / 3;
    ids.set(key, next);
    vertices.push(x * TERRAIN_GRID, 0, z * TERRAIN_GRID);
    return next;
  }
  for (let z = 0; z < cells; z += step)
    for (let x = 0; x < cells; x += step) {
      const right = x + step,
        bottom = z + step;
      if (step === 1 || (x && z && right < cells && bottom < cells)) {
        const a = point(x, z),
          b = point(right, z),
          c = point(x, bottom),
          d = point(right, bottom);
        indices.push(a, b, c, b, d, c);
        continue;
      }
      const center = point(x + step / 2, z + step / 2);
      function edge(ax: number, az: number, bx: number, bz: number, outer: boolean) {
        const n = outer ? step : 1;
        let prev = point(ax, az);
        for (let i = 1; i <= n; i++) {
          const next = point(ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n);
          indices.push(center, prev, next);
          prev = next;
        }
      }
      edge(x, z, right, z, z === 0);
      edge(right, z, right, bottom, right === cells);
      edge(right, bottom, x, bottom, bottom === cells);
      edge(x, bottom, x, z, x === 0);
    }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
}
