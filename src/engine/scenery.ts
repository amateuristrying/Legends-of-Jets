// Local architecture in metres. Each site becomes one immutable, interleaved mesh.
// The last byte identifies a surface, so windows, steel and lights share a draw call.
import { cabins, factoryBlocks, ruinBlocks, labBlocks, turrets, type Site } from '../../shared/regions.js';
import type { Vec3 } from './types';
import { add, cross, norm, scale, sub } from './world';

const stone = 0xb4b6af,
  steel = 0x425468,
  dark = 0x263547,
  white = 0xecebe1;
const red = 0xcd482b,
  gold = 0xe39839,
  slate = 0x334663,
  glass = 0x2f728a;
const METAL = 1,
  GLASS = 2,
  LIGHT = 3,
  BEACON = 4,
  MASONRY = 5,
  ROAD = 6;
const sides = [-1, 1];
const tau = Math.PI * 2;

class Mesh {
  vertices: number[] = [];
  constructor(public site: Site) {}

  face(a: Vec3, b: Vec3, c: Vec3, color: number, material = 0) {
    const { x, y, z } = this.site;
    const rgba = (color >> 16) | (color & 0xff00) | ((color & 255) << 16) | (material << 24);
    for (const v of [a, b, c]) this.vertices.push(x + v[0], y + v[1], z + v[2], rgba);
  }
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: number, material = 0) {
    this.face(a, b, c, color, material);
    this.face(c, d, a, color, material);
  }
  // A rectangular beam, with the broad edge parallel to the ground.
  beam(a: Vec3, b: Vec3, width: number, depth: number, color: number, material = 0) {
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
  box(x: number, y: number, z: number, w: number, h: number, d: number, c: number, m = 0) {
    this.beam([x - w / 2, y, z], [x + w / 2, y, z], d, h, c, m);
  }
  round(x: number, y: number, z: number, r: number, top: number, h: number, c: number, m = 0, n = 12) {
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
  pack() {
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
  m.box(0, -5, 0, span, 10, 33, steel, METAL);
  m.box(0, 0.15, 0, span, 0.4, 29, 0x414652, ROAD);
  for (const rail of sides) {
    const z = rail * 15;
    m.box(0, 1, z, span, 2.4, 2, stone);
    m.box(0, 3, z, span, 0.65, 1, frame, METAL);
    m.box(0, -6, z, span, 4, 3, frame, METAL);
    m.box(0, 0.5, rail * 11.5, span, 0.2, 0.55, white);
    for (let x = -end + 12; x < end; x += 52) {
      m.box(x, 2.2, z, 1, 1.4, 1, white, LIGHT);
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
        m.beam(cable(x), cable(next), 2, 2, frame, METAL);
        if (i) m.beam([x, 1, z], cable(x), 0.84, 0.84, steel, METAL);
        m.beam([x, -9, z], [(x + next) / 2, -16, z], 1.3, 1.3, frame);
        m.beam([(x + next) / 2, -16, z], [next, -9, z], 1.3, 1.3, frame);
      }
    }
    m.box(0, -16, z, span, 1.5, 1.6, frame);
  }
  for (const side of sides) {
    const x = side * pier;
    m.box(side * (end - 22), -32, 0, 44, 60, 36, stone);
    m.box(x, -90, 0, 22, 170, 42, stone);
    m.box(x, -19, 0, 32, 14, 51, steel);
    for (const rail of sides) {
      m.box(x, rise / 2 - 4, rail * 15, 11, rise + 10, 9, frame, METAL);
      m.box(x, rise * 0.52, rail * 19.6, 4, rise * 0.84, 1, steel);
      m.box(x, rise, rail * 15, 12, 5, 10, forest ? gold : stone);
      m.box(x, rise + 3, rail * 15, 3, 2, 3, red, BEACON);
    }
    for (const h of [rise - 11, rise * 0.45]) m.box(x, h, 0, 9, 8, 32, frame, METAL);
    // Traffic gives the deck scale, even seen from 500 m up.
    for (let i = 0; i < 4; i++) {
      const x = side * (i * span * 0.23 - end * 0.75);
      m.box(x, 1.9, side * 6, 11, 3.2, 4.5, [white, red, stone, gold][i]);
      m.box(x + 2, 3.8, side * 6, 6, 1.6, 4, glass, GLASS);
    }
  }
}

function tower(m: Mesh) {
  const h = m.site.rise;
  m.box(0, 0, 0, 53, 5, 53, stone);
  m.box(23, 7, 4, 19, 12, 32, steel);
  m.box(23, 14, 4, 21, 2, 34, white);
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
        q = point(n, i + 1);
      m.beam(p, point(n + 1, i), 2.5, 2.5, c);
      m.beam(p, point(n + 1, i + 1), 1.3, 1.3, c);
      m.beam(q, point(n + 1, i), 1.3, 1.3, c);
      m.beam(p, q, 1.6, 1.6, steel);
    }
  }
  for (const fraction of [0.58, 0.84]) {
    const y = fraction * h;
    m.round(0, y, 0, 14, 14, 2, steel, METAL);
    for (let i = 0; i < 6; i++) {
      const x = Math.cos((i * tau) / 6) * 12,
        z = Math.sin((i * tau) / 6) * 12;
      m.box(x, y + 9, z, 3, 13, 3, white);
      m.box(x, y + 16, z, 2, 1.5, 2, red, BEACON);
    }
  }
  m.round(0, h * 0.84, 0, 2, 1, h * 0.16, red);
  m.round(0, h, 0, 2.4, 2.4, 3, red, BEACON);
}

function dish(m: Mesh) {
  m.round(0, -6, 0, 58, 58, 9, stone);
  m.round(0, 2, 0, 24, 14, 43, white, METAL);
  m.round(0, 34, 0, 18, 18, 8, steel, METAL);
  m.round(0, 41, 0, 13, 12, 16, dark);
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
      m.quad(at(i, r), at(i + 1, r), at(i + 1, r + 11), at(i, r + 11), i % 2 ? 0xcdd9db : white, METAL);
    }
    m.beam(at(i, 55), at(i + 1, 55), 1.4, 1.4, steel);
    if (i % 2 === 0) m.beam(at(i, 12, -2), at(i, 55), 1.4, 1.4, steel);
    if (i % 7 === 0) m.beam(at(i, 48), at(0, 0, 61), 1.4, 1.4, dark);
  }
  m.beam(at(0, 0, 54), at(0, 0, 68), 6, 6, red);
  m.box(58, 7, 0, 36, 18, 46, steel);
  m.box(58, 17, 0, 38, 2, 48, white);
  for (const z of [-13, 0, 13]) m.box(58, 18.5, z, 24, 2, 7, glass, GLASS);
}

function castle(m: Mesh) {
  for (const [i, t] of turrets.entries()) {
    const { x, z, rise } = t,
      next = turrets[(i + 1) % 8];
    const wall = (f: number, y: number): Vec3 => [x + (next.x - x) * f, y, z + (next.z - z) * f];
    m.beam(wall(0, -23), wall(1, -23), 22, 124, 0x708399, MASONRY);
    m.beam(wall(0, 39), wall(1, 39), 24, 4, white);
    for (let k = 2; k < 9; k++) m.beam(wall(k / 10, 44), wall(k / 10 + 0.05, 44), 22, 8, 0xc2ced8, MASONRY);
    // Buttresses, inset gallery windows and a snow-covered cornice.
    m.beam(wall(0, 14), wall(1, 14), 24, 3, 0xced9e1);
    for (const t of [0.28, 0.5, 0.72]) {
      m.beam(wall(t - 0.04, 25), wall(t + 0.04, 25), 22.6, 13, dark);
      m.beam(wall(t - 0.018, 25), wall(t + 0.018, 25), 23, 9, 0xffca81, LIGHT);
      m.beam(wall(t + 0.065, -32), wall(t + 0.135, -32), 27, 118, 0x8497ac, MASONRY);
    }
    const h = rise - 48;
    m.round(x, -104, z, 26, 19, h + 104, 0x93a4b3, MASONRY);
    m.round(x, h - 26, z, 21, 21, 4, stone);
    m.round(x, h + 7, z, 22, 21, 2, 0x90b5ce, METAL);
    m.round(x, h - 51, z, 21, 22, 2, 0x62748a, MASONRY);
    m.round(x, h - 5, z, 20, 23, 7, white, MASONRY);
    m.round(x, h + 2, z, 24, 1, 44, slate, METAL);
    m.round(x, h + 30, z, 9, 1, 17, white);
    m.round(x, rise - 4, z, 1.1, 0.7, 12, gold, METAL, 6);
    m.face([x, rise + 8, z], [x, rise + 1, z], [x + 14, rise + 5, z + 4], 0xa62d35);
    for (let k = 0; k < 10; k++) {
      const angle = ((k + 0.5) * tau) / 10;
      const u = Math.cos(angle),
        v = Math.sin(angle);
      m.beam([x + u * 18, h - 14, z + v * 18], [x + u * 20.5, h - 14, z + v * 20.5], 3.3, 11, 0xffc47a, LIGHT);
    }
  }
}

function lab(m: Mesh) {
  m.box(0, 0, 0, 259, 5, 196, 0x69787c);
  for (const x of [-56, 56]) {
    m.box(x, 2.7, -71, 1, 0.5, 50, white);
    for (let z = -90; z <= -50; z += 10) m.box(x * 0.76, 2.7, z, 25, 0.5, 0.6, white);
    for (let z = -85; z <= -55; z += 20) m.box(x * 0.79, 4.75, z, 12, 4, 5, z === -85 ? white : red);
  }
  for (const [x, z, w, d, h] of labBlocks) {
    m.box(x, h / 2, z, w, h, d, white);
    for (let y = 7; y < h - 2; y += 8) m.box(x, y, z, w + 1, 4, d + 1, glass, GLASS);
    m.box(x, h, z, w + 4, 3, d + 4, stone);
    m.box(x, h + 1.8, z, w - 6, 1, d - 6, steel);
    for (let i = 0; i < Math.floor(w / 23); i++) {
      m.box(x - w / 2 + i * 19 + 14, h + 3, z, 13, 3, d * 0.63, 0x405577, GLASS);
    }
    m.box(x - w / 2 + 6, h / 2, z - d / 2, 6, h, 3, gold);
  }
  m.round(0, 44, 0, 33, 33, 9, white, METAL, 24);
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
      METAL,
      24
    );
  }
  for (const side of sides) {
    m.round(93 * side, 1, 62, 28, 28, 4, dark);
    m.round(93 * side, 5, 62, 23, 23, 0.5, gold);
    m.round(93 * side, 5.5, 62, 21, 21, 0.5, steel);
    for (const dx of [-6, 6]) m.box(93 * side + dx, 6, 62, 3, 1, 21, white);
    m.box(93 * side, 6, 62, 12, 1, 3, white);
    for (let j = 0; j < 3; j++) m.round(32 * side, 0, -53 - j * 14, 6, 6, 18, white, METAL);
  }
  for (let x = -115; x < 125; x += 23) m.box(x, 3, -94, 2, 4, 2, 0x58e6ff, LIGHT);
}

function lighthouse(m: Mesh) {
  m.round(0, -6, 0, 32, 32, 11, stone);
  m.round(0, 5, 0, 16, 9, 82, white);
  for (let i = 0; i < 3; i++) m.round(0, 15 + 24 * i, 0, 15 - i * 2, 14 - i * 2, 10, red);
  m.round(0, 86, 0, 15, 15, 5, slate);
  m.round(0, 91, 0, 10, 10, 13, 0xffdc89, LIGHT);
  m.round(0, 104, 0, 14, 1, 10, red);
}

// Static shells use a procedural facade material so rows of windows need no extra geometry.
function industrialSite(m: Mesh) {
  const plant = m.site.kind === 'foundry';
  const ivy = m.site.climate === 'ivy';
  const concrete = plant ? 0xa85e3d : ivy ? 0x92947b : 0xa4b1bf;
  const edge = plant ? 0x623b2c : ivy ? 0x526443 : 0x526372;
  const cap = plant ? 0x7f4734 : ivy ? 0x728c38 : 0xe3eaf0;
  const blocks = plant ? factoryBlocks : ruinBlocks;
  m.box(0, -.2, 0, 260, 5, plant ? 190 : 126, 0x505257, MASONRY);
  for (const [i, [x,z,w,d,base,top]] of blocks.entries()) {
    if (plant && i >= 5) {
      m.round(x, 0, z, 12, 8.5, top, concrete, MASONRY);
      for (let j = 1; j <= 3; j++) m.round(x, top - j*14, z, 10, 10, 7, white);
      m.round(x, top - 3, z, 10, 10, 4, dark, METAL);
      m.box(x, top + 1, z, 3, 3, 3, red, BEACON);
      continue;
    }
    m.box(x, (top + base)/2, z, w, top-base, d, concrete, plant ? 9 : ivy ? 10 : 8);
    m.box(x, top, z, w+1, 2, d+1, cap, MASONRY);
    for (const side of sides) {
      const faceZ = z + side * (d/2 + .5);
      for (const flank of sides) {
        m.box(x + flank*(w/2 - 2), (top+base)/2, faceZ, 4, top-base, 1.6, edge, METAL);
      }
      if (plant) continue;
      // Shattered edges, leaning spandrels, icicles and trailing vines.
      for (let j = 0; j < 10; j++) {
        const t = ((j*37 + i*17) % 97) / 97;
        const px = x + w * ((j + .5)/10 - .5);
        const drop = Math.min(top-base, (ivy ? 58 : 18) * t + 3);
        m.face([px-4,top,faceZ],[px+4,top,faceZ],[px-1,top-drop,faceZ+side*1.6],
          ivy && j%2 ? 0x435b21 : cap);
        if (j%2) m.beam([px,top,faceZ], [px+t*6-2,top+4+t*11,faceZ+side*3], .8, .8, dark);
      }
      if (i === 3 || i === 6 || i === 7) {
        for (let k=0;k<9;k++) {
          const px = x + w*(k/9-.45);
          m.face([px-5,base,faceZ],[px+5,base,faceZ],[px+4,base-5-(k*11%15),faceZ-side*2],edge);
          m.beam([px,base,faceZ],[px-3,base-13-(k*7%12),faceZ],.8,.8,ivy ? 0x658037 : steel);
        }
      }
    }
  }
  if (plant) {
    // Open-ended mill, missing roof panels and a central overhead gantry.
    for (const side of sides) {
      for (let z=-80;z<=80;z+=20) {
        m.box(59*side, 51, z, 4, 100, 4, dark, METAL);
        m.box(56*side, 45, z, 2, 5, 2, 0xffb343, LIGHT);
        if (z%40 === 0) m.beam([side*59,74,z],[side*36,99,z],3,5,steel,METAL);
      }
      for (let j=0;j<3;j++) {
        m.round(83*side, side<0 ? 120:109, j*44-44, 15, 15, 19, steel, METAL);
      }
    }
    for (const z of [-78,0,78]) {
      for (let k=-54;k<54;k+=12) {
        m.beam([k,108,z-11],[k+10,119,z-11],3,3,0xffa230);
        m.beam([k,119,z+11],[k+10,108,z+11],3,3,0xffa230);
      }
      m.box(0,119,z,122,3,24,steel,METAL);
    }
  }
  // Broken slabs sit outside the clear flight corridor.
  for (let j=0;j<24;j++) {
    const x = (j%2 ? 1 : -1)*(69 + j*23%58);
    const z = (j%4 < 2 ? 1 : -1)*(plant ? 92 : 48 + j*17%33);
    m.beam([x,2,z], [x+8,6+j*13%15,z+5], 7+j%9, 6, j%2 ? concrete : edge, MASONRY);
  }
}

function settlement(m: Mesh) {
  const snow = m.site.climate === 'ice';
  const roofs = [0xb14832, 0x25738b, 0xda9339];
  m.box(0, .2, 0, 191, 4, 12, slate, ROAD);
  for (const [i, [x,z,w,d,,h]] of cabins.entries()) {
    const eave = h-10;
    m.box(x, eave/2, z, w, eave, d, i%2 ? 0xcfb393 : white, MASONRY);
    for (const side of sides) {
      const front = z+side*d/2;
      m.face([x-w/2,eave,front], [x+w/2,eave,front], [x,h,front], stone, MASONRY);
      m.beam([x,h,z], [x+side*(w/2+2),eave-1,z], d+4, 2.5, snow && i%2 ? white : roofs[i%3]);
      for (let j=5;j<eave;j+=8) {
        for (const dx of [-10,0,10]) m.box(x+dx, j, front, 4, 5, 1, i%2 && dx ? 0xfcb963 : dark, i%2 && dx ? LIGHT : GLASS);
      }
    }
    m.box(x+6,h-3,z+6,4,14,4,steel);
    m.box(x,5,z-Math.sign(z)*d/2,6,10,2,dark);
    m.beam([x,2,z], [x,2,0], 6, .6, stone);
  }
  for (const x of [-85,85]) {
    m.box(x, 17, 8, .8, 32, .8, steel);
    m.box(x, 33, 8, 3, 2, 3, 0xffce84, LIGHT);
  }
}

export function buildSite(site: Site) {
  const mesh = new Mesh(site);
  switch (site.kind) {
    case 'ruin':
    case 'foundry':
      industrialSite(mesh);
      break;
    case 'village':
      settlement(mesh);
      break;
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
