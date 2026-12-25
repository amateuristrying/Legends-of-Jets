// Local architecture in metres. Each site becomes one immutable, interleaved mesh.
// Vertex layout: 16 bytes -> vec3 position (float32), u8x4 [r, g, b, materialId].
import { labBlocks, turrets, type Site } from '../../shared/regions.js';
import type { Vec3 } from './types';
import { add, cross, norm, scale, sub } from './world';

/**
 * Material IDs stored in byte 15 (paint.w) of each scenery vertex (0..255).
 * Keep IDs 0..7 stable for backward compatibility.
 */
export const MATERIAL = {
  CONCRETE: 0, // Matte poured concrete / trim / architectural panels
  METAL: 1, // Weathered riveted steel, peeling paint & rust
  GLASS: 2, // Ray-boxed 3D parallax interior-mapped windows & skylights
  LIGHT: 3, // Emissive warm lamps, braziers, bollards
  BEACON: 4, // Blinking aviation warning strobe (HDR pulse)
  MASONRY: 5, // Ashlar stone blocks with mortar bump normals & variation
  ROAD: 6, // Asphalt roadway with lane markings & tire-wear roughness
  FOLIAGE: 7, // Pine needle alpha-masked foliage (pine shader)
  LATTICE: 8, // Perforated steel X-braced lattice/truss (alpha masked)
  CLADDING: 9, // Corrugated/ribbed metal siding with peeling paint
  WOOD: 10, // Weathered timber planks / doors / trim
  SNOW_CAP: 11, // Snow-dusted parapets & ledges with frost subsurface scatter
  LANTERN_CORE: 12, // Rotating lighthouse Fresnel beam emitter
} as const;

export type SiteMesh = Float32Array;

const stone = 0xb4b6af,
  steel = 0x425468,
  dark = 0x263547,
  white = 0xecebe1;
const red = 0xcd482b,
  gold = 0xe39839,
  slate = 0x334663,
  glass = 0x2f728a,
  timber = 0x6f5138;
const sides = [-1, 1];
const tau = Math.PI * 2;

class Mesh {
  vertices: number[] = [];
  constructor(public site: Site) {}

  face(a: Vec3, b: Vec3, c: Vec3, color: number, material: number = MATERIAL.CONCRETE) {
    const { x, y, z } = this.site;
    const rgba = (color >> 16) | (color & 0xff00) | ((color & 255) << 16) | (material << 24);
    for (const v of [a, b, c]) this.vertices.push(x + v[0], y + v[1], z + v[2], rgba);
  }
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: number, material: number = MATERIAL.CONCRETE) {
    this.face(a, b, c, color, material);
    this.face(c, d, a, color, material);
  }
  // A rectangular beam, with the broad edge parallel to the ground.
  beam(a: Vec3, b: Vec3, width: number, depth: number, color: number, material: number = MATERIAL.CONCRETE) {
    const dir = norm(sub(b, a));
    const across = norm(cross(dir, Math.abs(dir[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0]));
    const up = cross(across, dir);
    const u = scale(across, width / 2),
      v = scale(up, depth / 2);
    const ends = (p: Vec3) => [add(add(p, u), v), add(sub(p, u), v), sub(sub(p, u), v), sub(add(p, u), v)];
    const A = ends(a),
      B = ends(b);
    this.quad(A[0], A[1], A[2], A[3], color, material);
    this.quad(B[3], B[2], B[1], B[0], color, material);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quad(A[i], B[i], B[j], A[j], color, material);
    }
  }
  box(x: number, y: number, z: number, w: number, h: number, d: number, c: number, m: number = MATERIAL.CONCRETE) {
    this.beam([x - w / 2, y, z], [x + w / 2, y, z], d, h, c, m);
  }
  // Single double-sided perforated lattice panel (used for alpha-masked steel X-bracing).
  latticeQuad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: number) {
    this.quad(a, b, c, d, color, MATERIAL.LATTICE);
  }
  round(x: number, y: number, z: number, r: number, top: number, h: number, c: number, m: number = MATERIAL.CONCRETE, n = 12) {
    const edge = (i: number, rad: number, dy: number): Vec3 => [
      x + rad * Math.cos((i * tau) / n),
      y + dy,
      z + rad * Math.sin((i * tau) / n),
    ];
    for (let i = 0; i < n; i++) {
      const a = edge(i, r, 0),
        b = edge(i + 1, r, 0),
        d = edge(i, top, h),
        e = edge(i + 1, top, h);
      this.quad(a, b, e, d, c, m);
      this.face([x, y + h, z], d, e, c, m);
      this.face([x, y, z], b, a, c, m);
    }
  }
  pack(): SiteMesh {
    const data = new Float32Array(this.vertices.length);
    const packed = new Uint32Array(data.buffer);
    this.vertices.forEach((v, i) => {
      if (i % 4 === 3) packed[i] = v;
      else data[i] = v;
    });
    return data;
  }
}

function bridge(m: Mesh) {
  const s = m.site;
  if (s.kind !== 'bridge') return;
  const { span, pier, rise } = s,
    end = span / 2;
  const forest = span > 800,
    frame = forest ? 0xe1d8c4 : 0xb73520;
  // Steel box girder top sits at y=0, bottom at y=-10, width z in [-16.5, 16.5].
  m.box(0, -5, 0, span, 10, 33, steel, MATERIAL.METAL);
  // Road deck sits strictly proud of steel box top (y in [0.04, 0.44]) and clear of parapets (z in [-13.8, 13.8]).
  m.box(0, 0.24, 0, span, 0.4, 27.6, 0x414652, MATERIAL.ROAD);
  for (const rail of sides) {
    const z = rail * 15;
    // Stone/concrete parapet (y in [0.04, 2.24], z in [14, 16]) — zero overlap with road deck.
    m.box(0, 1.14, z, span, 2.2, 2, stone, MATERIAL.MASONRY);
    // Raised top safety rail (y in [2.62, 3.22]) clearly separated above parapet top 2.24.
    m.box(0, 2.92, z, span, 0.6, 1, frame, MATERIAL.METAL);
    // Lower edge chord flange (y in [-13.8, -10.1]) strictly below deck box bottom -10.
    m.box(0, -11.95, z, span, 3.7, 2.8, frame, MATERIAL.METAL);
    // Lane shoulder striping strictly above road top 0.44.
    m.box(0, 0.56, rail * 11.5, span, 0.16, 0.52, white, MATERIAL.CONCRETE);
    // Deck lamp posts & luminaires seated cleanly on top of the rail (no parapet z-fighting).
    for (let x = -end + 12; x < end; x += 52) {
      m.box(x, 2.43, z, 0.42, 0.38, 0.42, dark, MATERIAL.METAL);
      m.box(x, 3.41, z, 0.36, 0.38, 0.36, dark, MATERIAL.METAL);
      m.box(x, 3.92, z, 0.95, 0.64, 0.95, 0xffe4aa, MATERIAL.LIGHT);
    }
    // Two side spans and the central suspended roadway.
    const cable = (x: number): Vec3 => {
      const f = Math.abs(x) / pier;
      return [x, f <= 1 ? 19 + (rise - 23) * f * f : 7 + ((rise - 11) * (end - Math.abs(x))) / (end - pier), z];
    };
    for (const [a, b, n] of [
      [-end, -pier, 9],
      [-pier, pier, 20],
      [pier, end, 9],
    ]) {
      for (let i = 0; i < n; i++) {
        const x = a + ((b - a) * i) / n,
          next = a + ((b - a) * (i + 1)) / n;
        m.beam(cable(x), cable(next), 2, 2, frame, MATERIAL.METAL);
        if (i) m.beam([x, 3.24, z], cable(x), 0.84, 0.84, steel, MATERIAL.METAL);
        // Solid diagonal Warren truss struts + alpha-masked perforated steel lattice web panel.
        m.beam([x, -10.3, z], [(x + next) / 2, -16, z], 1.15, 1.15, frame, MATERIAL.METAL);
        m.beam([(x + next) / 2, -16, z], [next, -10.3, z], 1.15, 1.15, frame, MATERIAL.METAL);
        m.latticeQuad([x, -15.2, z], [next, -15.2, z], [next, -10.4, z], [x, -10.4, z], frame);
      }
    }
    m.box(0, -16.6, z, span, 1.2, 1.6, frame, MATERIAL.METAL);
  }
  for (const side of sides) {
    const x = side * pier;
    m.box(side * (end - 22), -32, 0, 44, 60, 36, stone, MATERIAL.MASONRY);
    m.box(x, -90, 0, 22, 170, 42, stone, MATERIAL.MASONRY);
    m.box(x, -19, 0, 32, 14, 51, steel, MATERIAL.METAL);
    for (const rail of sides) {
      m.box(x, rise / 2 - 4, rail * 15, 11, rise + 10, 9, frame, MATERIAL.METAL);
      m.box(x, rise * 0.52, rail * 19.8, 4, rise * 0.84, 1, steel, MATERIAL.CLADDING);
      // Cap stone seated cleanly on tower top; aviation beacon strictly above cap.
      m.box(x, rise + 3.5, rail * 15, 12, 5, 10, forest ? gold : stone, forest ? MATERIAL.METAL : MATERIAL.MASONRY);
      m.box(x, rise + 7.2, rail * 15, 2.8, 2.2, 2.8, red, MATERIAL.BEACON);
    }
    for (const h of [rise - 11, rise * 0.45]) m.box(x, h, 0, 9, 8, 29, frame, MATERIAL.METAL);
    // Open lattice bracing between upper and mid tower portals.
    m.latticeQuad([x, rise * 0.45 + 4.1, -10.4], [x, rise * 0.45 + 4.1, 10.4], [x, rise - 15.1, 10.4], [x, rise - 15.1, -10.4], frame);
    // Traffic gives the deck scale, even seen from 500 m up.
    for (let i = 0; i < 4; i++) {
      const cx = side * (i * span * 0.23 - end * 0.75);
      m.box(cx, 2.08, side * 6, 11, 3.2, 4.5, [white, red, stone, gold][i], MATERIAL.METAL);
      m.box(cx + 2, 4.52, side * 6, 6, 1.6, 4, glass, MATERIAL.GLASS);
      // Subtle headlights / taillights clear of chassis ends.
      m.box(cx + side * 5.75, 1.5, side * 6, 0.35, 0.65, 3.4, side > 0 ? 0xffefd0 : 0xff5a38, MATERIAL.LIGHT);
    }
  }
}

function tower(m: Mesh) {
  const h = m.site.rise;
  m.box(0, 0, 0, 53, 5, 53, stone, MATERIAL.MASONRY);
  // Relay control room with corrugated cladding, interior-mapped windows, and door light.
  m.box(23, 8.6, 4, 19, 12, 32, steel, MATERIAL.CLADDING);
  m.box(23, 15.6, 4, 21, 2, 34, white, MATERIAL.CONCRETE);
  m.box(23, 9.6, 4, 19.6, 4.2, 24, glass, MATERIAL.GLASS);
  m.box(23, 9.6, -12.35, 12, 4.2, 0.6, glass, MATERIAL.GLASS);
  m.box(32.8, 7.6, -6, 0.5, 1.4, 1.4, 0xffd27a, MATERIAL.LIGHT);

  const corners = [
    [-1, -1],
    [-1, 1],
    [1, 1],
    [1, -1],
  ];
  const point = (n: number, i: number): Vec3 => {
    const a = corners[i % 4],
      r = 16 - n * 1.6;
    return [a[0] * r, n * h * 0.106, a[1] * r];
  };
  for (let n = 0; n < 8; n++) {
    const c = (n >> 1) % 2 ? white : red;
    for (let i = 0; i < 4; i++) {
      const p = point(n, i),
        q = point(n, i + 1),
        pTop = point(n + 1, i),
        qTop = point(n + 1, i + 1);
      m.beam(p, pTop, 2.5, 2.5, c, MATERIAL.METAL);
      m.beam(p, qTop, 1.15, 1.15, c, MATERIAL.METAL);
      m.beam(q, pTop, 1.15, 1.15, c, MATERIAL.METAL);
      m.beam(p, q, 1.6, 1.6, steel, MATERIAL.METAL);
      // Alpha-masked perforated lattice infill panels on lower & mid bays for crisp radio-mast detail.
      if (n < 6) {
        m.latticeQuad(p, q, qTop, pTop, c);
      }
    }
  }
  for (const fraction of [0.58, 0.84]) {
    const y = fraction * h;
    m.round(0, y, 0, 14, 14, 2, steel, MATERIAL.METAL);
    for (let i = 0; i < 6; i++) {
      const x = Math.cos((i * tau) / 6) * 12,
        z = Math.sin((i * tau) / 6) * 12;
      m.box(x, y + 9, z, 3, 13, 3, white, MATERIAL.CLADDING);
      m.box(x, y + 16.4, z, 2, 1.5, 2, red, MATERIAL.BEACON);
    }
  }
  m.round(0, h * 0.84, 0, 2, 1, h * 0.16, red, MATERIAL.METAL);
  m.round(0, h + 0.1, 0, 2.4, 2.4, 3, red, MATERIAL.BEACON);
}

function dish(m: Mesh) {
  m.round(0, -6, 0, 58, 58, 9, stone, MATERIAL.MASONRY);
  m.round(0, 3.1, 0, 24, 14, 42, white, MATERIAL.CLADDING);
  // Observation gallery band with 3D interior mapping.
  m.round(0, 34, 0, 18.4, 18.4, 7.6, glass, MATERIAL.GLASS, 16);
  m.round(0, 32, 0, 19.2, 19.2, 1.8, steel, MATERIAL.METAL, 16);
  m.round(0, 41.8, 0, 13, 12, 15.2, dark, MATERIAL.METAL);
  // A tilted parabolic receiver with radial spars and a suspended feed horn.
  const at = (i: number, r: number, d = 0): Vec3 => {
    const u = Math.cos((i * tau) / 28) * r,
      v = Math.sin((i * tau) / 28) * r;
    const w = (r * r) / 120 + d;
    return [u, 61 + 0.58 * v + 0.815 * w, 0.815 * v - 0.58 * w];
  };
  for (let i = 0; i < 28; i++) {
    for (let j = 0; j < 5; j++) {
      const r = j * 11;
      m.quad(at(i, r), at(i + 1, r), at(i + 1, r + 11), at(i, r + 11), i % 2 ? 0xcdd9db : white, MATERIAL.METAL);
    }
    m.beam(at(i, 55), at(i + 1, 55), 1.4, 1.4, steel, MATERIAL.METAL);
    if (i % 2 === 0) m.beam(at(i, 12, -2), at(i, 55), 1.4, 1.4, steel, MATERIAL.METAL);
    if (i % 7 === 0) m.beam(at(i, 48), at(0, 0, 61), 1.4, 1.4, dark, MATERIAL.METAL);
  }
  m.beam(at(0, 0, 54), at(0, 0, 68), 6, 6, red, MATERIAL.METAL);
  const hornTip = at(0, 0, 70);
  m.box(hornTip[0], hornTip[1], hornTip[2], 2.2, 2.2, 2.2, red, MATERIAL.BEACON);
  // Control station wing with corrugated cladding and interior-mapped panoramic windows.
  m.box(58, 7.2, 0, 36, 17.6, 46, steel, MATERIAL.CLADDING);
  m.box(58, 17.1, 0, 38, 2, 48, white, MATERIAL.CONCRETE);
  m.box(58, 10.5, 0, 36.8, 5.2, 34, glass, MATERIAL.GLASS);
  for (const z of [-13, 0, 13]) m.box(58, 19.1, z, 24, 1.8, 7, glass, MATERIAL.GLASS);
  // Perimeter safety bollards around the foundation pad.
  for (let i = 0; i < 6; i++) {
    const a = (i * tau) / 6;
    m.box(Math.cos(a) * 55, 4.4, Math.sin(a) * 55, 1.6, 2.6, 1.6, 0x8ae8ff, MATERIAL.LIGHT);
  }
}

function castle(m: Mesh) {
  for (const [i, t] of turrets.entries()) {
    const { x, z, rise } = t,
      next = turrets[(i + 1) % 8];
    const wall = (f: number, y: number): Vec3 => [x + (next.x - x) * f, y, z + (next.z - z) * f];
    m.beam(wall(0, -23), wall(1, -23), 22, 124, 0x708399, MATERIAL.MASONRY);
    // Snow-dusted parapet cornice with frost subsurface scatter.
    m.beam(wall(0, 41.2), wall(1, 41.2), 24.4, 4.2, white, MATERIAL.SNOW_CAP);
    for (let k = 2; k < 9; k++) {
      m.beam(wall(k / 10, 46.8), wall(k / 10 + 0.05, 46.8), 22, 6.8, 0xc2ced8, MATERIAL.MASONRY);
      m.beam(wall(k / 10, 50.6), wall(k / 10 + 0.05, 50.6), 22.8, 0.9, white, MATERIAL.SNOW_CAP);
    }
    // Buttresses, snow-covered stringcourse, and interior-mapped gallery windows with brazier sconces.
    m.beam(wall(0, 14), wall(1, 14), 24.2, 3, 0xdbe6ef, MATERIAL.SNOW_CAP);
    for (const f of [0.28, 0.5, 0.72]) {
      // Recessed surround + proud interior-mapped castle hall window band.
      m.beam(wall(f - 0.045, 25), wall(f + 0.045, 25), 22.4, 13.6, dark, MATERIAL.MASONRY);
      m.beam(wall(f - 0.032, 25), wall(f + 0.032, 25), 23.2, 10.6, 0x45627c, MATERIAL.GLASS);
      // Warm flanking brazier torch sconces.
      m.beam(wall(f - 0.052, 21), wall(f - 0.046, 21), 24.2, 2.6, 0xffc670, MATERIAL.LIGHT);
      m.beam(wall(f + 0.046, 21), wall(f + 0.052, 21), 24.2, 2.6, 0xffc670, MATERIAL.LIGHT);
      // Timber shuttered lower postern trim + stone buttress.
      m.beam(wall(f - 0.025, 2), wall(f + 0.025, 2), 22.8, 9, timber, MATERIAL.WOOD);
      m.beam(wall(f + 0.065, -32), wall(f + 0.135, -32), 27.4, 118, 0x8497ac, MATERIAL.MASONRY);
    }
    const h = rise - 48;
    m.round(x, -104, z, 26, 19, h + 104, 0x93a4b3, MATERIAL.MASONRY);
    m.round(x, h - 26, z, 21.4, 21.4, 4, stone, MATERIAL.MASONRY);
    m.round(x, h + 7, z, 22, 21, 2, 0x90b5ce, MATERIAL.METAL);
    m.round(x, h - 51, z, 21.2, 22.2, 2, 0x62748a, MATERIAL.MASONRY);
    m.round(x, h - 5, z, 20.2, 23.2, 7, white, MATERIAL.SNOW_CAP);
    m.round(x, h + 2.1, z, 24, 1, 44, slate, MATERIAL.METAL);
    m.round(x, h + 30.2, z, 9.6, 1, 17, white, MATERIAL.SNOW_CAP);
    m.round(x, rise - 4, z, 1.1, 0.7, 12, gold, MATERIAL.METAL, 6);
    m.face([x, rise + 8, z], [x, rise + 1, z], [x + 14, rise + 5, z + 4], 0xa62d35, MATERIAL.WOOD);
    // Alternating interior-mapped watchtower windows and warm flickering lantern slits.
    for (let k = 0; k < 10; k++) {
      const angle = ((k + 0.5) * tau) / 10;
      const u = Math.cos(angle),
        v = Math.sin(angle);
      if (k % 2 === 0) {
        m.beam([x + u * 18.2, h - 14, z + v * 18.2], [x + u * 21.2, h - 14, z + v * 21.2], 4.2, 11.4, 0x4b6a84, MATERIAL.GLASS);
      } else {
        m.beam([x + u * 18.2, h - 14, z + v * 18.2], [x + u * 21.2, h - 14, z + v * 21.2], 3.1, 9.8, 0xffc47a, MATERIAL.LIGHT);
      }
    }
  }
}

function lab(m: Mesh) {
  m.box(0, 0, 0, 259, 5, 196, 0x69787c, MATERIAL.CONCRETE);
  // Apron runway stripes cleanly above concrete top y=2.5 (bottom y=2.62).
  for (const x of [-56, 56]) {
    m.box(x, 2.82, -71, 1, 0.4, 50, white, MATERIAL.CONCRETE);
    for (let z = -90; z <= -50; z += 10) m.box(x * 0.76, 2.82, z, 25, 0.4, 0.6, white, MATERIAL.CONCRETE);
    for (let z = -85; z <= -55; z += 20) m.box(x * 0.79, 4.75, z, 12, 4, 5, z === -85 ? white : red, MATERIAL.CLADDING);
  }
  for (const [x, z, w, d, h] of labBlocks) {
    m.box(x, h / 2, z, w, h, d, white, MATERIAL.CLADDING);
    // Multi-floor interior-mapped glass curtain bands proud of cladding walls.
    for (let y = 7; y < h - 2.6; y += 8) {
      m.box(x, y, z, w + 1.1, 4.4, d + 1.1, glass, MATERIAL.GLASS);
    }
    // Roof cornice (bottom h-1.5, top h+1.5) and recessed steel deck (bottom h+1.56, top h+2.46).
    m.box(x, h, z, w + 4, 3, d + 4, stone, MATERIAL.CONCRETE);
    m.box(x, h + 2.01, z, w - 6, 0.9, d - 6, steel, MATERIAL.METAL);
    // Rooftop skylight monitor bays cleanly seated above steel deck top (bottom h+2.52).
    for (let i = 0; i < Math.floor(w / 23); i++) {
      m.box(x - w / 2 + i * 19 + 14, h + 3.82, z, 13, 2.6, d * 0.63, 0x405577, MATERIAL.GLASS);
    }
    // Gold architectural corner pilasters cleanly proud of BOTH wall & glass bands,
    // tucked strictly beneath roof cornice bottom (h-1.5) — zero z-fighting!
    const pilH = Math.max(2, h - 1.6);
    m.box(x - w / 2 + 6, pilH / 2, z - d / 2 - 1.25, 6, pilH, 1.1, gold, MATERIAL.METAL);
    m.box(x + w / 2 - 6, pilH / 2, z + d / 2 + 1.25, 6, pilH, 1.1, gold, MATERIAL.METAL);
  }
  // Central geodesic dome base collar with interior-mapped observation band.
  m.round(0, 44, 0, 33, 33, 9, white, MATERIAL.CLADDING, 24);
  m.round(0, 46.2, 0, 33.6, 33.6, 4.8, glass, MATERIAL.GLASS, 24);
  for (let i = 0; i < 7; i++) {
    const t = (i * Math.PI) / 14,
      u = ((i + 1) * Math.PI) / 14;
    m.round(
      0,
      53 + 32 * Math.sin(t),
      0,
      32 * Math.cos(t),
      32 * Math.cos(u),
      32 * (Math.sin(u) - Math.sin(t)),
      0xb9e0e1,
      MATERIAL.METAL,
      24
    );
  }
  m.round(0, 85.2, 0, 2.2, 2.2, 2.6, 0x62f2ff, MATERIAL.BEACON, 10);
  // Twin helipads with strictly stacked elevation layers (zero coplanar surfaces).
  for (const side of sides) {
    m.round(93 * side, 2.58, 62, 28, 28, 2.1, dark, MATERIAL.CONCRETE);
    m.round(93 * side, 4.72, 62, 23, 23, 0.36, gold, MATERIAL.METAL);
    m.round(93 * side, 5.12, 62, 21, 21, 0.42, steel, MATERIAL.ROAD);
    for (const dx of [-6, 6]) m.box(93 * side + dx, 5.84, 62, 3, 0.56, 21, white, MATERIAL.CONCRETE);
    m.box(93 * side, 5.84, 62, 12, 0.56, 3, white, MATERIAL.CONCRETE);
    for (let j = 0; j < 3; j++) m.round(32 * side, 2.58, -53 - j * 14, 6, 6, 15.5, white, MATERIAL.METAL);
  }
  for (let x = -115; x < 125; x += 23) m.box(x, 4.55, -94, 2, 4, 2, 0x58e6ff, MATERIAL.LIGHT);
}

function lighthouse(m: Mesh) {
  m.round(0, -6, 0, 32, 32, 11, stone, MATERIAL.MASONRY);
  m.round(0, 5.05, 0, 16, 9, 81, white, MATERIAL.CONCRETE);
  // Painted red warning stripes slightly proud of tapered tower cone to avoid z-fighting.
  for (let i = 0; i < 3; i++) {
    const y = 15 + 24 * i;
    const t0 = (y - 5.05) / 81;
    const t1 = (y + 10 - 5.05) / 81;
    const r0 = 16 + (9 - 16) * t0 + 0.35;
    const r1 = 16 + (9 - 16) * t1 + 0.35;
    m.round(0, y, 0, r0, r1, 10, red, MATERIAL.CLADDING);
  }
  // Tiny tower stair windows.
  for (let i = 0; i < 3; i++) {
    const wy = 28 + 24 * i;
    const tr = 16 + (9 - 16) * ((wy - 5.05) / 81);
    m.box(0, wy, tr + 0.45, 2.6, 5.2, 0.9, 0x3b5870, MATERIAL.GLASS);
  }
  // Keeper's cottage on rock base with timber trim & interior-mapped window.
  m.box(19, 9.6, 8, 15, 9, 18, white, MATERIAL.MASONRY);
  m.box(19, 14.8, 8, 16.5, 1.4, 19.5, slate, MATERIAL.WOOD);
  m.box(19, 10.2, 17.3, 9, 3.6, 0.6, 0x4b6a84, MATERIAL.GLASS);
  m.box(19, 9.2, -1.35, 3.6, 6.2, 0.5, timber, MATERIAL.WOOD);

  // Gallery deck, glowing rotating Fresnel lens core, and open steel lantern cage mullions.
  m.round(0, 86.2, 0, 15, 15, 4.8, slate, MATERIAL.METAL);
  m.round(0, 91.2, 0, 9.8, 9.8, 12.2, 0xffea9a, MATERIAL.LANTERN_CORE, 16);
  for (let i = 0; i < 8; i++) {
    const a = (i * tau) / 8;
    const mx = Math.cos(a) * 10.9;
    const mz = Math.sin(a) * 10.9;
    m.beam([mx, 91.1, mz], [mx, 103.8, mz], 0.9, 0.9, slate, MATERIAL.METAL);
  }
  m.round(0, 103.9, 0, 14, 1, 10, red, MATERIAL.METAL);
  m.round(0, 113.9, 0, 1.4, 1.4, 2.2, red, MATERIAL.BEACON, 8);
}

export function buildSite(site: Site): SiteMesh {
  const mesh = new Mesh(site);
  switch (site.kind) {
    case 'bridge':
      bridge(mesh);
      break;
    case 'tower':
      tower(mesh);
      break;
    case 'dish':
      dish(mesh);
      break;
    case 'castle':
      castle(mesh);
      break;
    case 'lab':
      lab(mesh);
      break;
    case 'light':
      lighthouse(mesh);
      break;
  }
  return mesh.pack();
}
