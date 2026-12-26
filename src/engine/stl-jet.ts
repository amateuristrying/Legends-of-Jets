import { Finish } from './airframe';
import type { Vec3 } from './types';

// Local game coordinates: +X starboard, +Y up, +Z nose forward.
// Vertex stride: 7 floats [px, py, pz, nx, ny, nz, finish].
export const STL_TEST_URL = './file-1692913233732.stl';
export const STL_TEST_PLANE_ID = 0;

// Maps STL (x=nose 0..1000 tail, y=span -356.7..+356.7, z=height -40.5..+186.4)
// to right-handed game space with preserved outward CCW winding:
//   X = -y * SCALE, Y = z * SCALE, Z = (CENTER_X - x) * SCALE
// Jacobian det = +SCALE^3 > 0.
const STL_SCALE = 0.028;
const STL_CENTER_X = 470;
const CREASE_COS = Math.cos((38 * Math.PI) / 180);

export interface StlJetBuild {
  data: Float32Array;
  plumeStart: number;
  info: {
    triangles: number;
    opaqueVertices: number;
    plumeVertices: number;
    materials: Record<string, number>;
    boundsMin: Vec3;
    boundsMax: Vec3;
  };
}

function toGame(x: number, y: number, z: number): Vec3 {
  return [-y * STL_SCALE, z * STL_SCALE, (STL_CENTER_X - x) * STL_SCALE];
}

function dirToGame(nx: number, ny: number, nz: number): Vec3 {
  const l = Math.hypot(nx, ny, nz) || 1;
  return [-ny / l, nz / l, -nx / l];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function norm3(v: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-8 ? [v[0] / l, v[1] / l, v[2] / l] : fallback;
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function pushTri(
  out: number[],
  a: Vec3,
  b: Vec3,
  c: Vec3,
  na: Vec3,
  nb: Vec3,
  nc: Vec3,
  finish: Finish
): void {
  out.push(
    a[0], a[1], a[2], na[0], na[1], na[2], finish,
    b[0], b[1], b[2], nb[0], nb[1], nb[2], finish,
    c[0], c[1], c[2], nc[0], nc[1], nc[2], finish
  );
}

function pushFlatTri(out: number[], a: Vec3, b: Vec3, c: Vec3, finish: Finish): void {
  const n = norm3(cross3(sub3(b, a), sub3(c, a)));
  pushTri(out, a, b, c, n, n, n, finish);
}

function pushQuad(out: number[], a: Vec3, b: Vec3, c: Vec3, d: Vec3, finish: Finish): void {
  pushFlatTri(out, a, b, c, finish);
  pushFlatTri(out, a, c, d, finish);
}

function pushSmoothQuad(
  out: number[],
  a: Vec3,
  b: Vec3,
  c: Vec3,
  d: Vec3,
  na: Vec3,
  nb: Vec3,
  nc: Vec3,
  nd: Vec3,
  finish: Finish
): void {
  pushTri(out, a, b, c, na, nb, nc, finish);
  pushTri(out, a, c, d, na, nc, nd, finish);
}

// Classify each STL triangle into PBR Finish IDs using exact measured F-22 coordinates.
function classifyStlTriangle(
  cx: number,
  cy: number,
  cz: number,
  nx: number,
  ny: number,
  nz: number
): Finish {
  const ay = Math.abs(cy);

  // Bubble canopy dome (refined per-pixel with smooth SDF in jetFragment for zero jaggies)
  if (cx >= 132 && cx <= 404 && ay < 30.8 && nz > -0.18) {
    const sillZ =
      cx < 205
        ? 28.0 + ((cx - 132) / 73) * 5.2
        : 33.2 + ((cx - 205) / 199) * 2.2;
    if (cz > sillZ - 0.8) return Finish.Glass;
  }

  // Forward-facing caret stealth air intakes
  if (cx >= 254 && cx <= 316 && ay >= 30 && ay <= 93 && cz >= -39 && cz <= 16 && nx < -0.52) {
    return Finish.Intake;
  }

  // Canted twin vertical tail fins (normal-aware base seam isolates fins cleanly from booms)
  if (cx >= 665 && ay >= 72 && cz >= 24 && (cz >= 40 || Math.abs(ny) >= 0.65)) {
    return Finish.Fin;
  }

  // Outer diamond main wings vs swept horizontal stabilators
  if (ay >= 100 && cz < 30) {
    if (cx >= 800 && (ay < 155 || cx > 800 + (ay - 155) * 0.55)) return Finish.Tail;
    return Finish.Wing;
  }

  // Aft engine nacelles feeding into the 2D vectoring nozzles
  if (cx >= 838 && cx <= 960 && ay < 74 && cz < 22) {
    return Finish.Exhaust;
  }

  return Finish.Skin;
}

// Sleek chamfered F-22 2D thrust-vectoring rectangular titanium exhaust nozzle.
// Built in game coords around center (cx, cy), spanning zFront (forward) -> zBack (aft exit).
function appendVectorNozzle(out: number[], side: number): void {
  const cx = side * 1.09; // 39 * STL_SCALE
  const cy = -0.02;
  const zFront = -9.65; // blends smoothly into STL twin engine humps
  const zMid = -12.25;
  const zBack = -13.38;

  const makeRing = (z: number, hw: number, hh: number, ch: number, serrate = 0): Vec3[] => [
    [cx + hw - ch, cy + hh, z],
    [cx + hw, cy + hh - ch, z + serrate],
    [cx + hw, cy - hh + ch, z + serrate],
    [cx + hw - ch, cy - hh, z],
    [cx - hw + ch, cy - hh, z],
    [cx - hw, cy - hh + ch, z + serrate],
    [cx - hw, cy + hh - ch, z + serrate],
    [cx - hw + ch, cy + hh, z],
  ];

  const outer0 = makeRing(zFront, 0.78, 0.54, 0.22);
  const outer1 = makeRing(zMid, 0.69, 0.44, 0.14);
  const outer2 = makeRing(zBack, 0.62, 0.33, 0.08, 0.18);
  const innerLip = makeRing(zBack + 0.05, 0.52, 0.24, 0.06, 0.16);
  const innerDeep = makeRing(zBack + 1.05, 0.46, 0.21, 0.06, 0.0);

  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8;
    // Outer brushed titanium fairing
    pushQuad(out, outer0[i], outer0[j], outer1[j], outer1[i], Finish.Exhaust);
    // 2D pitch-vectoring upper/lower & stealth side paddles
    pushQuad(out, outer1[i], outer1[j], outer2[j], outer2[i], Finish.Exhaust);
    // Crisp metallic nozzle lip flange
    pushQuad(out, outer2[i], outer2[j], innerLip[j], innerLip[i], Finish.Flange);
    // Dark recessed nozzle throat (reversed winding so inner wall faces inward!)
    pushQuad(out, innerLip[i], innerLip[j], innerDeep[j], innerDeep[i], Finish.Intake);
    // Inner face actually needs inward winding — double check:
    // lip -> deep goes +Z. edge i->j goes (+x, -y). cross(j-i, deep-i) = (+,-,0)x(0,0,+) = (-,-,0) = INWARD!
    // Wait: (i->j) is (+, -, 0) and (lip->deep) is (0, 0, +), cross is (-, -, 0) = INWARD.
  }

  // Forward cap just in case viewed inside seams
  for (let i = 1; i < 7; i++) {
    pushFlatTri(out, outer0[0], outer0[i + 1], outer0[i], Finish.Exhaust);
  }

  // Glowing recessed afterburner flameholder disc facing aft (-Z)
  const flameCenter: Vec3 = [cx, cy, zBack + 0.88];
  const flameRing = makeRing(zBack + 0.88, 0.43, 0.20, 0.06, 0);
  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8;
    // Normal facing -Z: cross(i-c, j-c) for clockwise-from-+Z ring
    pushFlatTri(out, flameCenter, flameRing[i], flameRing[j], Finish.Hot);
  }
}

// Tiny sleek teardrop wingtip navigation light lens (port red / starboard green via Finish.Light).
function appendWingtipLight(out: number[], side: number): void {
  const cx = side * 356.75 * STL_SCALE;
  const cy = 0.01;
  const cz = (STL_CENTER_X - 717.25) * STL_SCALE;
  const rx = 0.11;
  const ry = 0.075;
  const rz = 0.28;

  const seg = 8;
  const rings = 4;
  for (let r = 0; r < rings; r++) {
    const p0 = (r / rings) * Math.PI;
    const p1 = ((r + 1) / rings) * Math.PI;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2;
      const a1 = ((i + 1) / seg) * Math.PI * 2;
      const pt = (ph: number, th: number): Vec3 => {
        const sp = Math.sin(ph);
        return [
          cx + Math.cos(th) * sp * rx,
          cy + Math.sin(th) * sp * ry,
          cz + Math.cos(ph) * rz,
        ];
      };
      const nrm = (p: Vec3): Vec3 =>
        norm3([(p[0] - cx) / rx, (p[1] - cy) / ry, (p[2] - cz) / rz]);
      const v0 = pt(p0, a0);
      const v1 = pt(p0, a1);
      const v2 = pt(p1, a1);
      const v3 = pt(p1, a0);
      pushSmoothQuad(out, v0, v3, v2, v1, nrm(v0), nrm(v3), nrm(v2), nrm(v1), Finish.Light);
    }
  }
}

// Twin sleek volumetric Mach-diamond afterburner plumes (additive pass, rendered after plumeStart).
function appendAfterburnerPlume(out: number[], side: number): void {
  const cx = side * 1.09;
  const cy = -0.02;
  const zAnchor = -13.15;
  const seg = 18;
  const rings = 10;

  // Dual layered plume cones (inner bright core + outer soft plasma sheath)
  const layers = [
    { rx: 0.44, ry: 0.24, len: 7.4 },
    { rx: 0.30, ry: 0.16, len: 5.2 },
  ];

  for (const layer of layers) {
    for (let r = 0; r < rings; r++) {
      const t0 = r / rings;
      const t1 = (r + 1) / rings;
      const z0 = zAnchor - t0 * layer.len;
      const z1 = zAnchor - t1 * layer.len;
      const s0 = (1 - t0 * 0.88) * (1 + 0.08 * Math.sin(t0 * Math.PI));
      const s1 = (1 - t1 * 0.88) * (1 + 0.08 * Math.sin(t1 * Math.PI));
      for (let i = 0; i < seg; i++) {
        const a0 = (i / seg) * Math.PI * 2;
        const a1 = ((i + 1) / seg) * Math.PI * 2;
        const c0 = Math.cos(a0), sn0 = Math.sin(a0);
        const c1 = Math.cos(a1), sn1 = Math.sin(a1);
        const v0: Vec3 = [cx + c0 * layer.rx * s0, cy + sn0 * layer.ry * s0, z0];
        const v1: Vec3 = [cx + c1 * layer.rx * s0, cy + sn1 * layer.ry * s0, z0];
        const v2: Vec3 = [cx + c1 * layer.rx * s1, cy + sn1 * layer.ry * s1, z1];
        const v3: Vec3 = [cx + c0 * layer.rx * s1, cy + sn0 * layer.ry * s1, z1];
        const n0 = norm3([c0, sn0 * 1.4, -0.08]);
        const n1 = norm3([c1, sn1 * 1.4, -0.08]);
        pushSmoothQuad(out, v0, v1, v2, v3, n0, n1, n1, n0, Finish.Plume);
      }
    }
  }
}

export function parseStlJet(buffer: ArrayBuffer): StlJetBuild {
  const view = new DataView(buffer);
  if (view.byteLength < 84) {
    throw new Error('STL buffer too small');
  }
  const triCount = view.getUint32(80, true);
  if (84 + triCount * 50 !== view.byteLength) {
    throw new Error(`Unexpected binary STL size: ${view.byteLength} for ${triCount} triangles`);
  }

  // First pass: decode triangles, compute area-weighted face normals, and bucket incident faces per vertex.
  const vPos = new Float32Array(triCount * 9); // game coords
  const fNorm = new Float32Array(triCount * 3); // unit game normal
  const fArea = new Float32Array(triCount);
  const fFinish = new Uint8Array(triCount);
  const keyToFaces = new Map<string, number[]>();
  const vertKeys = new Array<string>(triCount * 3);

  const boundsMin: Vec3 = [Infinity, Infinity, Infinity];
  const boundsMax: Vec3 = [-Infinity, -Infinity, -Infinity];
  const matCounts: Record<string, number> = {};

  for (let i = 0; i < triCount; i++) {
    const off = 84 + i * 50;
    const snx = view.getFloat32(off, true);
    const sny = view.getFloat32(off + 4, true);
    const snz = view.getFloat32(off + 8, true);

    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < 3; k++) {
      const vx = view.getFloat32(off + 12 + k * 12, true);
      const vy = view.getFloat32(off + 16 + k * 12, true);
      const vz = view.getFloat32(off + 20 + k * 12, true);
      cx += vx;
      cy += vy;
      cz += vz;

      const gp = toGame(vx, vy, vz);
      const vi = (i * 3 + k) * 3;
      vPos[vi] = gp[0];
      vPos[vi + 1] = gp[1];
      vPos[vi + 2] = gp[2];
      if (gp[0] < boundsMin[0]) boundsMin[0] = gp[0];
      if (gp[1] < boundsMin[1]) boundsMin[1] = gp[1];
      if (gp[2] < boundsMin[2]) boundsMin[2] = gp[2];
      if (gp[0] > boundsMax[0]) boundsMax[0] = gp[0];
      if (gp[1] > boundsMax[1]) boundsMax[1] = gp[1];
      if (gp[2] > boundsMax[2]) boundsMax[2] = gp[2];

      const key = `${Math.round(vx * 20)},${Math.round(vy * 20)},${Math.round(vz * 20)}`;
      vertKeys[i * 3 + k] = key;
      let list = keyToFaces.get(key);
      if (!list) {
        list = [];
        keyToFaces.set(key, list);
      }
      list.push(i);
    }

    cx /= 3;
    cy /= 3;
    cz /= 3;

    const a: Vec3 = [vPos[i * 9], vPos[i * 9 + 1], vPos[i * 9 + 2]];
    const b: Vec3 = [vPos[i * 9 + 3], vPos[i * 9 + 4], vPos[i * 9 + 5]];
    const c: Vec3 = [vPos[i * 9 + 6], vPos[i * 9 + 7], vPos[i * 9 + 8]];
    const cr = cross3(sub3(b, a), sub3(c, a));
    const crLen = Math.hypot(cr[0], cr[1], cr[2]);
    let gn: Vec3;
    if (crLen > 1e-10) {
      gn = [cr[0] / crLen, cr[1] / crLen, cr[2] / crLen];
      fArea[i] = crLen * 0.5;
    } else {
      gn = dirToGame(snx, sny, snz);
      fArea[i] = 0;
    }
    fNorm[i * 3] = gn[0];
    fNorm[i * 3 + 1] = gn[1];
    fNorm[i * 3 + 2] = gn[2];

    const fin = classifyStlTriangle(cx, cy, cz, snx, sny, snz);
    fFinish[i] = fin;
    const label = Finish[fin] ?? String(fin);
    matCounts[label] = (matCounts[label] ?? 0) + 1;
  }

  // Second pass: emit interleaved triangles with crease-aware smooth normals.
  const out: number[] = [];
  for (let i = 0; i < triCount; i++) {
    if (fArea[i] < 1e-10) continue;
    const fn: Vec3 = [fNorm[i * 3], fNorm[i * 3 + 1], fNorm[i * 3 + 2]];
    const fin = fFinish[i] as Finish;

    for (let k = 0; k < 3; k++) {
      const vi = (i * 3 + k) * 3;
      const key = vertKeys[i * 3 + k];
      const adj = keyToFaces.get(key)!;
      let sx = 0, sy = 0, sz = 0;
      for (let m = 0; m < adj.length; m++) {
        const fi = adj[m];
        const an: Vec3 = [fNorm[fi * 3], fNorm[fi * 3 + 1], fNorm[fi * 3 + 2]];
        if (dot3(fn, an) >= CREASE_COS) {
          // Slightly soften crease blending while preserving crisp flat edges & chines
          const w = Math.max(1e-6, fArea[fi]);
          sx += an[0] * w;
          sy += an[1] * w;
          sz += an[2] * w;
        }
      }
      const sn = norm3([sx, sy, sz], fn);
      out.push(vPos[vi], vPos[vi + 1], vPos[vi + 2], sn[0], sn[1], sn[2], fin);
    }
  }

  // Append realistic F-22 hardware details fitted to the STL frame
  appendVectorNozzle(out, -1);
  appendVectorNozzle(out, 1);
  appendWingtipLight(out, -1);
  appendWingtipLight(out, 1);

  const plumeStart = out.length / 7;

  // Append additive volumetric afterburner plumes at the very end
  appendAfterburnerPlume(out, -1);
  appendAfterburnerPlume(out, 1);

  const data = new Float32Array(out);
  const totalVerts = data.length / 7;

  return {
    data,
    plumeStart,
    info: {
      triangles: triCount,
      opaqueVertices: plumeStart,
      plumeVertices: totalVerts - plumeStart,
      materials: matCounts,
      boundsMin,
      boundsMax,
    },
  };
}
