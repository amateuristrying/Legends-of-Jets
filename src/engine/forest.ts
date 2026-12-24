import { sites, labRoad } from '../../shared/regions.js';
import { TERRAIN_GRID, TERRAIN_HEIGHT } from './world';

// A small two-level pine mesh is shared by the entire valley. Widen and darken
// the lower branches to avoid flat, camera-facing tree cards on steep dives.
export function pineMesh() {
  const vertices: number[] = [],
    indices: number[] = [];
  for (const [y, r, h, n, phase] of [
    [0.04, 0.28, 0.75, 6, 0],
    [0.39, 0.21, 1, 5, 0.5],
  ]) {
    const tip = vertices.length / 3;
    vertices.push(0, h, 0);
    for (let i = 0; i < n; i++) {
      const a = phase + (i * 2 * Math.PI) / n;
      vertices.push(Math.cos(a) * r, y + (i % 2) * 0.08, Math.sin(a) * r);
      indices.push(tip + 1 + i, tip, tip + 1 + ((i + 1) % n));
    }
  }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
}

export interface ElevationView {
  originX: number;
  originZ: number;
  revision: number;
  buffer: Uint8Array;
}

function seed(x: number, z: number) {
  let h = Math.imul(x, 374761393) + Math.imul(z, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

// Reuse the streamed elevation bytes. No extra noise/heightmap generation, no
// per-frame allocation and no per-tree draw calls. Coordinates stay world-locked.
export class PineForest {
  readonly instances = new Float32Array(46000 * 4);
  count = 0;
  private key = '';
  private revision = -1;
  private refreshAfter = 0;
  update(x: number, z: number, low: boolean, elevation: ElevationView) {
    const cx = Math.round(x / 256) * 256,
      cz = Math.round(z / 256) * 256;
    const key = [cx, cz, low].join('/');
    // Coalesce repeated impacts from automatic guns into one replant per half second.
    const now = performance.now();
    if (key === this.key && (this.revision === elevation.revision || now < this.refreshAfter)) return false;
    this.revision = elevation.revision;
    this.refreshAfter = now + 500;
    this.key = key;
    const reach = low ? 1152 : 1728;
    const stride = Math.sqrt(elevation.buffer.length / 2);
    const { originX, originZ, buffer } = elevation;
    const pads = sites[2].filter((s) => s.pad);
    const road = sites[2].find((s) => s.kind === 'bridge')!;
    let n = 0;
    for (let i = cx - reach; i <= cx + reach; i += 16) {
      for (let j = cz - reach; j <= cz + reach; j += 16) {
        if ((i - cx) ** 2 + (j - cz) ** 2 > reach ** 2) continue;
        const h = seed(i, j);
        const wx = i + (h & 15) - 7,
          wz = j + ((h >> 4) & 15) - 7;
        const gx = Math.floor((wx - originX) / TERRAIN_GRID),
          gz = Math.floor((wz - originZ) / TERRAIN_GRID);
        const k = 2 * (gx + gz * stride);
        const y0 = buffer[k],
          y1 = buffer[k + 2],
          y2 = buffer[k + stride * 2],
          y3 = buffer[k + stride * 2 + 2];
        if (y0 < 7 || y0 > 135 || buffer[k + 1] > 30 || Math.max(y0, y1, y2, y3) - Math.min(y0, y1, y2, y3) > 7)
          continue;
        if (labRoad(wx, wz) < 23) continue;
        if (Math.abs(wz - road.z) < 28 && Math.abs(wx - road.x) < road.span / 2 + 25) continue;
        let clear = true;
        for (const s of pads) if ((wx - s.x) ** 2 + (wz - s.z) ** 2 < (s.pad! + 3) ** 2) clear = false;
        if (!clear) continue;
        const u = (wx - originX) / TERRAIN_GRID - gx,
          v = (wz - originZ) / TERRAIN_GRID - gz;
        const ground =
          u + v <= 1 ? y0 * (1 - u - v) + y1 * u + y2 * v : y3 * (u + v - 1) + y1 * (1 - v) + y2 * (1 - u);
        const cluster = seed(i >> 7, j >> 7) / 4294967296;
        if (((h >> 8) & 255) < cluster * cluster * 150) continue;
        this.instances[n++] = wx;
        this.instances[n++] = (ground * TERRAIN_HEIGHT) / 255 - 4;
        this.instances[n++] = wz;
        this.instances[n++] = (21 + ((h >>> 16) & 15)) * (1.11 - cluster * 0.32);
      }
    }
    this.count = n / 4;
    return true;
  }
}
