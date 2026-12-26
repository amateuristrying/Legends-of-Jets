import { sites, labRoad } from '../../shared/regions.js';
import { TERRAIN_GRID, TERRAIN_HEIGHT } from './world';

/**
 * Interleaved pine vertex layout:
 * - loc 0: vec3 position (unit tree space, y=0 at ground, ~1.0 at apex)
 * - loc 1: vec2 uv       (0..1 bark wrap or serrated bough card mask)
 * - loc 2: float kind    (0 = bark/trunk/branch, 1 = lower shadow foliage, 2 = mid foliage, 3 = sunlit crown foliage)
 */
export const PINE_STRIDE_FLOATS = 6;

const GOLDEN_ANGLE = 2.399963229728653;

function norm3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

function cross3(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number
): [number, number, number] {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

/**
 * Procedural fractal alpine pine mesh (~139 triangles, shared across all instanced trees).
 * Combines a curved 5-sided tapered trunk, angled forked primary wooden branches,
 * layered V-cambered drooping serrated pine-bough foliage cards, and crossed crown spire cards.
 */
export function pineMesh(): { vertices: Float32Array; indices: Uint16Array } {
  const vertices: number[] = [];
  const indices: number[] = [];

  const pushVert = (x: number, y: number, z: number, u: number, v: number, kind: number) => {
    const idx = vertices.length / PINE_STRIDE_FLOATS;
    vertices.push(x, y, z, u, v, kind);
    return idx;
  };

  const pushTri = (a: number, b: number, c: number) => {
    indices.push(a, b, c);
  };

  // --- 1. Curved 5-sided tapered trunk (3 segments + apex tip = 35 tris) ---
  const trunkRings: Array<[number, number, number, number, number]> = [
    [0.0, -0.04, 0.0, 0.026, 0.0],
    [0.006, 0.28, 0.004, 0.017, 0.34],
    [-0.004, 0.62, 0.006, 0.010, 0.72],
    [0.002, 0.90, -0.002, 0.004, 1.0],
  ];
  const sides = 5;
  const ringStart: number[] = [];
  for (const [cx, cy, cz, r, v] of trunkRings) {
    ringStart.push(vertices.length / PINE_STRIDE_FLOATS);
    for (let i = 0; i <= sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      pushVert(cx + Math.cos(a) * r, cy, cz + Math.sin(a) * r, i / sides, v, 0);
    }
  }
  const stride = sides + 1;
  for (let r = 0; r < trunkRings.length - 1; r++) {
    const r0 = ringStart[r];
    const r1 = ringStart[r + 1];
    for (let i = 0; i < sides; i++) {
      const a = r0 + i;
      const b = r0 + i + 1;
      const c = r1 + i + 1;
      const d = r1 + i;
      pushTri(a, d, c);
      pushTri(a, c, b);
    }
  }
  const apexIdx = pushVert(0.0, 1.01, 0.0, 0.5, 1.0, 0);
  const topRing = ringStart[trunkRings.length - 1];
  for (let i = 0; i < sides; i++) {
    pushTri(topRing + i, apexIdx, topRing + i + 1);
  }

  // Sample the curved trunk centerline so branches attach tightly with zero gaps.
  const trunkCenter = (y: number): [number, number, number] => {
    const t = Math.max(0, Math.min(1, (y + 0.04) / 0.94));
    const idx = Math.min(trunkRings.length - 2, Math.floor(t * (trunkRings.length - 1)));
    const a = trunkRings[idx];
    const b = trunkRings[idx + 1];
    const f = Math.max(0, Math.min(1, (y - a[1]) / (b[1] - a[1] || 1)));
    return [a[0] + (b[0] - a[0]) * f, y, a[2] + (b[2] - a[2]) * f];
  };

  // Add a V-cambered drooping foliage bough card (6 verts, 4 tris) so the pine
  // stays volumetric from both low flybys and steep top-down dive angles.
  const addBoughCard = (
    ox: number,
    oy: number,
    oz: number,
    yaw: number,
    length: number,
    halfWidth: number,
    pitch: number,
    droop: number,
    camber: number,
    kind: number
  ) => {
    const dx = Math.cos(yaw);
    const dz = Math.sin(yaw);
    const dir = norm3(dx * Math.cos(pitch), Math.sin(pitch), dz * Math.cos(pitch));
    const side = norm3(...cross3(dir[0], dir[1], dir[2], 0, 1, 0));
    const up = norm3(...cross3(side[0], side[1], side[2], dir[0], dir[1], dir[2]));

    // Spine base, mid bend, and drooping tip give an organic spruce silhouette.
    const bx = ox + dir[0] * 0.01;
    const by = oy + dir[1] * 0.01;
    const bz = oz + dir[2] * 0.01;

    const tx = ox + dir[0] * length;
    const ty = oy + dir[1] * length - droop;
    const tz = oz + dir[2] * length;

    const baseHalf = halfWidth * 0.86;
    const tipHalf = halfWidth * 0.56;
    const baseDrop = camber;
    const tipDrop = camber * 0.65;

    const bMid = pushVert(bx, by + up[1] * 0.008, bz, 0.5, 0.0, kind);
    const bL = pushVert(
      bx - side[0] * baseHalf - up[0] * baseDrop,
      by - side[1] * baseHalf - up[1] * baseDrop,
      bz - side[2] * baseHalf - up[2] * baseDrop,
      0.0,
      0.08,
      kind
    );
    const bR = pushVert(
      bx + side[0] * baseHalf - up[0] * baseDrop,
      by + side[1] * baseHalf - up[1] * baseDrop,
      bz + side[2] * baseHalf - up[2] * baseDrop,
      1.0,
      0.08,
      kind
    );

    const tMid = pushVert(tx, ty + up[1] * 0.004, tz, 0.5, 1.0, kind);
    const tL = pushVert(
      tx - side[0] * tipHalf - up[0] * tipDrop,
      ty - side[1] * tipHalf - up[1] * tipDrop,
      tz - side[2] * tipHalf - up[2] * tipDrop,
      0.04,
      0.96,
      kind
    );
    const tR = pushVert(
      tx + side[0] * tipHalf - up[0] * tipDrop,
      ty + side[1] * tipHalf - up[1] * tipDrop,
      tz + side[2] * tipHalf - up[2] * tipDrop,
      0.96,
      0.96,
      kind
    );

    // Outward (upward-facing) winding on both camber wings.
    pushTri(bL, bMid, tMid);
    pushTri(bL, tMid, tL);
    pushTri(bMid, bR, tR);
    pushTri(bMid, tR, tMid);
  };

  // Add a tapered wooden branch rib underneath lower primary boughs (4 verts, 2 tris).
  const addBranchRib = (
    ox: number,
    oy: number,
    oz: number,
    yaw: number,
    length: number,
    pitch: number,
    droop: number
  ) => {
    const dx = Math.cos(yaw);
    const dz = Math.sin(yaw);
    const dir = norm3(dx * Math.cos(pitch), Math.sin(pitch), dz * Math.cos(pitch));
    const side = norm3(...cross3(dir[0], dir[1], dir[2], 0, 1, 0));
    const w0 = 0.014;
    const w1 = 0.004;
    const len = length * 0.78;
    const tx = ox + dir[0] * len;
    const ty = oy + dir[1] * len - droop * 0.65 - 0.012;
    const tz = oz + dir[2] * len;
    const a = pushVert(ox - side[0] * w0, oy - 0.008, oz - side[2] * w0, 0.2, 0.0, 0);
    const b = pushVert(ox + side[0] * w0, oy - 0.008, oz + side[2] * w0, 0.8, 0.0, 0);
    const c = pushVert(tx + side[0] * w1, ty, tz + side[2] * w1, 0.6, 1.0, 0);
    const d = pushVert(tx - side[0] * w1, ty, tz - side[2] * w1, 0.4, 1.0, 0);
    pushTri(a, d, c);
    pushTri(a, c, b);
  };

  // Add a flat/angled single quad card (4 verts, 2 tris) for forked secondary twigs & crown star.
  const addFlatCard = (
    ox: number,
    oy: number,
    oz: number,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    halfWidth: number,
    kind: number,
    v0 = 0.0,
    v1 = 1.0
  ) => {
    const dir = norm3(bx - ox, by - oy, bz - oz);
    const upRef = Math.abs(dir[1]) > 0.92 ? [1, 0, 0] : [0, 1, 0];
    const side = norm3(...cross3(dir[0], dir[1], dir[2], upRef[0], upRef[1], upRef[2]));
    const sw = halfWidth;
    const i0 = pushVert(ox - side[0] * sw, oy - side[1] * sw, oz - side[2] * sw, 0.0, v0, kind);
    const i1 = pushVert(ox + side[0] * sw, oy + side[1] * sw, oz + side[2] * sw, 1.0, v0, kind);
    const i2 = pushVert(ax + side[0] * sw * 0.72, ay + side[1] * sw * 0.72, az + side[2] * sw * 0.72, 0.94, v1, kind);
    const i3 = pushVert(ax - side[0] * sw * 0.72, ay - side[1] * sw * 0.72, az - side[2] * sw * 0.72, 0.06, v1, kind);
    pushTri(i0, i3, i2);
    pushTri(i0, i2, i1);
  };

  // --- 2. Four golden-angle asymmetric drooping spruce branch tiers ---
  const tiers: Array<{
    y: number;
    count: number;
    length: number;
    halfWidth: number;
    pitch: number;
    droop: number;
    camber: number;
    kind: number;
    ribs: boolean;
  }> = [
    { y: 0.24, count: 5, length: 0.39, halfWidth: 0.23, pitch: -0.44, droop: 0.145, camber: 0.105, kind: 1, ribs: true },
    { y: 0.44, count: 5, length: 0.33, halfWidth: 0.20, pitch: -0.34, droop: 0.115, camber: 0.088, kind: 1, ribs: true },
    { y: 0.64, count: 4, length: 0.255, halfWidth: 0.165, pitch: -0.22, droop: 0.075, camber: 0.068, kind: 2, ribs: false },
    { y: 0.82, count: 3, length: 0.175, halfWidth: 0.12, pitch: -0.06, droop: 0.036, camber: 0.046, kind: 3, ribs: false },
  ];

  // Add crossed full-height conical spruce silhouette cards so horizontal flybys look lush and full.
  for (let c = 0; c < 3; c++) {
    const a = (c / 3) * Math.PI + 0.35;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const halfW = 0.29;
    const y0 = 0.16;
    const yMid = 0.56;
    const yTop = 1.02;
    const k = c === 0 ? 1 : c === 1 ? 2 : 2;
    const i0 = pushVert(-dx * halfW, y0, -dz * halfW, 0.02, 0.10, k);
    const i1 = pushVert(dx * halfW, y0, dz * halfW, 0.98, 0.10, k);
    const i2 = pushVert(dx * halfW * 0.52, yMid, dz * halfW * 0.52, 0.92, 0.56, Math.min(3, k + 1));
    const i3 = pushVert(-dx * halfW * 0.52, yMid, -dz * halfW * 0.52, 0.08, 0.56, Math.min(3, k + 1));
    const tip = pushVert(0, yTop, 0, 0.5, 0.98, 3);
    pushTri(i0, i3, i2);
    pushTri(i0, i2, i1);
    pushTri(i3, tip, i2);
  }

  let branchIdx = 0;
  for (let t = 0; t < tiers.length; t++) {
    const tier = tiers[t];
    const phase = t * GOLDEN_ANGLE * 1.13;
    for (let i = 0; i < tier.count; i++) {
      // Slightly uneven golden-angle azimuth and vertical stagger for natural conifer silhouette.
      const jitter = Math.sin(branchIdx * 12.9898 + t * 4.14) * 0.19;
      const yaw = phase + (i / tier.count) * Math.PI * 2 + jitter;
      const y = tier.y + Math.sin(branchIdx * 7.23) * 0.024;
      const len = tier.length * (0.88 + 0.22 * (0.5 + 0.5 * Math.cos(branchIdx * 3.71)));
      const [ox, oy, oz] = trunkCenter(y);

      const kind = t === 1 && i % 2 === 0 ? 2 : tier.kind;
      addBoughCard(ox, oy, oz, yaw, len, tier.halfWidth, tier.pitch, tier.droop, tier.camber, kind);

      if (tier.ribs) {
        addBranchRib(ox, oy, oz, yaw, len, tier.pitch, tier.droop);
      }

      // Forked secondary side shoots on the widest lower tier (5 cards = 10 tris).
      if (t === 0) {
        const sideSign = i % 2 === 0 ? 1 : -1;
        const forkYaw = yaw + sideSign * 0.52;
        const mx = ox + Math.cos(yaw) * len * 0.44;
        const my = oy + Math.sin(tier.pitch) * len * 0.44 - tier.droop * 0.35;
        const mz = oz + Math.sin(yaw) * len * 0.44;
        const fl = len * 0.48;
        const fx = mx + Math.cos(forkYaw) * fl;
        const fy = my - 0.032;
        const fz = mz + Math.sin(forkYaw) * fl;
        addFlatCard(mx, my, mz, fx, fy, fz, fx, fy, fz, 0.072, 1, 0.08, 0.96);
      }
      branchIdx++;
    }
  }

  // --- 3. Upper crown crossed alpine leader cards (3 intersecting quads = 6 tris) ---
  for (let i = 0; i < 3; i++) {
    const a = i * (Math.PI / 3) + 0.35;
    const dx = Math.cos(a) * 0.095;
    const dz = Math.sin(a) * 0.095;
    const i0 = pushVert(-dx, 0.78, -dz, 0.0, 0.0, 3);
    const i1 = pushVert(dx, 0.78, dz, 1.0, 0.0, 3);
    const i2 = pushVert(dx * 0.62, 1.07, dz * 0.62, 0.92, 1.0, 3);
    const i3 = pushVert(-dx * 0.62, 1.07, -dz * 0.62, 0.08, 1.0, 3);
    pushTri(i0, i3, i2);
    pushTri(i0, i2, i1);
  }

  // Total: 35 (trunk) + 68 (17 V-boughs) + 20 (10 wood ribs) + 10 (5 lower forks) + 6 (crown star) = 139 tris.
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

export const FOREST_REACH_LOW = 960;
export const FOREST_REACH_HIGH = 1440;
export const FOREST_SPACING = 28;

// Reuse the streamed elevation bytes. No extra noise/heightmap generation, no
// per-frame allocation and no per-tree draw calls. Coordinates stay world-locked.
export class PineForest {
  readonly instances = new Float32Array(12000 * 4);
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
    const reach = low ? FOREST_REACH_LOW : FOREST_REACH_HIGH;
    const stride = Math.round(Math.sqrt(elevation.buffer.length / 2));
    if (stride < 2 || stride * stride * 2 !== elevation.buffer.length) {
      this.count = 0;
      return true;
    }
    const { originX, originZ, buffer } = elevation;
    const pads = sites[2].filter((s) => s.pad);
    const road = sites[2].find((s) => s.kind === 'bridge')!;
    const maxFloats = this.instances.length;
    let n = 0;
    for (let i = cx - reach; i <= cx + reach; i += FOREST_SPACING) {
      for (let j = cz - reach; j <= cz + reach; j += FOREST_SPACING) {
        if (n + 4 > maxFloats) break;
        if ((i - cx) ** 2 + (j - cz) ** 2 > reach ** 2) continue;
        const h = seed(i, j);
        const wx = i + (h & 15) - 7,
          wz = j + ((h >> 4) & 15) - 7;
        const gx = Math.floor((wx - originX) / TERRAIN_GRID),
          gz = Math.floor((wz - originZ) / TERRAIN_GRID);
        // Clamp / skip strictly before indexing the elevation buffer.
        if (gx < 0 || gz < 0 || gx >= stride - 1 || gz >= stride - 1) continue;
        const k = 2 * (gx + gz * stride);
        const y0 = buffer[k],
          y1 = buffer[k + 2],
          y2 = buffer[k + stride * 2],
          y3 = buffer[k + stride * 2 + 2];
        // Clear burnt/cratered trees when ANY of the 4 surrounding cell corners is scorched.
        const s0 = buffer[k + 1],
          s1 = buffer[k + 3],
          s2 = buffer[k + stride * 2 + 1],
          s3 = buffer[k + stride * 2 + 3];
        if (
          Math.max(s0, s1, s2, s3) > 30 ||
          Math.min(y0, y1, y2, y3) < 6 ||
          y0 < 7 ||
          y0 > 135 ||
          Math.max(y0, y1, y2, y3) - Math.min(y0, y1, y2, y3) > 7
        )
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
        if (((h >> 8) & 255) < cluster * cluster * 165) continue;
        // Match the smooth terrain shader height directly so trees sit cleanly on slopes.
        const elevH = (ground * TERRAIN_HEIGHT) / 255;
        const groundY = Math.max(10, elevH);
        this.instances[n++] = wx;
        this.instances[n++] = groundY;
        this.instances[n++] = wz;
        this.instances[n++] = (24 + ((h >>> 16) & 15)) * (1.10 - cluster * 0.30);
      }
    }
    this.count = n / 4;
    return true;
  }
}
