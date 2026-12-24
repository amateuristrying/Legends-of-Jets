// Same deterministic, infinite terrain on WebGL clients and in Crew.
import { labRoad, riverX, sites } from './regions.js';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);

function hash2D(ix, iz, seed) {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function noise2D(x, z, seed) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const sx = fade(x - ix);
  const sz = fade(z - iz);
  const a = hash2D(ix, iz, seed);
  const b = hash2D(ix + 1, iz, seed);
  const c = hash2D(ix, iz + 1, seed);
  const d = hash2D(ix + 1, iz + 1, seed);
  return mix(mix(a, b, sx), mix(c, d, sx), sz);
}

function fbm2D(x, z, octaves, lacunarity, gain, seed) {
  let sum = 0;
  let amp = 1;
  let normFactor = 0;
  let px = x;
  let pz = z;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2D(px, pz, seed + i * 131);
    normFactor += amp;
    const rx = (px * 0.8 + pz * 0.6) * lacunarity + 17.31;
    const rz = (-px * 0.6 + pz * 0.8) * lacunarity + 29.17;
    px = rx;
    pz = rz;
    amp *= gain;
  }
  return sum / normFactor;
}

function ridged2D(x, z, octaves, seed) {
  let sum = 0;
  let amp = 1;
  let normFactor = 0;
  let px = x;
  let pz = z;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(2 * noise2D(px, pz, seed + i * 197) - 1);
    sum += amp * n;
    normFactor += amp;
    const rx = (px * 0.8 - pz * 0.6) * 2.07 + 11.43;
    const rz = (px * 0.6 + pz * 0.8) * 2.07 + 23.89;
    px = rx;
    pz = rz;
    amp *= 0.5;
  }
  return sum / normFactor;
}

function naturalHeight(x, z, map) {
  const seed = 97 + map * 1009;
  const warpX = (fbm2D(x * 0.00034, z * 0.00034, 3, 2.04, 0.5, seed + 47) - 0.5) * 640;
  const warpZ = (fbm2D(x * 0.00034, z * 0.00034, 3, 2.04, 0.5, seed + 91) - 0.5) * 640;
  const wx = x + warpX;
  const wz = z + warpZ;

  const ridge = ridged2D(wx * 0.00125, wz * 0.00125, 3, seed + 153);
  const broad = fbm2D(x * 0.00042, z * 0.00042, 3, 2.02, 0.5, seed + 18);
  const roughness = fbm2D(wx * 0.0031, wz * 0.0031, 3, 2.1, 0.5, seed + 290);
  const chains = clamp((broad - 0.21) * 1.65 + 0.18, 0, 1);
  const peaks =
    Math.pow(ridge, 3.5) * (118 + 280 * fbm2D(x * 0.00082, z * 0.00082, 2, 2.03, 0.5, seed + 119)) * chains;

  if (map === 2) {
    // A continuous low channel with gravel banks, wooded foothills and rocky ridgelines.
    const river = Math.abs(x - riverX(z));
    const width = 78 + 47 * roughness + 52 * smooth(clamp(1 - Math.abs(z + 720) / 480, 0, 1));
    const bank = smooth(clamp((river - width) / 58, 0, 1));
    const rise = smooth(clamp((river - width - 15) / 580, 0, 1));
    return (
      4 +
      bank * (19 + 16 * roughness) +
      rise * (40 + broad * 96 + roughness * 57 + peaks * 1.24) +
      bank * peaks * 0.13
    );
  }

  if (map === 0) {
    const riverX = (fbm2D(z * 0.00031, x * 0.00011, 3, 2.03, 0.5, 401) - 0.5) * 1320;
    const canyonHalfW = 48 + fbm2D(x * 0.00062, z * 0.00062, 2, 2.05, 0.5, 503) * 112;
    const walls = smooth(clamp((Math.abs(x - riverX) - canyonHalfW - roughness * 24) / 118, 0, 1));

    const branchField = Math.abs(fbm2D(wx * 0.00047, wz * 0.00047, 3, 2.04, 0.5, 607) - 0.5) * 2;
    const branchWidth = 0.03 + fbm2D(x * 0.0009, z * 0.0009, 2, 2.0, 0.5, 709) * 0.08;
    const ravine = smooth(clamp((branchField - branchWidth) * 6.5, 0, 1));

    const rawElev = 44 + broad * 82 + peaks + roughness * 54;
    const plateauStep = 52;
    const plateauElev = Math.floor(rawElev / plateauStep) * plateauStep + 18;
    const plateauMask =
      smooth(clamp((fbm2D(x * 0.00054, z * 0.00054, 2, 2.0, 0.5, 811) - 0.36) * 3.4, 0, 1)) * 0.52;
    const sculpted = mix(rawElev, plateauElev, plateauMask);

    const ground = 8 + walls * sculpted * mix(0.24, 1, ravine);
    const distance = Math.hypot(x, z);
    const crossAxis = Math.min(Math.abs(x), Math.abs(z));
    const approach =
      (1 - smooth(clamp((crossAxis - 44) / 72, 0, 1))) * (1 - smooth(clamp((distance - 470) / 110, 0, 1)));
    const surroundings = smooth(clamp((distance - 280) / 160, 0, 1));
    return mix(30, ground, surroundings * (1 - approach));
  }

  const coast = clamp(
    (broad + 0.24 * (fbm2D(wx * 0.00092, wz * 0.00092, 2, 2.02, 0.5, seed + 76) - 0.5) - 0.37) * 5.3,
    0,
    1
  );
  const shelfRaw = 24 + peaks * 1.18 + ridge * 46 + roughness * 84;
  const icePlateau = Math.floor(shelfRaw / 58) * 58 + 24;
  const shelfMask =
    smooth(clamp((fbm2D(x * 0.00058, z * 0.00058, 2, 2.0, 0.5, seed + 412) - 0.4) * 3.2, 0, 1)) * 0.42;
  const baseIce = coast * mix(shelfRaw, icePlateau, shelfMask);

  const gDist = Math.hypot(x, z);
  const gCross = Math.min(Math.abs(x), Math.abs(z));
  const gApproach = (1 - smooth(clamp((gCross - 46) / 72, 0, 1))) * (1 - smooth(clamp((gDist - 450) / 105, 0, 1)));
  const gSurround = smooth(clamp((gDist - 265) / 150, 0, 1));
  return mix(24, baseIce, gSurround * (1 - gApproach));
}

export function mountain(x, z, map) {
  let y = naturalHeight(x, z, map);
  if (Math.abs(x) > 1150 || Math.abs(z) > 960) return y;
  for (const s of sites[map]) {
    if (s.kind === 'bridge') {
      // Cut the approaches at road height, leaving the channel open beneath.
      const dx = Math.abs(x - s.x),
        dz = Math.abs(z - s.z);
      if (dx > s.span / 2 + 125 || dz > 130) continue;
      const end = Math.abs(dx - s.span / 2);
      const grade = smooth(clamp((end - 18) / 100, 0, 1));
      const fade = smooth(clamp((dz - 20) / 108, 0, 1));
      const bed = dx < s.span / 2 ? Math.min(y, s.y - 14) : y;
      y = mix(mix(s.y - 2, bed, grade), y, fade);
    } else if (s.pad) {
      const distance = Math.hypot(x - s.x, z - s.z);
      if (distance < s.pad + 104) y = mix(s.y + 1, y, smooth(clamp((distance - s.pad) / 104, 0, 1)));
    }
  }
  if (map === 2) {
    const road = labRoad(x, z);
    if (road < 80) {
      const grade = smooth(clamp(Math.hypot(x - 292, z + 360) / 189, 0, 1));
      const blend = smooth(clamp((road - 21) / 59, 0, 1)) * smooth(clamp((x - 292) / 43, 0, 1));
      y = mix(mix(154, 125, grade), y, blend);
    }
  }
  return y;
}
