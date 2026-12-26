import { AIRCRAFT_WING_GEOMETRY, WING_Y_OFFSET, add, cross, norm, scale, sub } from './world';
import type { Vec3 } from './types';

// Local coordinates are shared with the contrail anchors (+X starboard, +Y up, +Z nose forward).
// Every vertex stores [px, py, pz, nx, ny, nz, finish] (stride 28 bytes / 7 floats).
export enum Finish {
  Skin = 0,
  Graphite = 1,
  Glass = 2,
  Intake = 3,
  Flange = 4,
  Hot = 5,
  Wing = 6,
  Fin = 7,
  Trim = 8,
  Light = 9,
  Exhaust = 10,
  Plume = 11,
  Tail = 12,
}

interface FuselageControl {
  z: number;
  halfW: number;
  topH: number;
  botH: number;
  centerY: number;
  nTop: number; // superellipse exponent for upper hull (higher = flatter/boxier, ~2 = oval)
  nBot: number; // superellipse exponent for lower hull
  chine: number; // lateral chine flare strength (0..1)
  chineY: number; // vertical shift of chine peak relative to centerY
  dorsalH: number; // integrated dorsal spine height
  dorsalW: number; // angular sharpness of dorsal spine
  humpX: number; // lateral offset fraction (0..1) for blended engine bay humps
  humpH: number; // height of twin/single blended engine humps
  humpW: number; // width of engine hump Gaussian
  bellyFlat: number; // belly flattening for lifting body
  canopySill: number; // subtle upper recess where canopy seats cleanly
  waistFlare: number; // side intake/LERX blended shoulder flare
  waistY: number; // vertical offset for side shoulder flare
}

interface AirframeBuild {
  data: Float32Array;
  plumeStart: number; // vertex index where Finish.Plume triangles begin
}

const buildCache = new Map<number, AirframeBuild>();

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0 || 1e-6)));
  return t * t * (3 - 2 * t);
};
const safeNorm = (v: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-8 ? [v[0] / l, v[1] / l, v[2] / l] : fallback;
};

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function sampleControls(controls: FuselageControl[], count: number): FuselageControl[] {
  const out: FuselageControl[] = [];
  const n = controls.length;
  const keys = Object.keys(controls[0]) as (keyof FuselageControl)[];
  // Parameterize uniformly along segment index with cosine bias near nose/tail for crisp detail
  const zMin = controls[0].z;
  const zMax = controls[n - 1].z;

  const evalAtZ = (z: number): FuselageControl => {
    if (z <= zMin) return { ...controls[0] };
    if (z >= zMax) return { ...controls[n - 1] };
    let idx = 0;
    while (idx < n - 2 && controls[idx + 1].z < z) idx++;
    const p1 = controls[idx];
    const p2 = controls[idx + 1];
    const p0 = controls[Math.max(0, idx - 1)];
    const p3 = controls[Math.min(n - 1, idx + 2)];
    const t = Math.max(0, Math.min(1, (z - p1.z) / Math.max(1e-5, p2.z - p1.z)));
    const s = {} as FuselageControl;
    for (const k of keys) {
      if (k === 'z') {
        s.z = z;
      } else {
        let v = catmullRom(p0[k], p1[k], p2[k], p3[k], t);
        // Guard against overshoot on positive shape parameters without flat-clamping curves
        const minLo = Math.min(p1[k], p2[k]);
        const maxHi = Math.max(p1[k], p2[k]);
        const margin = (maxHi - minLo) * 0.24;
        v = Math.max(minLo - margin, Math.min(maxHi + margin, v));
        if (k === 'halfW' || k === 'topH' || k === 'botH') v = Math.max(0.015, v);
        if (k === 'nTop' || k === 'nBot') v = Math.max(1.35, Math.min(3.2, v));
        if (k === 'dorsalH' || k === 'humpH' || k === 'chine' || k === 'canopySill' || k === 'waistFlare' || k === 'bellyFlat') {
          v = Math.max(0, v);
        }
        s[k] = v;
      }
    }
    return s;
  };

  for (let i = 0; i < count; i++) {
    const u = i / (count - 1);
    // Slight cosine clustering near nose and aft deck
    const mapped = 0.5 * (1 - Math.cos(Math.PI * u)) * 0.35 + u * 0.65;
    out.push(evalAtZ(lerp(zMin, zMax, mapped)));
  }
  // Pin exact end stations
  out[0] = { ...controls[0] };
  out[out.length - 1] = { ...controls[n - 1] };
  return out;
}

// Single-body sculpted lifting fuselage cross-section evaluator (theta = 0 at +X, pi/2 at +Y)
function evalFuselagePoint(s: FuselageControl, theta: number): Vec3 {
  const c = Math.cos(theta);
  const sn = Math.sin(theta);
  const exp = sn >= 0 ? s.nTop : s.nBot;
  const p = 2 / exp;

  // Superellipse base contour
  let u = Math.sign(c) * Math.pow(Math.max(1e-7, Math.abs(c)), p);
  let v = Math.sign(sn) * Math.pow(Math.max(1e-7, Math.abs(sn)), p);

  // Subtle flat lifting belly (smooth cosine blend prevents sharp lower corner crease)
  if (sn < 0 && s.bellyFlat > 0) {
    v = lerp(v, -Math.pow(Math.max(1e-7, Math.abs(sn)), 0.56), s.bellyFlat * 0.72 * smoothstep(0.05, 0.78, -sn));
  }

  let x = u * s.halfW;
  let y = s.centerY + v * (sn >= 0 ? s.topH : s.botH);

  // Smooth lateral stealth / supersonic chine flare (sculpted fillet, never a pinched knife ridge)
  if (s.chine > 0) {
    const sideMask = Math.pow(Math.abs(c), 3.4);
    const chineHeightWeight = Math.exp(-Math.pow((v - s.chineY) * 2.2, 2));
    x += Math.sign(c) * s.chine * 0.42 * sideMask * chineHeightWeight;
    y += s.chine * s.chineY * 0.25 * sideMask;
  }

  // Smooth side shoulder / blended nacelle intake flare
  if (s.waistFlare > 0) {
    const dy = (y - (s.centerY + s.waistY)) / Math.max(0.25, s.topH + s.botH) * 2.4;
    const shoulderMask = Math.pow(Math.abs(c), 2.1) * Math.exp(-dy * dy);
    x += Math.sign(c) * s.waistFlare * shoulderMask;
  }

  // Integrated dorsal spine ridge along upper centerline
  if (sn > 0 && s.dorsalH > 0) {
    const nx = x / Math.max(0.2, s.halfW);
    const ridge = Math.exp(-Math.pow(nx / Math.max(0.14, s.dorsalW), 2));
    y += s.dorsalH * ridge * smoothstep(0.05, 0.65, sn);
  }

  // Integrated twin or single engine bay humps (blended into one continuous manifold!)
  if (s.humpH > 0) {
    const w = Math.max(0.14, s.humpW);
    if (s.humpX < 0.02) {
      const d0 = Math.abs(x) / (Math.max(0.2, s.halfW) * w);
      const bulge = Math.exp(-d0 * d0 * 1.45);
      y += Math.sign(sn || 1) * s.humpH * bulge * Math.abs(sn) * 0.85;
    } else {
      const hx = s.humpX * s.halfW;
      const dL = (Math.abs(x) - hx) / (Math.max(0.2, s.halfW) * w);
      const bulge = Math.exp(-dL * dL * 1.5);
      // Slight sculpted central trough between twin engine humps on upper/lower decks
      y += Math.sign(sn || 1) * s.humpH * bulge * smoothstep(0.15, 0.72, Math.abs(sn));
    }
  }

  // Subtle upper canopy sill depression so bubble canopy seats cleanly with zero Z-fight
  if (sn > 0 && s.canopySill > 0) {
    const nx = Math.abs(x) / Math.max(0.2, s.halfW);
    const seat = Math.exp(-Math.pow(nx / 0.62, 2.6)) * smoothstep(0.35, 0.85, sn);
    y -= s.canopySill * seat;
  }

  return [x, y, s.z];
}

// Smooth cambered NACA-style airfoil profile (t = 0..1 around loop starting at trailing edge upper)
function airfoilPoint(u: number, camber: number, thick: number): [chordFrac: number, height: number] {
  // u in [0, 1): 0 -> TE upper, 0.5 -> LE, 1 -> TE lower
  const angle = u * Math.PI * 2;
  const x = 0.5 * (1 + Math.cos(angle)); // 1 at TE (u=0), 0 at LE (u=0.5), 1 at TE (u=1)
  const sign = Math.sin(angle) >= 0 ? 1 : -1;
  // NACA 4-digit thickness distribution (modified slightly sharper TE, smooth rounded LE)
  const sx = Math.sqrt(Math.max(0, x));
  const yt =
    5 *
    thick *
    (0.2969 * sx - 0.126 * x - 0.3516 * x * x + 0.2843 * x * x * x - 0.1015 * x * x * x * x);
  // Subtle camber line peaking at x = 0.4
  const p = 0.4;
  const yc =
    x < p
      ? (camber / (p * p)) * (2 * p * x - x * x)
      : (camber / ((1 - p) * (1 - p))) * (1 - 2 * p + 2 * p * x - x * x);
  // Keep trailing edge crisp (tiny non-zero gap to eliminate degenerate zero-area quads)
  const minGap = 0.004 * Math.max(0.25, thick);
  return [x, yc + sign * Math.max(minGap, yt)];
}

interface AirframeSpec {
  id: number;
  noseTipZ: number;
  noseTipY: number;
  hasPitot: boolean;
  controls: FuselageControl[];
  canopy: {
    zStart: number;
    zEnd: number;
    peakZ: number;
    maxW: number;
    maxH: number;
    baseY: number;
    frontTilt: number;
    rearSlope: number;
    frameless: boolean;
    hasBow: boolean;
    bowZ: number;
    windscreenZ: number;
  };
  engines: {
    count: 1 | 2;
    offsetX: number; // 0 for single engine
    offsetY: number;
    exitZ: number;
    nozzleLen: number;
    radius: number;
    stealthTrough: boolean;
    troughWidth?: number;
    troughHeight?: number;
  };
  intakes: {
    x: number;
    y: number;
    zFront: number;
    zBack: number;
    width: number;
    height: number;
    skew: number; // vertical cant / slant angle
    shape: 'round' | 'halfcone' | 'chinbox' | 'dorsal' | 'canted';
    lipThick: number;
    tunnelDepth: number;
  };
  wing: {
    rootX: number;
    rootY: number;
    rootThick: number;
    tipThick: number;
    camber: number;
    washout: number;
    dihedral: number;
    lerxFlare: number;
    hasTipMissile: boolean;
    tipRailLen: number;
    tipRailRadius: number;
  };
  lerx?: {
    rootX: number;
    tipX: number;
    y: number;
    zFront: number;
    zBack: number;
    tipFront: number;
    tipBack: number;
    thick: number;
  };
  tail?: {
    rootX: number;
    tipX: number;
    y: number;
    anhedral: number;
    rootLE: number;
    rootTE: number;
    tipLE: number;
    tipTE: number;
    rootThick: number;
    tipThick: number;
  };
  canards?: {
    rootX: number;
    tipX: number;
    y: number;
    dihedral: number;
    rootLE: number;
    rootTE: number;
    tipLE: number;
    tipTE: number;
    rootThick: number;
    tipThick: number;
  };
  fin: {
    twin: boolean;
    baseX: number;
    baseY: number;
    height: number;
    cant: number; // horizontal shift per unit height
    rootLE: number;
    rootTE: number;
    tipLE: number;
    tipTE: number;
    rootThick: number;
    tipThick: number;
    dorsalBlend?: boolean;
  };
}

function getSpec(type: number): AirframeSpec {
  const wGeo = AIRCRAFT_WING_GEOMETRY[type] ?? AIRCRAFT_WING_GEOMETRY[0];
  switch (type) {
    case 0: // Needle F-5: razor slender wasp-waisted twin-engine light interceptor
      return {
        id: 0,
        noseTipZ: 14.25,
        noseTipY: -0.44,
        hasPitot: true,
        controls: [
          { z: -10.35, halfW: 1.52, topH: 0.64, botH: 0.68, centerY: -0.18, nTop: 2.3, nBot: 2.4, chine: 0.12, chineY: 0.0, dorsalH: 0.22, dorsalW: 0.36, humpX: 0.64, humpH: 0.18, humpW: 0.42, bellyFlat: 0.2, canopySill: 0, waistFlare: 0.05, waistY: -0.12 },
          { z: -8.2, halfW: 1.72, topH: 0.78, botH: 0.76, centerY: -0.14, nTop: 2.25, nBot: 2.35, chine: 0.14, chineY: 0.0, dorsalH: 0.34, dorsalW: 0.34, humpX: 0.62, humpH: 0.24, humpW: 0.44, bellyFlat: 0.22, canopySill: 0, waistFlare: 0.14, waistY: -0.16 },
          { z: -4.8, halfW: 1.66, topH: 0.88, botH: 0.78, centerY: -0.06, nTop: 2.15, nBot: 2.25, chine: 0.18, chineY: 0.05, dorsalH: 0.46, dorsalW: 0.36, humpX: 0.56, humpH: 0.18, humpW: 0.48, bellyFlat: 0.25, canopySill: 0, waistFlare: 0.18, waistY: -0.16 }, // wasp waist (area-ruled)
          { z: -1.4, halfW: 1.78, topH: 0.96, botH: 0.8, centerY: -0.02, nTop: 2.15, nBot: 2.2, chine: 0.22, chineY: 0.08, dorsalH: 0.54, dorsalW: 0.42, humpX: 0.5, humpH: 0.1, humpW: 0.5, bellyFlat: 0.22, canopySill: 0.02, waistFlare: 0.26, waistY: -0.14 },
          { z: 1.8, halfW: 1.68, topH: 1.02, botH: 0.82, centerY: 0.02, nTop: 2.05, nBot: 2.15, chine: 0.26, chineY: 0.1, dorsalH: 0.44, dorsalW: 0.48, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.18, canopySill: 0.14, waistFlare: 0.32, waistY: -0.18 },
          { z: 4.5, halfW: 1.24, topH: 1.0, botH: 0.84, centerY: 0.02, nTop: 1.98, nBot: 2.05, chine: 0.2, chineY: 0.1, dorsalH: 0.12, dorsalW: 0.55, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.12, canopySill: 0.22, waistFlare: 0.1, waistY: -0.14 },
          { z: 7.4, halfW: 0.96, topH: 0.92, botH: 0.78, centerY: -0.02, nTop: 1.95, nBot: 1.98, chine: 0.14, chineY: 0.05, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.08, canopySill: 0.16, waistFlare: 0, waistY: 0 },
          { z: 10.6, halfW: 0.66, topH: 0.64, botH: 0.56, centerY: -0.14, nTop: 1.9, nBot: 1.9, chine: 0.08, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.04, canopySill: 0, waistFlare: 0, waistY: 0 },
          { z: 12.8, halfW: 0.32, topH: 0.32, botH: 0.3, centerY: -0.3, nTop: 1.9, nBot: 1.9, chine: 0.03, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0, canopySill: 0, waistFlare: 0, waistY: 0 },
          { z: 14.25, halfW: 0.035, topH: 0.035, botH: 0.035, centerY: -0.44, nTop: 2, nBot: 2, chine: 0, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0, canopySill: 0, waistFlare: 0, waistY: 0 },
        ],
        canopy: { zStart: 2.2, zEnd: 8.65, peakZ: 5.55, maxW: 0.78, maxH: 0.88, baseY: 0.66, frontTilt: 0.55, rearSlope: 0.9, frameless: false, hasBow: true, bowZ: 6.45, windscreenZ: 7.4 },
        engines: { count: 2, offsetX: 0.86, offsetY: -0.18, exitZ: -10.35, nozzleLen: 1.15, radius: 0.64, stealthTrough: false },
        intakes: { x: 1.38, y: -0.22, zFront: 2.55, zBack: -3.4, width: 0.56, height: 0.56, skew: 0.05, shape: 'round', lipThick: 0.09, tunnelDepth: 2.6 },
        wing: { rootX: 1.35, rootY: WING_Y_OFFSET, rootThick: 0.1, tipThick: 0.06, camber: 0.018, washout: 0.015, dihedral: 0.0, lerxFlare: 0.14, hasTipMissile: true, tipRailLen: 3.1, tipRailRadius: 0.14 },
        lerx: { rootX: 0.95, tipX: 2.35, y: 0.02, zFront: 5.8, zBack: 0.2, tipFront: 1.3, tipBack: -1.4, thick: 0.1 },
        tail: { rootX: 1.3, tipX: wGeo.span * 0.57, y: -0.18, anhedral: -0.055, rootLE: -6.1, rootTE: -9.8, tipLE: -8.6, tipTE: -10.55, rootThick: 0.075, tipThick: 0.045 },
        fin: { twin: false, baseX: 0, baseY: 0.78, height: 4.35, cant: 0, rootLE: -2.4, rootTE: -9.85, tipLE: -7.55, tipTE: -9.55, rootThick: 0.08, tipThick: 0.045, dorsalBlend: true },
      };

    case 1: // Mirage M-III: French tailless delta interceptor with iconic half-cone inlets
      return {
        id: 1,
        noseTipZ: 14.3,
        noseTipY: -0.4,
        hasPitot: true,
        controls: [
          { z: -10.1, halfW: 1.18, topH: 0.94, botH: 0.92, centerY: -0.1, nTop: 2.1, nBot: 2.1, chine: 0.06, chineY: 0, dorsalH: 0.28, dorsalW: 0.28, humpX: 0, humpH: 0.14, humpW: 0.65, bellyFlat: 0.15, canopySill: 0, waistFlare: 0, waistY: 0 },
          { z: -7.5, halfW: 1.64, topH: 1.06, botH: 0.98, centerY: -0.08, nTop: 2.15, nBot: 2.25, chine: 0.18, chineY: -0.14, dorsalH: 0.52, dorsalW: 0.3, humpX: 0, humpH: 0.16, humpW: 0.6, bellyFlat: 0.28, canopySill: 0, waistFlare: 0.18, waistY: -0.18 },
          { z: -4.0, halfW: 1.98, topH: 1.14, botH: 1.02, centerY: -0.06, nTop: 2.1, nBot: 2.3, chine: 0.24, chineY: -0.18, dorsalH: 0.64, dorsalW: 0.34, humpX: 0, humpH: 0.14, humpW: 0.58, bellyFlat: 0.32, canopySill: 0, waistFlare: 0.34, waistY: -0.2 },
          { z: 0.2, halfW: 1.95, topH: 1.15, botH: 1.02, centerY: -0.04, nTop: 2.05, nBot: 2.25, chine: 0.2, chineY: -0.14, dorsalH: 0.68, dorsalW: 0.38, humpX: 0, humpH: 0.06, humpW: 0.58, bellyFlat: 0.26, canopySill: 0.04, waistFlare: 0.36, waistY: -0.18 },
          { z: 3.4, halfW: 1.54, topH: 1.08, botH: 0.96, centerY: -0.04, nTop: 2.0, nBot: 2.12, chine: 0.12, chineY: -0.05, dorsalH: 0.42, dorsalW: 0.46, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.16, canopySill: 0.16, waistFlare: 0.2, waistY: -0.16 },
          { z: 6.8, halfW: 1.14, topH: 0.98, botH: 0.88, centerY: -0.04, nTop: 1.96, nBot: 2.0, chine: 0.08, chineY: 0, dorsalH: 0.06, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.08, canopySill: 0.18, waistFlare: 0, waistY: 0 },
          { z: 10.4, halfW: 0.78, topH: 0.76, botH: 0.7, centerY: -0.14, nTop: 1.92, nBot: 1.95, chine: 0.04, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.04, canopySill: 0, waistFlare: 0, waistY: 0 },
          { z: 12.6, halfW: 0.42, topH: 0.41, botH: 0.39, centerY: -0.28, nTop: 1.9, nBot: 1.9, chine: 0, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0, canopySill: 0, waistFlare: 0, waistY: 0 },
          { z: 14.3, halfW: 0.036, topH: 0.036, botH: 0.036, centerY: -0.4, nTop: 2, nBot: 2, chine: 0, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0, canopySill: 0, waistFlare: 0, waistY: 0 },
        ],
        canopy: { zStart: 2.3, zEnd: 8.8, peakZ: 5.7, maxW: 0.86, maxH: 0.94, baseY: 0.68, frontTilt: 0.5, rearSlope: 0.9, frameless: false, hasBow: true, bowZ: 6.5, windscreenZ: 7.45 },
        engines: { count: 1, offsetX: 0, offsetY: -0.1, exitZ: -10.1, nozzleLen: 1.35, radius: 0.98, stealthTrough: false },
        intakes: { x: 1.62, y: -0.2, zFront: 2.75, zBack: -4.2, width: 0.66, height: 0.72, skew: 0.0, shape: 'halfcone', lipThick: 0.1, tunnelDepth: 3.1 },
        wing: { rootX: 1.35, rootY: WING_Y_OFFSET, rootThick: 0.088, tipThick: 0.055, camber: 0.015, washout: 0.01, dihedral: -0.01, lerxFlare: 0.18, hasTipMissile: true, tipRailLen: 2.8, tipRailRadius: 0.15 },
        fin: { twin: false, baseX: 0, baseY: 0.82, height: 4.55, cant: 0, rootLE: -1.6, rootTE: -9.85, tipLE: -7.5, tipTE: -9.75, rootThick: 0.082, tipThick: 0.042, dorsalBlend: true },
      };

    case 2: // Spectre SU-27: wide blended-wing-body air superiority fighter with twin stinger tail
      return {
        id: 2,
        noseTipZ: 14.4,
        noseTipY: -0.52,
        hasPitot: true,
        controls: [
          // Tapered central tail boom ("stinger") flanking twin engine humps
          { z: -10.45, halfW: 2.85, topH: 0.62, botH: 0.66, centerY: -0.16, nTop: 2.3, nBot: 2.3, chine: 0.25, chineY: 0.08, dorsalH: 0.22, dorsalW: 0.22, humpX: 0.68, humpH: 0.42, humpW: 0.32, bellyFlat: 0.34, canopySill: 0, waistFlare: 0.0, waistY: -0.08 },
          { z: -8.6, halfW: 3.05, topH: 0.74, botH: 0.74, centerY: -0.12, nTop: 2.35, nBot: 2.3, chine: 0.32, chineY: 0.1, dorsalH: 0.36, dorsalW: 0.26, humpX: 0.66, humpH: 0.48, humpW: 0.34, bellyFlat: 0.38, canopySill: 0, waistFlare: 0.12, waistY: -0.08 },
          { z: -5.2, halfW: 3.25, topH: 0.92, botH: 0.84, centerY: -0.06, nTop: 2.32, nBot: 2.28, chine: 0.42, chineY: 0.14, dorsalH: 0.56, dorsalW: 0.3, humpX: 0.62, humpH: 0.44, humpW: 0.36, bellyFlat: 0.4, canopySill: 0, waistFlare: 0.28, waistY: -0.06 },
          { z: -1.0, halfW: 3.18, topH: 1.02, botH: 0.86, centerY: -0.02, nTop: 2.28, nBot: 2.24, chine: 0.52, chineY: 0.18, dorsalH: 0.66, dorsalW: 0.36, humpX: 0.58, humpH: 0.32, humpW: 0.4, bellyFlat: 0.38, canopySill: 0.04, waistFlare: 0.38, waistY: -0.04 },
          { z: 2.4, halfW: 2.48, topH: 1.06, botH: 0.86, centerY: 0.02, nTop: 2.25, nBot: 2.2, chine: 0.46, chineY: 0.22, dorsalH: 0.52, dorsalW: 0.42, humpX: 0.52, humpH: 0.12, humpW: 0.42, bellyFlat: 0.34, canopySill: 0.18, waistFlare: 0.34, waistY: 0.0 },
          { z: 5.4, halfW: 1.62, topH: 1.04, botH: 0.86, centerY: 0.04, nTop: 2.1, nBot: 2.05, chine: 0.32, chineY: 0.2, dorsalH: 0.16, dorsalW: 0.48, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.18, canopySill: 0.26, waistFlare: 0.16, waistY: 0.06 },
          { z: 8.2, halfW: 1.12, topH: 0.94, botH: 0.82, centerY: -0.06, nTop: 2.0, nBot: 2.0, chine: 0.16, chineY: 0.1, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.08, canopySill: 0.16, waistFlare: 0, waistY: 0 },
          { z: 10.9, halfW: 0.78, topH: 0.7, botH: 0.64, centerY: -0.22, nTop: 1.94, nBot: 1.94, chine: 0.06, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.03, canopySill: 0, waistFlare: 0, waistY: 0 },
          { z: 12.9, halfW: 0.4, topH: 0.38, botH: 0.36, centerY: -0.38, nTop: 1.9, nBot: 1.9, chine: 0, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0, canopySill: 0, waistFlare: 0, waistY: 0 },
          { z: 14.4, halfW: 0.038, topH: 0.038, botH: 0.038, centerY: -0.52, nTop: 2, nBot: 2, chine: 0, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0, canopySill: 0, waistFlare: 0, waistY: 0 },
        ],
        canopy: { zStart: 2.0, zEnd: 9.0, peakZ: 5.7, maxW: 0.94, maxH: 1.12, baseY: 0.74, frontTilt: 0.55, rearSlope: 0.82, frameless: false, hasBow: true, bowZ: 6.45, windscreenZ: 7.6 },
        engines: { count: 2, offsetX: 1.92, offsetY: -0.18, exitZ: -10.35, nozzleLen: 1.38, radius: 0.88, stealthTrough: false },
        intakes: { x: 1.92, y: -0.78, zFront: 2.65, zBack: -4.8, width: 0.86, height: 0.62, skew: 0.04, shape: 'chinbox', lipThick: 0.1, tunnelDepth: 3.3 },
        wing: { rootX: 2.7, rootY: WING_Y_OFFSET, rootThick: 0.095, tipThick: 0.055, camber: 0.02, washout: 0.018, dihedral: -0.02, lerxFlare: 0.2, hasTipMissile: true, tipRailLen: 3.35, tipRailRadius: 0.16 },
        lerx: { rootX: 1.25, tipX: 3.2, y: 0.14, zFront: 6.8, zBack: 0.6, tipFront: 2.6, tipBack: -1.4, thick: 0.14 },
        tail: { rootX: 2.55, tipX: wGeo.span * 0.58, y: -0.2, anhedral: -0.045, rootLE: -5.4, rootTE: -10.1, tipLE: -8.3, tipTE: -10.65, rootThick: 0.075, tipThick: 0.042 },
        fin: { twin: true, baseX: 2.02, baseY: 0.52, height: 4.35, cant: 0.12, rootLE: -3.2, rootTE: -9.85, tipLE: -7.15, tipTE: -9.45, rootThick: 0.08, tipThick: 0.042 },
      };

    case 3: // Wraith YF-23: ultra-sleek stealth diamond lifting body + pelican V-tails + recessed troughs
      return {
        id: 3,
        noseTipZ: 14.35,
        noseTipY: -0.24,
        hasPitot: false,
        controls: [
          // Wide sleek sculpted stealth aft deck for shrouded exhaust troughs (smoothly crowned, no flat box slab)
          { z: -10.25, halfW: 3.05, topH: 0.44, botH: 0.44, centerY: -0.02, nTop: 2.58, nBot: 2.48, chine: 0.68, chineY: -0.1, dorsalH: 0.1, dorsalW: 0.48, humpX: 0.56, humpH: 0.18, humpW: 0.38, bellyFlat: 0.48, canopySill: 0, waistFlare: 0.15, waistY: -0.06 },
          { z: -7.8, halfW: 3.42, topH: 0.66, botH: 0.56, centerY: -0.02, nTop: 2.48, nBot: 2.42, chine: 0.8, chineY: -0.1, dorsalH: 0.18, dorsalW: 0.46, humpX: 0.55, humpH: 0.32, humpW: 0.4, bellyFlat: 0.52, canopySill: 0, waistFlare: 0.25, waistY: -0.06 },
          { z: -3.8, halfW: 3.56, topH: 0.82, botH: 0.62, centerY: 0.0, nTop: 2.4, nBot: 2.42, chine: 0.88, chineY: -0.12, dorsalH: 0.28, dorsalW: 0.48, humpX: 0.52, humpH: 0.38, humpW: 0.4, bellyFlat: 0.54, canopySill: 0, waistFlare: 0.35, waistY: -0.04 },
          { z: 0.6, halfW: 3.25, topH: 0.88, botH: 0.64, centerY: 0.0, nTop: 2.34, nBot: 2.38, chine: 0.9, chineY: -0.12, dorsalH: 0.36, dorsalW: 0.5, humpX: 0.52, humpH: 0.26, humpW: 0.42, bellyFlat: 0.5, canopySill: 0.06, waistFlare: 0.32, waistY: -0.04 },
          { z: 4.2, halfW: 2.52, topH: 0.84, botH: 0.62, centerY: 0.0, nTop: 2.28, nBot: 2.32, chine: 0.88, chineY: -0.1, dorsalH: 0.24, dorsalW: 0.5, humpX: 0.45, humpH: 0.08, humpW: 0.44, bellyFlat: 0.44, canopySill: 0.22, waistFlare: 0.14, waistY: 0.0 },
          { z: 7.4, halfW: 1.72, topH: 0.76, botH: 0.54, centerY: -0.02, nTop: 2.25, nBot: 2.28, chine: 0.8, chineY: -0.08, dorsalH: 0.04, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.36, canopySill: 0.24, waistFlare: 0, waistY: 0 },
          { z: 10.6, halfW: 1.06, topH: 0.52, botH: 0.4, centerY: -0.1, nTop: 2.24, nBot: 2.24, chine: 0.6, chineY: -0.06, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.24, canopySill: 0, waistFlare: 0, waistY: 0 },
          { z: 12.8, halfW: 0.52, topH: 0.26, botH: 0.22, centerY: -0.18, nTop: 2.22, nBot: 2.22, chine: 0.28, chineY: -0.04, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.12, canopySill: 0, waistFlare: 0, waistY: 0 },
          { z: 14.35, halfW: 0.045, topH: 0.028, botH: 0.028, centerY: -0.24, nTop: 2.1, nBot: 2.1, chine: 0, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0, canopySill: 0, waistFlare: 0, waistY: 0 },
        ],
        canopy: { zStart: 2.6, zEnd: 9.25, peakZ: 6.1, maxW: 0.88, maxH: 0.84, baseY: 0.62, frontTilt: 0.45, rearSlope: 0.85, frameless: true, hasBow: false, bowZ: 0, windscreenZ: 0 },
        engines: { count: 2, offsetX: 1.72, offsetY: 0.12, exitZ: -10.2, nozzleLen: 0.9, radius: 0.72, stealthTrough: true, troughWidth: 1.02, troughHeight: 0.34 },
        intakes: { x: 1.98, y: 0.18, zFront: 3.15, zBack: -3.2, width: 0.96, height: 0.44, skew: -0.18, shape: 'dorsal', lipThick: 0.08, tunnelDepth: 2.9 },
        wing: { rootX: 2.9, rootY: WING_Y_OFFSET, rootThick: 0.072, tipThick: 0.042, camber: 0.012, washout: 0.01, dihedral: 0.01, lerxFlare: 0.22, hasTipMissile: false, tipRailLen: 2.4, tipRailRadius: 0.11 },
        // Iconic oversized canted V-tails (pelican tails) smoothly filleted into the aft deck
        fin: { twin: true, baseX: 2.2, baseY: 0.3, height: 3.5, cant: 1.05, rootLE: -4.8, rootTE: -10.25, tipLE: -8.35, tipTE: -10.45, rootThick: 0.068, tipThick: 0.036 },
      };

    default: // 4: Valkyrie XV-9: forward-swept futuristic blended-wing-body ace experimental
      return {
        id: 4,
        noseTipZ: 14.65,
        noseTipY: -0.34,
        hasPitot: true,
        controls: [
          { z: -10.5, halfW: 2.95, topH: 0.62, botH: 0.66, centerY: -0.14, nTop: 2.4, nBot: 2.34, chine: 0.36, chineY: 0.08, dorsalH: 0.3, dorsalW: 0.28, humpX: 0.65, humpH: 0.42, humpW: 0.36, bellyFlat: 0.36, canopySill: 0, waistFlare: 0.14, waistY: -0.06 },
          { z: -7.8, halfW: 3.35, topH: 0.82, botH: 0.78, centerY: -0.1, nTop: 2.42, nBot: 2.32, chine: 0.44, chineY: 0.12, dorsalH: 0.48, dorsalW: 0.32, humpX: 0.64, humpH: 0.46, humpW: 0.38, bellyFlat: 0.38, canopySill: 0, waistFlare: 0.28, waistY: -0.08 },
          { z: -3.6, halfW: 3.58, topH: 0.96, botH: 0.84, centerY: -0.04, nTop: 2.36, nBot: 2.3, chine: 0.52, chineY: 0.14, dorsalH: 0.62, dorsalW: 0.36, humpX: 0.6, humpH: 0.4, humpW: 0.4, bellyFlat: 0.42, canopySill: 0, waistFlare: 0.42, waistY: -0.06 },
          { z: 0.6, halfW: 3.15, topH: 1.0, botH: 0.84, centerY: -0.02, nTop: 2.3, nBot: 2.26, chine: 0.58, chineY: 0.16, dorsalH: 0.58, dorsalW: 0.42, humpX: 0.54, humpH: 0.22, humpW: 0.44, bellyFlat: 0.36, canopySill: 0.08, waistFlare: 0.4, waistY: -0.08 },
          { z: 3.8, halfW: 2.28, topH: 0.98, botH: 0.8, centerY: 0.02, nTop: 2.35, nBot: 2.3, chine: 0.54, chineY: 0.18, dorsalH: 0.36, dorsalW: 0.46, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.32, canopySill: 0.2, waistFlare: 0.24, waistY: -0.04 },
          { z: 7.2, halfW: 1.48, topH: 0.92, botH: 0.72, centerY: -0.02, nTop: 2.25, nBot: 2.2, chine: 0.4, chineY: 0.12, dorsalH: 0.08, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.18, canopySill: 0.22, waistFlare: 0.08, waistY: 0 },
          { z: 10.6, halfW: 0.92, topH: 0.64, botH: 0.54, centerY: -0.14, nTop: 2.25, nBot: 2.2, chine: 0.24, chineY: 0.05, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0.1, canopySill: 0, waistFlare: 0, waistY: 0 },
          { z: 12.9, halfW: 0.42, topH: 0.32, botH: 0.28, centerY: -0.26, nTop: 2.2, nBot: 2.15, chine: 0.08, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0, canopySill: 0, waistFlare: 0, waistY: 0 },
          { z: 14.65, halfW: 0.032, topH: 0.028, botH: 0.028, centerY: -0.34, nTop: 2.1, nBot: 2.1, chine: 0, chineY: 0, dorsalH: 0, dorsalW: 0.5, humpX: 0, humpH: 0, humpW: 0.5, bellyFlat: 0, canopySill: 0, waistFlare: 0, waistY: 0 },
        ],
        canopy: { zStart: 2.2, zEnd: 9.25, peakZ: 5.95, maxW: 0.92, maxH: 1.04, baseY: 0.72, frontTilt: 0.55, rearSlope: 0.84, frameless: false, hasBow: true, bowZ: 6.7, windscreenZ: 7.75 },
        engines: { count: 2, offsetX: 1.88, offsetY: -0.16, exitZ: -10.45, nozzleLen: 1.38, radius: 0.86, stealthTrough: false },
        intakes: { x: 2.15, y: -0.24, zFront: 2.85, zBack: -4.2, width: 0.84, height: 0.62, skew: 0.16, shape: 'canted', lipThick: 0.095, tunnelDepth: 3.1 },
        wing: { rootX: 2.75, rootY: WING_Y_OFFSET, rootThick: 0.09, tipThick: 0.048, camber: 0.022, washout: 0.015, dihedral: 0.02, lerxFlare: 0.24, hasTipMissile: true, tipRailLen: 3.4, tipRailRadius: 0.15 },
        canards: { rootX: 1.45, tipX: 4.55, y: 0.24, dihedral: 0.04, rootLE: 7.6, rootTE: 4.2, tipLE: 4.9, tipTE: 3.4, rootThick: 0.078, tipThick: 0.042 },
        tail: { rootX: 2.6, tipX: wGeo.span * 0.56, y: -0.2, anhedral: -0.04, rootLE: -6.0, rootTE: -10.2, tipLE: -8.8, tipTE: -10.8, rootThick: 0.072, tipThick: 0.04 },
        fin: { twin: true, baseX: 2.12, baseY: 0.52, height: 4.25, cant: 0.34, rootLE: -3.2, rootTE: -9.85, tipLE: -7.15, tipTE: -9.35, rootThick: 0.076, tipThick: 0.04 },
      };
  }
}

function buildAirframe(type: number): AirframeBuild {
  const spec = getSpec(type);
  const wGeo = AIRCRAFT_WING_GEOMETRY[type] ?? AIRCRAFT_WING_GEOMETRY[0];
  const vertices: number[] = [];

  const put = (v: Vec3, n: Vec3, m: Finish) => {
    vertices.push(v[0], v[1], v[2], n[0], n[1], n[2], m);
  };

  // Emit a single triangle with mathematically verified outward winding against outwardRef
  const emitTri = (a: Vec3, b: Vec3, c: Vec3, na: Vec3, nb: Vec3, nc: Vec3, m: Finish, outwardRef?: Vec3) => {
    const ab = sub(b, a);
    const ac = sub(c, a);
    const gn = cross(ab, ac);
    const area2 = Math.hypot(gn[0], gn[1], gn[2]);
    if (area2 < 1e-6) return;
    const avgN = safeNorm(add(add(na, nb), nc), gn);
    const ref = outwardRef ?? avgN;
    const flipped = dot(gn, ref) < 0;
    const triGn = flipped ? scale(gn, -1) : gn;
    // Keep vertex normals aligned with the emitted face orientation on ultra-thin seams/tips
    const fixN = (vn: Vec3): Vec3 => (dot(vn, triGn) < 0 ? safeNorm(add(vn, safeNorm(triGn, vn)), safeNorm(triGn, vn)) : vn);
    const fa = fixN(na), fb = fixN(nb), fc = fixN(nc);
    if (flipped) {
      put(a, fa, m);
      put(c, fc, m);
      put(b, fb, m);
    } else {
      put(a, fa, m);
      put(b, fb, m);
      put(c, fc, m);
    }
  };

  // Emit a quad split into 2 triangles with smooth per-vertex normals and guaranteed outward winding
  const emitQuad = (
    a: Vec3, b: Vec3, c: Vec3, d: Vec3,
    na: Vec3, nb: Vec3, nc: Vec3, nd: Vec3,
    m: Finish,
    outwardRef?: Vec3
  ) => {
    const nAvg = outwardRef ?? safeNorm(add(add(na, nb), add(nc, nd)));
    emitTri(a, b, c, na, nb, nc, m, nAvg);
    emitTri(a, c, d, na, nc, nd, m, nAvg);
  };

  // Helper: loft a closed ring grid [station][angle] with smooth averaged normals & optional end caps
  const emitClosedLoft = (
    grid: Vec3[][],
    m: Finish,
    opts?: { capStart?: boolean; capEnd?: boolean; capStartMat?: Finish; capEndMat?: Finish; flipNormals?: boolean }
  ) => {
    const rows = grid.length;
    const cols = grid[0].length;
    const normals: Vec3[][] = Array.from({ length: rows }, () => new Array<Vec3>(cols));
    const sign = opts?.flipNormals ? -1 : 1;

    for (let r = 0; r < rows; r++) {
      for (let k = 0; k < cols; k++) {
        const pPrevK = grid[r][(k - 1 + cols) % cols];
        const pNextK = grid[r][(k + 1) % cols];
        const pPrevR = grid[Math.max(0, r - 1)][k];
        const pNextR = grid[Math.min(rows - 1, r + 1)][k];
        const dTheta = sub(pNextK, pPrevK);
        const dZ = sub(pNextR, pPrevR);
        let n = cross(dTheta, dZ);
        if (Math.hypot(n[0], n[1], n[2]) < 1e-7) {
          // Fallback near collapsed poles: radial vector from ring center
          n = sub(grid[r][k], ringCenter(grid[r]));
        }
        normals[r][k] = scale(safeNorm(n, [0, 1, 0]), sign);
      }
    }

    for (let r = 0; r < rows - 1; r++) {
      for (let k = 0; k < cols; k++) {
        const kn = (k + 1) % cols;
        emitQuad(
          grid[r][k], grid[r][kn], grid[r + 1][kn], grid[r + 1][k],
          normals[r][k], normals[r][kn], normals[r + 1][kn], normals[r + 1][k],
          m
        );
      }
    }

    if (opts?.capStart) {
      const center = ringCenter(grid[0]);
      const dir = safeNorm(sub(center, ringCenter(grid[1])), [0, 0, -1]);
      const capNormal = scale(dir, sign);
      const capMat = opts.capStartMat ?? m;
      for (let k = 0; k < cols; k++) {
        const kn = (k + 1) % cols;
        emitTri(center, grid[0][kn], grid[0][k], capNormal, capNormal, capNormal, capMat, capNormal);
      }
    }
    if (opts?.capEnd) {
      const last = rows - 1;
      const center = ringCenter(grid[last]);
      const dir = safeNorm(sub(center, ringCenter(grid[last - 1])), [0, 0, 1]);
      const capNormal = scale(dir, sign);
      const capMat = opts.capEndMat ?? m;
      for (let k = 0; k < cols; k++) {
        const kn = (k + 1) % cols;
        emitTri(center, grid[last][k], grid[last][kn], capNormal, capNormal, capNormal, capMat, capNormal);
      }
    }
  };

  const ringCenter = (ring: Vec3[]): Vec3 => {
    let sx = 0, sy = 0, sz = 0;
    for (const p of ring) {
      sx += p[0]; sy += p[1]; sz += p[2];
    }
    const inv = 1 / ring.length;
    return [sx * inv, sy * inv, sz * inv];
  };

  // ============================================================
  // 1. UNIFIED SINGLE-BODY SCULPTED FUSELAGE (smooth Catmull-Rom)
  // ============================================================
  const fStations = sampleControls(spec.controls, 48);
  const fSegs = 64;
  const fGrid: Vec3[][] = [];
  for (const s of fStations) {
    const ring: Vec3[] = [];
    for (let k = 0; k < fSegs; k++) {
      ring.push(evalFuselagePoint(s, (k * Math.PI * 2) / fSegs));
    }
    fGrid.push(ring);
  }
  emitClosedLoft(fGrid, Finish.Skin, {
    capStart: true,
    capStartMat: Finish.Graphite,
    capEnd: true,
    capEndMat: Finish.Graphite,
  });

  // Subtle nose pitot boom for classic & experimental jets
  if (spec.hasPitot) {
    const pGrid: Vec3[][] = [];
    const pSegs = 12;
    const pRows: [number, number][] = [
      [spec.noseTipZ - 0.12, 0.052],
      [spec.noseTipZ + 0.18, 0.036],
      [spec.noseTipZ + 0.85, 0.014],
    ];
    for (const [z, r] of pRows) {
      const ring: Vec3[] = [];
      for (let k = 0; k < pSegs; k++) {
        const a = (k * Math.PI * 2) / pSegs;
        ring.push([Math.cos(a) * r, spec.noseTipY + Math.sin(a) * r, z]);
      }
      pGrid.push(ring);
    }
    emitClosedLoft(pGrid, Finish.Flange, { capEnd: true });
  }

  // ============================================================
  // 2. BUBBLE CANOPY + COCKPIT TUB + FRAME BOW
  // ============================================================
  {
    const c = spec.canopy;
    const cRows = 20;
    const cSegs = 36;
    const cGrid: Vec3[][] = [];
    for (let i = 0; i < cRows; i++) {
      const u = i / (cRows - 1); // 0 = rear, 1 = front
      const z = lerp(c.zStart, c.zEnd, u);
      const t = (z - c.zStart) / (c.zEnd - c.zStart); // 0..1
      const peakT = (c.peakZ - c.zStart) / (c.zEnd - c.zStart);
      // Asymmetric teardrop profile: rounder windscreen front, sleek tapering aft spine blend
      const profile =
        t < peakT
          ? Math.pow(Math.sin(((t / peakT) * Math.PI) / 2), c.rearSlope)
          : Math.pow(Math.cos((((t - peakT) / (1 - peakT)) * Math.PI) / 2), c.frontTilt);
      const w = Math.max(0.05, c.maxW * Math.pow(profile, 0.72));
      const h = Math.max(0.035, c.maxH * profile);
      const baseDrop = (1 - t) * 0.06;
      const ring: Vec3[] = [];
      for (let k = 0; k < cSegs; k++) {
        const th = (k * Math.PI * 2) / cSegs;
        const cx = Math.cos(th);
        const sy = Math.sin(th);
        // Smoothly blended lower skirt so glass curves organically into fuselage sill with zero crease
        const skirt = lerp(0.32, 1.0, smoothstep(-0.42, 0.22, sy));
        const y = c.baseY - baseDrop + sy * h * skirt;
        ring.push([cx * w, y, z]);
      }
      cGrid.push(ring);
    }
    emitClosedLoft(cGrid, Finish.Glass, { capStart: true, capEnd: true });

    // Subtle dark recessed cockpit tub + ejection seat headrest silhouette inside canopy
    const seatZ = c.peakZ - 0.55;
    const sGrid: Vec3[][] = [];
    for (const [z, w, h, y] of [
      [seatZ - 0.45, 0.24, 0.48, c.baseY + 0.14],
      [seatZ - 0.2, 0.28, 0.58, c.baseY + 0.2],
      [seatZ + 0.15, 0.26, 0.42, c.baseY + 0.12],
      [seatZ + 1.35, 0.34, 0.22, c.baseY + 0.08],
    ] as [number, number, number, number][]) {
      const ring: Vec3[] = [];
      for (let k = 0; k < 12; k++) {
        const a = (k * Math.PI * 2) / 12;
        ring.push([Math.cos(a) * w, y + Math.sin(a) * h * (Math.sin(a) < 0 ? 0.25 : 1), z]);
      }
      sGrid.push(ring);
    }
    emitClosedLoft(sGrid, Finish.Graphite, { capStart: true, capEnd: true });

    // Sleek low-profile contoured windscreen bow (omitted for frameless stealth YF-23)
    if (c.hasBow) {
      const archZ = c.windscreenZ;
      const peakT = (c.peakZ - c.zStart) / (c.zEnd - c.zStart);
      const bowSegs = 32;
      const bowSlices: [number, number][] = [
        [-0.048, -0.008],
        [-0.022, 0.006],
        [0.0, 0.009],
        [0.022, 0.006],
        [0.048, -0.008],
      ];
      const bGrid: Vec3[][] = bowSlices.map(([dz, lift]) => {
        const z = archZ + dz;
        const t = Math.max(0.02, Math.min(0.98, (z - c.zStart) / (c.zEnd - c.zStart)));
        const profile =
          t < peakT
            ? Math.pow(Math.sin(((t / peakT) * Math.PI) / 2), c.rearSlope)
            : Math.pow(Math.cos((((t - peakT) / (1 - peakT)) * Math.PI) / 2), c.frontTilt);
        const w = c.maxW * Math.pow(profile, 0.72) + lift;
        const h = c.maxH * profile + lift;
        const baseY = c.baseY - (1 - t) * 0.06;
        const ring: Vec3[] = [];
        for (let k = 0; k < bowSegs; k++) {
          const th = (k * Math.PI * 2) / bowSegs;
          const sy = Math.sin(th);
          const skirt = lerp(0.18, 1.0, smoothstep(-0.35, 0.25, sy));
          ring.push([Math.cos(th) * w, baseY + sy * h * skirt, z - sy * 0.14]);
        }
        return ring;
      });
      emitClosedLoft(bGrid, Finish.Trim);
    }
  }

  // ============================================================
  // 3. MULTI-STATION CAMBERED AIRFOIL BUILDER (Port/Starboard Winding Fixed!)
  // ============================================================
  const buildFoil = (
    spanSteps: number,
    chordSteps: number,
    evalStation: (u: number) => {
      posAtChord: (cf: number, h: number) => Vec3;
      thick: number;
      camber: number;
    },
    m: Finish,
    opts?: { capStart?: boolean; capEnd?: boolean; tipDome?: boolean }
  ) => {
    const grid: Vec3[][] = [];
    for (let s = 0; s < spanSteps; s++) {
      // Gentle cosine-biased span spacing denser near root fillet & rounded tip
      const raw = s / (spanSteps - 1);
      const u = raw * 0.72 + 0.5 * (1 - Math.cos(Math.PI * raw)) * 0.28;
      const st = evalStation(u);
      const ring: Vec3[] = [];
      for (let k = 0; k < chordSteps; k++) {
        const [cf, h] = airfoilPoint(k / chordSteps, st.camber, st.thick);
        ring.push(st.posAtChord(cf, h));
      }
      grid.push(ring);
    }

    // Compute smooth per-vertex normals (fully wrapped around trailing & leading edges!)
    const normals: Vec3[][] = Array.from({ length: spanSteps }, () => new Array<Vec3>(chordSteps));
    for (let s = 0; s < spanSteps; s++) {
      const center = ringCenter(grid[s]);
      for (let k = 0; k < chordSteps; k++) {
        const kp = (k - 1 + chordSteps) % chordSteps;
        const kn = (k + 1) % chordSteps;
        const dC = sub(grid[s][kn], grid[s][kp]);
        const dS = sub(grid[Math.min(spanSteps - 1, s + 1)][k], grid[Math.max(0, s - 1)][k]);
        let n = cross(dC, dS);
        const radial = sub(grid[s][k], center);
        if (Math.hypot(n[0], n[1], n[2]) < 1e-7) n = radial;
        // Guarantee outward normal away from airfoil mean line (fixes mirrored port side automatically!)
        if (dot(n, radial) < 0) n = scale(n, -1);
        normals[s][k] = safeNorm(n, safeNorm(radial));
      }
    }

    for (let s = 0; s < spanSteps - 1; s++) {
      const cA = ringCenter(grid[s]);
      const cB = ringCenter(grid[s + 1]);
      const cMid = scale(add(cA, cB), 0.5);
      for (let k = 0; k < chordSteps; k++) {
        const kn = (k + 1) % chordSteps;
        const quadMid = scale(
          add(add(grid[s][k], grid[s][kn]), add(grid[s + 1][kn], grid[s + 1][k])),
          0.25
        );
        const avgVertN = safeNorm(
          add(add(normals[s][k], normals[s][kn]), add(normals[s + 1][kn], normals[s + 1][k]))
        );
        const radial = safeNorm(sub(quadMid, cMid), avgVertN);
        // Use the averaged airfoil surface normal when reliable so trailing-edge quads never invert
        const outward = dot(avgVertN, radial) > -0.2 ? avgVertN : radial;
        emitQuad(
          grid[s][k], grid[s][kn], grid[s + 1][kn], grid[s + 1][k],
          normals[s][k], normals[s][kn], normals[s + 1][kn], normals[s + 1][k],
          m,
          outward
        );
      }
    }

    // Smooth rounded tip fairing cap (NO degenerate zero-area triangles!)
    if (opts?.capEnd !== false) {
      const last = spanSteps - 1;
      const tipRing = grid[last];
      const tipCenter = ringCenter(tipRing);
      const spanOut = safeNorm(sub(tipCenter, ringCenter(grid[last - 1])), [1, 0, 0]);
      if (opts?.tipDome !== false) {
        const domeRingA: Vec3[] = tipRing.map(p => add(lerpVec(tipCenter, p, 0.78), scale(spanOut, 0.025)));
        const domeRingB: Vec3[] = tipRing.map(p => add(lerpVec(tipCenter, p, 0.42), scale(spanOut, 0.052)));
        const domeTip = add(tipCenter, scale(spanOut, 0.07));
        for (let k = 0; k < chordSteps; k++) {
          const kn = (k + 1) % chordSteps;
          const n0 = safeNorm(add(normals[last][k], scale(spanOut, 0.35)));
          const n1 = safeNorm(add(normals[last][kn], scale(spanOut, 0.35)));
          const nA0 = safeNorm(add(scale(normals[last][k], 0.65), scale(spanOut, 0.75)));
          const nA1 = safeNorm(add(scale(normals[last][kn], 0.65), scale(spanOut, 0.75)));
          const nB = safeNorm(add(scale(add(normals[last][k], normals[last][kn]), 0.25), spanOut));
          emitQuad(tipRing[k], tipRing[kn], domeRingA[kn], domeRingA[k], n0, n1, nA1, nA0, m, nA0);
          emitQuad(domeRingA[k], domeRingA[kn], domeRingB[kn], domeRingB[k], nA0, nA1, nB, nB, m, nB);
          emitTri(domeRingB[k], domeRingB[kn], domeTip, nB, nB, spanOut, m, nB);
        }
      } else {
        for (let k = 0; k < chordSteps; k++) {
          const kn = (k + 1) % chordSteps;
          emitTri(tipCenter, tipRing[k], tipRing[kn], spanOut, spanOut, spanOut, m, spanOut);
        }
      }
    }

    if (opts?.capStart) {
      const rootRing = grid[0];
      const rootCenter = ringCenter(rootRing);
      const spanIn = safeNorm(sub(rootCenter, ringCenter(grid[1])), [-1, 0, 0]);
      for (let k = 0; k < chordSteps; k++) {
        const kn = (k + 1) % chordSteps;
        emitTri(rootCenter, rootRing[kn], rootRing[k], spanIn, spanIn, spanIn, m, spanIn);
      }
    }
  };

  const lerpVec = (a: Vec3, b: Vec3, t: number): Vec3 => [
    lerp(a[0], b[0], t),
    lerp(a[1], b[1], t),
    lerp(a[2], b[2], t),
  ];

  // ============================================================
  // 4. SYMMETRIC WINGS, LERX FILLETS, TAILS, CANARDS, FINS & INTAKES
  // ============================================================
  for (const side of [-1, 1] as const) {
    // Main cambered NACA wing matching AIRCRAFT_WING_GEOMETRY exactly!
    const rootX = spec.wing.rootX;
    const tipX = wGeo.span;
    buildFoil(
      13,
      28,
      u => {
        const s = lerp(rootX, tipX, u);
        const le = wGeo.leadingBase + wGeo.leadingSlope * s;
        const te = wGeo.trailingBase + wGeo.trailingSlope * s;
        const chord = Math.max(0.45, le - te);
        // Smooth root fillet flaring gently into hull + graceful tip taper
        const fillet = spec.wing.lerxFlare * Math.pow(1 - u, 2.5);
        const thick = lerp(spec.wing.rootThick, spec.wing.tipThick, u) + fillet * 0.16;
        const camber = spec.wing.camber * (1 - u * 0.65);
        const twistY = -spec.wing.washout * u;
        const dy = spec.wing.dihedral * (s - rootX);
        return {
          thick,
          camber,
          posAtChord: (cf, h) => {
            const z = le - cf * chord;
            const y = spec.wing.rootY + dy + h * chord + (0.5 - cf) * twistY * chord;
            return [s * side, y, z];
          },
        };
      },
      Finish.Wing,
      { capStart: true, capEnd: true, tipDome: true }
    );

    // Leading-edge root extension (LERX) blending smoothly between chine and wing root
    if (spec.lerx) {
      const lx = spec.lerx;
      buildFoil(
        9,
        22,
        u => {
          const s = lerp(lx.rootX, lx.tipX, u);
          const le = lerp(lx.zFront, lx.tipFront, Math.pow(u, 0.85));
          const te = lerp(lx.zBack, lx.tipBack, u);
          const chord = Math.max(0.6, le - te);
          const thick = lx.thick * (1 - u * 0.45);
          return {
            thick,
            camber: 0.012,
            posAtChord: (cf, h) => [s * side, lx.y + h * chord, le - cf * chord],
          };
        },
        Finish.Skin,
        { capStart: true, capEnd: true, tipDome: true }
      );
    }

    // Horizontal stabilators (all-moving tails for F-5, SU-27, Valkyrie)
    if (spec.tail) {
      const tl = spec.tail;
      buildFoil(
        8,
        22,
        u => {
          const s = lerp(tl.rootX, tl.tipX, u);
          const le = lerp(tl.rootLE, tl.tipLE, u);
          const te = lerp(tl.rootTE, tl.tipTE, u);
          const chord = Math.max(0.45, le - te);
          const thick = lerp(tl.rootThick, tl.tipThick, u);
          const yBase = tl.y + tl.anhedral * (s - tl.rootX);
          return {
            thick,
            camber: 0,
            posAtChord: (cf, h) => [s * side, yBase + h * chord, le - cf * chord],
          };
        },
        Finish.Tail,
        { capStart: true, capEnd: true, tipDome: true }
      );
    }

    // Close-coupled forward canards (Valkyrie XV-9)
    if (spec.canards) {
      const cn = spec.canards;
      buildFoil(
        7,
        20,
        u => {
          const s = lerp(cn.rootX, cn.tipX, u);
          const le = lerp(cn.rootLE, cn.tipLE, u);
          const te = lerp(cn.rootTE, cn.tipTE, u);
          const chord = Math.max(0.5, le - te);
          const thick = lerp(cn.rootThick, cn.tipThick, u);
          const yBase = cn.y + cn.dihedral * (s - cn.rootX);
          return {
            thick,
            camber: 0.01,
            posAtChord: (cf, h) => [s * side, yBase + h * chord, le - cf * chord],
          };
        },
        Finish.Tail,
        { capStart: true, capEnd: true, tipDome: true }
      );
    }

    // Vertical tail fin(s) or canted stealth pelican V-tails
    if (side === 1 || spec.fin.twin) {
      const fn = spec.fin;
      buildFoil(
        10,
        24,
        u => {
          const hSpan = fn.height * u;
          const le = lerp(fn.rootLE, fn.tipLE, u);
          const te = lerp(fn.rootTE, fn.tipTE, u);
          const chord = Math.max(0.55, le - te);
          const thick = lerp(fn.rootThick, fn.tipThick, u) * (fn.dorsalBlend ? 1 + 0.35 * Math.pow(1 - u, 3) : 1);
          const xBase = fn.twin ? (fn.baseX + hSpan * fn.cant) * side : fn.baseX;
          const yBase = fn.baseY + hSpan * (fn.twin ? Math.max(0.45, 1 / Math.hypot(1, fn.cant)) : 1);
          // Perpendicular thickness axis to canted fin surface
          const invLen = fn.twin ? 1 / Math.hypot(1, fn.cant) : 1;
          const nx = fn.twin ? invLen : 1;
          const ny = fn.twin ? -fn.cant * invLen * side : 0;
          return {
            thick,
            camber: 0,
            posAtChord: (cf, h) => [xBase + nx * h * chord, yBase + ny * h * chord, le - cf * chord],
          };
        },
        Finish.Fin,
        { capStart: true, capEnd: true, tipDome: true }
      );
    }

    // Wingtip fairing rail + slim AIM-9 style missile + recessed port/starboard nav lights
    const tipZ = wGeo.trailingBase + wGeo.trailingSlope * wGeo.span;
    const tipXPos = wGeo.span * side;
    const railR = spec.wing.tipRailRadius;
    const railL = spec.wing.tipRailLen;
    {
      const rSegs = 20;
      const rRows: [number, number][] = [
        [tipZ - 0.32, railR * 0.45],
        [tipZ, railR * 0.96],
        [tipZ + railL * 0.68, railR * 0.96],
        [tipZ + railL * 0.92, railR * 0.72],
        [tipZ + railL, 0.018],
      ];
      const rGrid: Vec3[][] = rRows.map(([z, r]) =>
        Array.from({ length: rSegs }, (_, k) => {
          const a = (k * Math.PI * 2) / rSegs;
          return [tipXPos + Math.cos(a) * r, WING_Y_OFFSET + Math.sin(a) * r, z];
        })
      );
      emitClosedLoft(rGrid, Finish.Graphite, { capStart: true, capEnd: true });

      // Flush contoured port red / starboard green wingtip nav light lens (chamfered ends, zero step)
      const lRows: [number, number][] = [
        [tipZ + 0.22, railR * 0.97],
        [tipZ + 0.31, railR * 1.008],
        [tipZ + 0.62, railR * 1.008],
        [tipZ + 0.71, railR * 0.97],
      ];
      const lGrid: Vec3[][] = lRows.map(([z, r]) =>
        Array.from({ length: rSegs }, (_, k) => {
          const a = (k * Math.PI * 2) / rSegs;
          return [tipXPos + Math.cos(a) * r, WING_Y_OFFSET + Math.sin(a) * r, z];
        })
      );
      emitClosedLoft(lGrid, Finish.Light);

      // Tiny cruciform AIM-style missile fins on combat fighters
      if (spec.wing.hasTipMissile) {
        for (const fAngle of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
          const dx = Math.cos(fAngle);
          const dy = Math.sin(fAngle);
          const px = -dy * 0.016;
          const py = dx * 0.016;
          const zA = tipZ + 0.08;
          const zB = tipZ + 0.56;
          const rIn = railR * 0.85;
          const rOut = railR + 0.24;
          const p0: Vec3 = [tipXPos + dx * rIn + px, WING_Y_OFFSET + dy * rIn + py, zB];
          const p1: Vec3 = [tipXPos + dx * rOut + px, WING_Y_OFFSET + dy * rOut + py, zA + 0.1];
          const p2: Vec3 = [tipXPos + dx * rOut - px, WING_Y_OFFSET + dy * rOut - py, zA + 0.1];
          const p3: Vec3 = [tipXPos + dx * rIn - px, WING_Y_OFFSET + dy * rIn - py, zB];
          const p4: Vec3 = [tipXPos + dx * rIn + px, WING_Y_OFFSET + dy * rIn + py, zA];
          const p5: Vec3 = [tipXPos + dx * rOut + px, WING_Y_OFFSET + dy * rOut + py, zA];
          const p6: Vec3 = [tipXPos + dx * rOut - px, WING_Y_OFFSET + dy * rOut - py, zA];
          const p7: Vec3 = [tipXPos + dx * rIn - px, WING_Y_OFFSET + dy * rIn - py, zA];
          const nfA: Vec3 = safeNorm([px, py, 0], [0, 1, 0]);
          const nfB: Vec3 = scale(nfA, -1);
          emitTri(p0, p1, p4, nfA, nfA, nfA, Finish.Trim, nfA);
          emitTri(p1, p5, p4, nfA, nfA, nfA, Finish.Trim, nfA);
          emitTri(p3, p7, p2, nfB, nfB, nfB, Finish.Trim, nfB);
          emitTri(p2, p7, p6, nfB, nfB, nfB, Finish.Trim, nfB);
        }
      }
    }

    // ============================================================
    // 5. SCULPTED BLENDED INTAKES (organic rounded cowl + rolled lip + deep tunnel)
    // ============================================================
    {
      const it = spec.intakes;
      const iSegs = 32;
      const ix = it.x * side;
      const evalIntakeRing = (z: number, rx: number, ry: number, cy: number, expand = 0): Vec3[] => {
        const ring: Vec3[] = [];
        for (let k = 0; k < iSegs; k++) {
          const th = (k * Math.PI * 2) / iSegs;
          let c = Math.cos(th);
          let s = Math.sin(th);
          if (it.shape === 'chinbox' || it.shape === 'dorsal' || it.shape === 'canted') {
            // Sleek organic rounded oval-trapezoid duct (no harsh square box corners!)
            const e = it.shape === 'dorsal' ? 0.78 : 0.74;
            c = Math.sign(c) * Math.pow(Math.max(1e-6, Math.abs(c)), e);
            s = Math.sign(s) * Math.pow(Math.max(1e-6, Math.abs(s)), e);
          } else if (it.shape === 'halfcone') {
            // Smooth D-shaped Mirage side inlet (gentle blend on inner fuselage side, zero crease)
            const innerBlend = smoothstep(-0.35, 0.35, -c * side);
            c *= lerp(1.0, 0.68, innerBlend);
          }
          const x = ix + c * (rx + expand) + s * it.skew * ry * side;
          const y = cy + s * (ry + expand);
          // Slight supersonic top-lip rake on leading edge
          const rake = z > it.zFront - 0.14 ? s * 0.2 * smoothstep(it.zFront - 0.14, it.zFront + 0.06, z) : 0;
          ring.push([x, y, z + rake]);
        }
        return ring;
      };

      // Outer cowling smoothly flaring back into the fuselage waist (7 lofted stations)
      const outerGrid: Vec3[][] = [
        evalIntakeRing(it.zBack, it.width * 0.56, it.height * 0.52, it.y + 0.05, 0),
        evalIntakeRing(lerp(it.zBack, it.zFront, 0.22), it.width * 0.84, it.height * 0.78, it.y + 0.035, 0),
        evalIntakeRing(lerp(it.zBack, it.zFront, 0.48), it.width * 0.99, it.height * 0.93, it.y + 0.02, 0),
        evalIntakeRing(lerp(it.zBack, it.zFront, 0.72), it.width * 1.02, it.height * 0.96, it.y + 0.01, 0),
        evalIntakeRing(it.zFront - 0.55, it.width, it.height * 0.95, it.y, 0),
        evalIntakeRing(it.zFront - 0.22, it.width * 0.97, it.height * 0.92, it.y, 0),
        evalIntakeRing(it.zFront, it.width * 0.94, it.height * 0.88, it.y, 0),
      ];
      emitClosedLoft(outerGrid, Finish.Skin);

      // Smoothly rolled supersonic leading intake lip flange (5 curved arc stations)
      const lipGrid: Vec3[][] = [
        evalIntakeRing(it.zFront - 0.06, it.width * 0.945, it.height * 0.885, it.y, 0.008),
        evalIntakeRing(it.zFront + 0.03, it.width * 0.935, it.height * 0.875, it.y, 0.006),
        evalIntakeRing(it.zFront + 0.11, it.width * 0.91 - it.lipThick * 0.18, it.height * 0.85 - it.lipThick * 0.18, it.y, 0.0),
        evalIntakeRing(it.zFront + 0.11, it.width * 0.91 - it.lipThick * 0.72, it.height * 0.85 - it.lipThick * 0.72, it.y, 0.0),
        evalIntakeRing(it.zFront + 0.04, it.width * 0.91 - it.lipThick, it.height * 0.85 - it.lipThick, it.y, 0.0),
      ];
      emitClosedLoft(lipGrid, Finish.Flange);

      // Deep dark interior compressor tunnel (flipNormals=true -> outward normals face INTO the duct cavity!)
      const innerGrid: Vec3[][] = [
        evalIntakeRing(it.zFront - it.tunnelDepth, it.width * 0.72, it.height * 0.68, it.y, 0),
        evalIntakeRing(lerp(it.zFront - it.tunnelDepth, it.zFront, 0.52), it.width * 0.82, it.height * 0.76, it.y, 0),
        evalIntakeRing(it.zFront - 0.6, it.width * 0.88 - it.lipThick, it.height * 0.82 - it.lipThick, it.y, 0),
        evalIntakeRing(it.zFront + 0.04, it.width * 0.91 - it.lipThick, it.height * 0.85 - it.lipThick, it.y, 0),
      ];
      emitClosedLoft(innerGrid, Finish.Intake, { capStart: true, capStartMat: Finish.Intake, flipNormals: true });

      // Iconic Mirage M-III movable half-cone shock diffuser ("souris")
      if (it.shape === 'halfcone') {
        const coneX = ix - side * it.width * 0.56;
        const coneGrid: Vec3[][] = [
          [it.zFront - 0.35, 0.34, 0.36],
          [it.zFront - 0.12, 0.32, 0.34],
          [it.zFront + 0.1, 0.27, 0.29],
          [it.zFront + 0.48, 0.16, 0.17],
          [it.zFront + 0.82, 0.025, 0.025],
        ].map(([z, rx, ry]) =>
          Array.from({ length: 18 }, (_, k) => {
            const a = (k * Math.PI * 2) / 18;
            return [coneX + Math.cos(a) * rx, it.y + Math.sin(a) * ry, z];
          })
        );
        emitClosedLoft(coneGrid, Finish.Graphite, { capEnd: true });
      }
    }
  }

  // ============================================================
  // 6. EXHAUST NOZZLES (turkey-feather petals OR stealth shrouded troughs)
  // ============================================================
  const enginePositions: Vec3[] =
    spec.engines.count === 1
      ? [[0, spec.engines.offsetY, spec.engines.exitZ]]
      : [
          [-spec.engines.offsetX, spec.engines.offsetY, spec.engines.exitZ],
          [spec.engines.offsetX, spec.engines.offsetY, spec.engines.exitZ],
        ];

  for (const [ex, ey, ez] of enginePositions) {
    const en = spec.engines;
    if (en.stealthTrough) {
      // Wraith YF-23 sleek sculpted shrouded stealth exhaust trough (softly rounded, not boxy!)
      const tw = en.troughWidth ?? 1.0;
      const th = en.troughHeight ?? 0.34;
      const tSegs = 32;
      const evalTrough = (z: number, sx: number, sy: number, inset = 0): Vec3[] =>
        Array.from({ length: tSegs }, (_, k) => {
          const a = (k * Math.PI * 2) / tSegs;
          const c = Math.sign(Math.cos(a)) * Math.pow(Math.max(1e-6, Math.abs(Math.cos(a))), 0.62);
          const s = Math.sign(Math.sin(a)) * Math.pow(Math.max(1e-6, Math.abs(Math.sin(a))), 0.62);
          return [ex + c * Math.max(0.05, sx - inset), ey + s * Math.max(0.04, sy - inset), z];
        });
      emitClosedLoft(
        [
          evalTrough(ez - 0.55, tw * 0.88, th * 0.86),
          evalTrough(ez - 0.3, tw * 0.96, th * 0.95),
          evalTrough(ez - 0.05, tw, th),
          evalTrough(ez + 0.38, tw * 1.05, th * 1.07),
          evalTrough(ez + 0.85, tw * 1.08, th * 1.12),
        ],
        Finish.Exhaust
      );
      emitClosedLoft(
        [
          evalTrough(ez - 0.56, tw * 0.88, th * 0.86),
          evalTrough(ez - 0.52, tw * 0.78, th * 0.72),
          evalTrough(ez + 0.12, tw * 0.72, th * 0.65),
        ],
        Finish.Graphite,
        { capEnd: true, flipNormals: true }
      );
      // Glowing recessed afterburner slot disc facing -Z
      const hRing = evalTrough(ez - 0.28, tw * 0.7, th * 0.6);
      const hCenter: Vec3 = [ex, ey, ez - 0.28];
      for (let k = 0; k < tSegs; k++) {
        const kn = (k + 1) % tSegs;
        emitTri(hCenter, hRing[kn], hRing[k], [0, 0, -1], [0, 0, -1], [0, 0, -1], Finish.Hot, [0, 0, -1]);
      }
    } else {
      // Smoothly sculpted scalloped turkey-feather petal nozzles (72 segs = 4 verts/petal, zero sawtooth!)
      const r = en.radius;
      const nSegs = 72;
      const petals = 18;
      const evalNozzle = (z: number, rad: number, scallopAmp = 0): Vec3[] =>
        Array.from({ length: nSegs }, (_, k) => {
          const a = (k * Math.PI * 2) / nSegs;
          const flute = Math.cos(a * petals) * scallopAmp;
          const rr = rad + flute;
          return [ex + Math.cos(a) * rr, ey + Math.sin(a) * rr, z];
        });

      emitClosedLoft(
        [
          evalNozzle(ez - en.nozzleLen, r * 0.82, 0.012),
          evalNozzle(ez - en.nozzleLen * 0.78, r * 0.89, 0.014),
          evalNozzle(ez - en.nozzleLen * 0.52, r * 0.95, 0.013),
          evalNozzle(ez - en.nozzleLen * 0.26, r * 1.0, 0.008),
          evalNozzle(ez - 0.04, r * 1.02, 0.003),
          evalNozzle(ez + 0.65, r * 1.04, 0),
        ],
        Finish.Exhaust
      );

      // Clean recessed carbon-soot inner liner (radial offset >= 0.05 prevents z-fighting!)
      emitClosedLoft(
        [
          evalNozzle(ez - en.nozzleLen - 0.01, r * 0.82, 0.015),
          evalNozzle(ez - en.nozzleLen + 0.06, r * 0.72, 0),
          evalNozzle(ez - 0.15, r * 0.66, 0),
        ],
        Finish.Graphite,
        { capEnd: true, flipNormals: true }
      );

      // Glowing afterburner flameholder disc facing aft (-Z) with zero pinhole
      const flameZ = ez - en.nozzleLen + 0.34;
      const fRing = evalNozzle(flameZ, r * 0.64, 0);
      const fCenter: Vec3 = [ex, ey, flameZ];
      for (let k = 0; k < nSegs; k++) {
        const kn = (k + 1) % nSegs;
        emitTri(fCenter, fRing[kn], fRing[k], [0, 0, -1], [0, 0, -1], [0, 0, -1], Finish.Hot, [0, 0, -1]);
      }
    }
  }

  // Record EXACT vertex index where Finish.Plume geometry starts!
  const plumeStart = vertices.length / 7;

  // ============================================================
  // 7. SMOOTH NESTED AFTERBURNER PLUME CONES (strictly at the end!)
  // ============================================================
  for (const [ex, ey, ez] of enginePositions) {
    const en = spec.engines;
    const baseZ = en.stealthTrough ? ez - 0.45 : ez - en.nozzleLen + 0.18;
    const pSegs = 24;
    const pRows = 9;
    const rxBase = en.stealthTrough ? (en.troughWidth ?? 1.0) * 0.64 : en.radius * 0.7;
    const ryBase = en.stealthTrough ? (en.troughHeight ?? 0.34) * 0.56 : en.radius * 0.7;

    // Two nested parabolic plasma layers: outer sheath + bright inner core
    for (const [len, scaleR] of [
      [5.8, 1.0],
      [3.9, 0.58],
    ] as [number, number][]) {
      const pGrid: Vec3[][] = [];
      for (let i = 0; i < pRows; i++) {
        const u = i / (pRows - 1); // 0 = tail tip, 1 = nozzle exit
        const z = baseZ - (1 - u) * len;
        // Parabolic teardrop swelling slightly after exit then tapering smoothly to a fine tip
        const envelope = Math.pow(u, 0.58) * (1 + 0.14 * Math.sin(u * Math.PI));
        const rx = Math.max(0.025, rxBase * scaleR * envelope);
        const ry = Math.max(0.02, ryBase * scaleR * envelope);
        pGrid.push(
          Array.from({ length: pSegs }, (_, k) => {
            const a = (k * Math.PI * 2) / pSegs;
            return [ex + Math.cos(a) * rx, ey + Math.sin(a) * ry, z];
          })
        );
      }
      emitClosedLoft(pGrid, Finish.Plume);
    }
  }

  return { data: new Float32Array(vertices), plumeStart };
}

function getBuild(type: number): AirframeBuild {
  const key = Math.max(0, Math.min(4, Math.floor(type)));
  let cached = buildCache.get(key);
  if (!cached) {
    cached = buildAirframe(key);
    buildCache.set(key, cached);
  }
  return cached;
}

export function airframe(type: number): Float32Array {
  return getBuild(type).data;
}

export function airframePlumeStart(type: number): number {
  return getBuild(type).plumeStart;
}

export const jetVertex = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec3 a;
layout(location=1) in vec3 n;
layout(location=2) in float finish;
out vec3 normal, local, viewDir, worldPos;
flat out float material;
uniform vec3 eye,right,up,front,origin,axisX,axisY,axisZ;
uniform float aspect,fov,boost,clock;
uniform vec2 offset;
uniform int jetType;
void main(){
  mat3 basis=mat3(axisX,axisY,axisZ);
  local=a;
  vec3 p=a;
  if(finish>10.5 && finish<11.5){
    // Smooth supersonic plume stretch + subtle high-frequency Mach flicker
    float anchor=jetType==3?-10.65:-11.35;
    float back=max(0.,anchor-p.z);
    float stretch=mix(.18,1.58,clamp(boost,0.,1.5));
    float flicker=1.+.075*sin(clock*42.+back*3.2)+.045*cos(clock*67.-back*5.1);
    p.z=anchor-back*stretch*flicker;
    float wave=sin(clock*52.+back*4.5)*.022*smoothstep(0.,3.5,back)*clamp(boost,0.,1.2);
    p.x+=wave*sign(p.x+.0001);
  }
  vec3 world=origin+basis*p;
  worldPos=world;
  vec3 d=world-eye;
  float z=dot(d,front);
  gl_Position=vec4(dot(d,right)/(aspect*fov),dot(d,up)/fov,(z-1.)*.999,z);
  gl_Position.xy+=offset*z;
  viewDir=-d;
  normal=basis*n;
  material=finish;
}`;

export const jetFragment = `#version 300 es
precision highp float;
precision highp int;
in vec3 normal,local,viewDir,worldPos;
flat in float material;
out vec4 color;
uniform vec3 paint,accent,lightDir;
uniform float span,night,boost,clock,opacity,studio,cloaked,hdr,isStl;
uniform int atmo,jetType;

const float PI=3.14159265;

float hash21(vec2 p){
  p=fract(p*vec2(123.34,456.21));
  p+=dot(p,p+45.32);
  return fract(p.x*p.y);
}
float vnoise(vec2 p){
  vec2 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(
    mix(hash21(i),hash21(i+vec2(1.,0.)),f.x),
    mix(hash21(i+vec2(0.,1.)),hash21(i+vec2(1.,1.)),f.x),
    f.y
  );
}
float lineAA(float d,float w,float aa){
  return 1.-smoothstep(max(0.,w-aa*.5),w+aa*1.1,abs(d));
}
float bandAA(float x,float lo,float hi,float aa){
  return smoothstep(lo-aa,lo+aa,x)*(1.-smoothstep(hi-aa,hi+aa,x));
}
vec3 aces(vec3 x){
  return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);
}
// Cook-Torrance GGX PBR terms
float D_GGX(float NdotH,float r){
  float a=r*r;
  float a2=a*a;
  float d=NdotH*NdotH*(a2-1.)+1.;
  return a2/max(1e-5,PI*d*d);
}
float G_SchlickGGX(float NdotV,float r){
  float k=(r+1.);
  k=(k*k)/8.;
  return NdotV/max(1e-5,NdotV*(1.-k)+k);
}
float G_Smith(float NdotV,float NdotL,float r){
  return G_SchlickGGX(NdotV,r)*G_SchlickGGX(NdotL,r);
}
vec3 F_Schlick(float cosT,vec3 F0){
  return F0+(1.-F0)*pow(max(0.,1.-cosT),5.);
}

void main(){
  // Compute ALL screen-space derivatives unconditionally BEFORE any discard/branch
  vec3 P=local;
  float x=abs(P.x),y=P.y,z=P.z;
  float fwZ=max(.004,fwidth(z));
  float fwX=max(.004,fwidth(x));
  float fwY=max(.004,fwidth(y));
  vec3 dPdx=dFdx(worldPos);
  vec3 dPdy=dFdy(worldPos);
  float pxFootprint=length(dPdx)+length(dPdy);
  // Gracefully fade ultra-fine aerospace lines out before they can alias into 2x2 pixel blocks
  float detailFade=1.-smoothstep(.06,.26,pxFootprint);

  int m=int(material+.5);
  bool isPlume=(m==11);
  bool shouldDiscard=false;
  if(!isPlume && opacity<1.){
    float dither=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));
    shouldDiscard=(dither>=opacity);
  }

  vec3 V=normalize(viewDir);
  vec3 N=normalize(normal);
  if(!isPlume && dot(V,N)<0.) N=-N;

  // Convert sRGB livery inputs to linear space for physically correct PBR lighting
  vec3 paintLin=pow(max(vec3(0.),paint),vec3(2.2));
  vec3 accentLin=pow(max(vec3(0.),accent),vec3(2.2));
  vec3 darkLin=vec3(.028,.036,.050);
  vec3 titaniumLin=vec3(.42,.43,.46);

  vec3 albedo=paintLin;
  float metallic=.16;
  float roughness=.30;
  float clearcoat=.38;
  vec2 uv=vec2(z,x+1.35*y);
  float subtleSeam=0.;
  float bumpH=0.;
  float heatTint=0.;

  bool isStealth=(jetType==3 || isStl>.5);
  bool stlJet=(isStl>.5);
  if(isStealth){
    roughness=stlJet?.36:.42; // sleek satin-matte F-22 RAM metallic composite skin
    metallic=stlJet?.28:.10;
    clearcoat=stlJet?.32:.18;
  }

  // Ultra-smooth continuous aerospace composite skin (zero boxy grids, zero checkerboard tiles!)
  float flowStreak=vnoise(vec2(z*.28,(x+y)*2.8))-.5;
  float satinVariation=vnoise(vec2(z*.9,x*.9+y*1.2))-.5;
  float microFlake=vnoise(uv*28.)-.5;

  // Smooth per-pixel canopy mask for the STL F-22 so the gold dome & dark sill rim have zero STL triangle jaggies
  bool isStlGlass=false;
  bool isStlRim=false;
  if(stlJet && (m==0 || m==1 || m==2)){
    float cz=(z-5.6)/3.6;
    float cxN=x/0.78;
    // Slight teardrop pinch forward & aft matching the STL bubble canopy footprint
    float widthAtZ=sqrt(max(0.,1.-cz*cz))*(cz>.15?1.-.22*(cz-.15):1.-.10*max(0.,-cz));
    float dEdge=(cxN-widthAtZ);
    float dY=y-(.88+.14*smoothstep(6.2,8.8,z));
    if(z>1.8 && z<9.6 && x<1.02 && y>.66){
      float glassZone=smoothstep(.04,-.02,dEdge)*smoothstep(.06,.16,dY)*(1.-smoothstep(8.95,9.32,z))*smoothstep(2.05,2.45,z);
      float rimZone=smoothstep(.16,.06,dEdge)*smoothstep(-.01,.06,dY)*(1.-smoothstep(9.08,9.48,z))*smoothstep(1.9,2.25,z);
      if(glassZone>.5) isStlGlass=true;
      else if(rimZone>.5) isStlRim=true;
      else if(m==2) m=0; // revert stray outer STL triangles back to smooth Skin
    } else if(m==2){
      m=0;
    }
  }
  if(isStlRim){
    m=1; // crisp dark rubberized canopy sill gasket
  }
  if(isStlGlass){
    m=2;
  }

  if(m==0){
    if(stlJet){
      // Authentic F-22 Raptor dielectric stealth radome cone sloping aft with crisp RAM seam
      float radomeCurve=9.35-abs(y+.05)*.62-x*.48;
      float radomeMask=smoothstep(radomeCurve-fwZ*1.6,radomeCurve+fwZ*1.6,z);
      vec3 radomeCol=mix(paintLin*.58,vec3(.13,.15,.18),.72);
      albedo=mix(albedo,radomeCol,radomeMask);
      roughness=mix(roughness,.50,radomeMask);
      metallic=mix(metallic,.06,radomeMask);
      clearcoat=mix(clearcoat,.16,radomeMask);

      // Two-tone stealth RAM camouflage blotch & crisp lighter edge tape along chines
      float camoN=vnoise(vec2(z*.22+1.7,x*.30+y*.12));
      float camoMask=smoothstep(.44,.58,camoN)*(1.-radomeMask);
      vec3 camoDark=paintLin*.64;
      albedo=mix(albedo,camoDark,camoMask*.55);
      // Slight stealth metallic sheen contrast between Have Glass RAM zones
      metallic=mix(metallic,.42,camoMask*.38);
      roughness=mix(roughness,.30,camoMask*.28);

      // Subtle lighter stealth edge RAM tape along outer fuselage intake chine & dorsal spine
      float chineTape=bandAA(x,2.52,2.74,.03+fwX)*bandAA(z,-11.8,5.6,.12+fwZ)*smoothstep(-.35,.45,y);
      albedo=mix(albedo,mix(paintLin*1.28,vec3(.42,.45,.49),.52),chineTape*.58);

      // Subtle low-vis tactical squadron accent stripe along upper shoulder (richer saturation against stealth grey)
      float shoulderBand=bandAA(z+y*.35,1.2,2.4,.08+fwZ)*bandAA(x,1.25,2.55,.04+fwX)*smoothstep(.1,.6,y);
      albedo=mix(albedo,accentLin*.78,shoulderBand*.72);

      // Subtle stealth access panels + crisp dielectric radome seam + internal weapons bay (distance-faded)
      float radomeSeam=lineAA(z-radomeCurve,.012,fwZ*1.3);
      float bayL=lineAA(x-1.22,.010,fwX*1.3)*bandAA(z,-5.5,2.8,.08+fwZ)*smoothstep(.15,-.2,y);
      float bayC=lineAA(x-.04,.010,fwX*1.3)*bandAA(z,-5.5,2.8,.08+fwZ)*smoothstep(.15,-.2,y);
      float dorsalRefuel=lineAA(abs(z-1.1)-.42,.010,fwZ*1.3)*bandAA(x,0.,.36,.02+fwX)*smoothstep(.45,.9,y);
      float midPanel=lineAA(z+2.2,.010,fwZ*1.3)*bandAA(x,0.3,2.3,.05+fwX)*smoothstep(.05,.45,y);
      subtleSeam=max(subtleSeam,max(radomeSeam*.26,max(max(bayL,bayC)*.22,midPanel*.14)+dorsalRefuel*.20)*detailFade);

      // Rear deck titanium exhaust heat-annealing fade
      heatTint=smoothstep(-9.2,-12.6,z)*.68;
    } else {
      // Smooth anti-aliased dielectric nose radome cone sloping softly aft
      float radomeZ=jetType==4?11.0:10.55;
      float radomeCurve=radomeZ-abs(y+.18)*.42-x*.28;
      float radomeMask=smoothstep(radomeCurve-fwZ*1.8,radomeCurve+fwZ*1.8,z);
      vec3 radomeCol=mix(darkLin*1.7,vec3(.068,.078,.096),isStealth?.42:.82);
      albedo=mix(albedo,radomeCol,radomeMask);
      roughness=mix(roughness,.54,radomeMask);
      metallic=mix(metallic,.05,radomeMask);
      clearcoat=mix(clearcoat,.12,radomeMask);

      // Delicate feathered anti-glare strip ahead of windscreen
      float agMask=smoothstep(6.0,6.6,z)*(1.-smoothstep(radomeCurve-.25,radomeCurve+.08,z))
        *smoothstep(.58-fwY*2.,.72+fwY*2.,y+(z-6.8)*.16)
        *(1.-smoothstep(.45,.72,x));
      albedo=mix(albedo,darkLin*1.25,agMask*.82);
      roughness=mix(roughness,.60,agMask*.75);
      clearcoat=mix(clearcoat,.08,agMask*.75);

      // Smooth tapered dorsal spine accent spline (soft feathered nose/tail ends, no hard rectangle!)
      if(!isStealth){
        float dorsalMask=bandAA(z,1.8,8.4,1.15)*bandAA(y,.44,.70,.055)*(1.-smoothstep(.35,.78,x));
        albedo=mix(albedo,accentLin,dorsalMask*.82);
      }

      // Sleek swept flank squadron flash (fully anti-aliased parallelogram flowing with canopy sill)
      float st=z-y*.88;
      float flankY=bandAA(y,-.02,.32,.045)*smoothstep(.68,.92,x);
      float flankDark=bandAA(st,2.62,3.72,.04+fwZ)*flankY;
      float flankAcc=bandAA(st,2.08,2.46,.04+fwZ)*flankY;
      albedo=mix(albedo,darkLin*1.12,flankDark*.92);
      albedo=mix(albedo,accentLin,flankAcc*.94);

      // Ultra-delicate radome dielectric ring seam only (no graph-paper hull grid!)
      float radomeSeam=lineAA(z-radomeCurve,.008,fwZ*1.3);
      subtleSeam=max(subtleSeam,radomeSeam*.12*detailFade);

      // Smooth exhaust heat-annealing fade along rear aft deck
      heatTint=smoothstep(-7.6,-10.35,z)*.62;
    }
  } else if(m==6 || m==12){
    uv=vec2(x,z);
    float invSpan=1./max(1.,span);
    float edge=x*invSpan;
    float aaEdge=max(.004,fwX*invSpan*1.3);
    if(stlJet){
      if(m==6){
        // Match exact STL F-22 diamond wing edges: LE z = 3.44 - 0.90*x, TE z = -8.57
        float leZ=3.44-0.90*x;
        float teZ=-8.57;
        float chord=max(.45,leZ-teZ);
        float cf=clamp((leZ-z)/chord,0.,1.);
        float fwCf=max(.004,fwZ/chord);

        // Two-tone stealth wing RAM composite camouflage + light grey stealth border tape
        float wCamo=smoothstep(.42,.58,vnoise(vec2(z*.28+3.1,x*.32)));
        albedo=mix(albedo,paintLin*.66,wCamo*.46);
        metallic=mix(metallic,.38,wCamo*.3);

        // Authentic F-22 lighter grey RAM tape edging along LE, TE, and wingtip
        float edgeTape=max(smoothstep(.085,.02,cf),smoothstep(.915,.97,cf));
        edgeTape=max(edgeTape,smoothstep(.93,1.0,x/9.99));
        albedo=mix(albedo,mix(paintLin*1.32,vec3(.44,.47,.52),.55),edgeTape*.62);

        // Subtle wingtip livery flash (richer saturation so orange/red accents stay vivid under sunlight)
        float tipBand=bandAA(x/9.99,.78,.86,aaEdge)*smoothstep(.15,.22,cf)*(1.-smoothstep(.88,.94,cf));
        albedo=mix(albedo,accentLin*.78,tipBand*.86);

        // Crisp aileron/flaperon & leading-edge flap hinge lines aligned to true sweep
        float leHinge=lineAA(cf-.16,.008,fwCf*1.2);
        float teHinge=lineAA(cf-.80,.008,fwCf*1.2);
        float midSplit=lineAA(x-6.2,.011,fwX*1.3)*smoothstep(.76,.80,cf);
        subtleSeam=max(subtleSeam,max(max(leHinge,teHinge)*.22,midSplit*.18)*detailFade);

        // Leading-edge titanium erosion strip sheen
        float leSheen=smoothstep(.06,.0,cf);
        roughness=mix(roughness,.22,leSheen*.5);
        metallic=mix(metallic,.55,leSheen*.4);
      } else {
        // Horizontal stabilator with stealth RAM border + rich accent stripe
        float tipAcc=smoothstep(.58,.66,x/6.5)*smoothstep(.90,.82,x/6.5);
        albedo=mix(albedo,accentLin*.78,tipAcc*.78);
        float edgeBorder=smoothstep(-10.1,-9.6,z)+smoothstep(-13.8,-14.3,z);
        albedo=mix(albedo,mix(paintLin*1.25,vec3(.42,.45,.50),.48),clamp(edgeBorder,0.,1.)*.45);
        metallic=mix(metallic,.34,.25);
      }
    } else if(m==6){
      // Match exact AIRCRAFT_WING_GEOMETRY per jet so markings & hinge line follow real wing sweep!
      float leB=2.5,leS=-.48,teB=-4.9,teS=.13;
      if(jetType==1){leB=6.5;leS=-1.22;teB=-8.4;teS=.085;}
      else if(jetType==2){leB=6.4;leS=-.70;teB=-6.5;teS=.16;}
      else if(jetType==3){leB=5.0;leS=-.58;teB=-8.6;teS=.30;}
      else if(jetType==4){leB=1.6;leS=.28;teB=-4.2;teS=.15;}
      float leZ=leB+leS*x;
      float teZ=teB+teS*x;
      float chord=max(.45,leZ-teZ);
      float cf=clamp((leZ-z)/chord,0.,1.);
      float fwCf=max(.004,fwZ/chord);

      // Swept aerodynamic wing squadron stripe flowing parallel to true airfoil sweep
      float stripeSpan=edge+(cf-.5)*.085;
      float sDark=bandAA(stripeSpan,.52,.555,aaEdge);
      float sAcc=bandAA(stripeSpan,.565,.625,aaEdge);
      float tipDark=smoothstep(.905-aaEdge,.925+aaEdge,edge);
      float tipAcc=smoothstep(.94-aaEdge,.958+aaEdge,edge);
      albedo=mix(albedo,darkLin*1.18,max(sDark,tipDark)*.9);
      albedo=mix(albedo,accentLin,max(sAcc,tipAcc)*.94);

      // Single ultra-subtle trailing-edge control-surface hinge line (fades smoothly at distance!)
      float hingeMask=smoothstep(.20,.28,edge)*(1.-smoothstep(.88,.94,edge));
      float hingeLine=lineAA(cf-.78,.006,fwCf*1.25)*hingeMask;
      subtleSeam=max(subtleSeam,hingeLine*.11*detailFade);

      // Gentle leading-edge anodized sheen polish (no chipped green boxes)
      float leSheen=smoothstep(.09,.0,cf)*(1.-smoothstep(.0,.06,edge));
      roughness=mix(roughness,.22,leSheen*.45);
      metallic=mix(metallic,.38,leSheen*.35);
    } else {
      // Smooth feathered horizontal stabilator tip accent
      float tailAcc=smoothstep(.46-aaEdge*2.,.56+aaEdge*2.,edge);
      albedo=mix(albedo,accentLin,tailAcc*.9);
    }
  } else if(m==7){
    uv=vec2(z,y);
    if(stlJet){
      // Authentic F-22 canted twin vertical tail with two-tone RAM camo, fin cap & subtle low-vis markings
      float fCamo=smoothstep(.40,.62,vnoise(vec2(z*.4+2.1,y*.45)));
      albedo=mix(paintLin*.88,paintLin*.60,fCamo*.55);
      metallic=.32;
      roughness=.34;
      float aaY=max(.012,fwY*1.4);
      // Tail cap stripe + accent flash
      float finCapAcc=bandAA(y,4.35,4.62,aaY);
      float finCapEdge=smoothstep(4.78-aaY,4.92+aaY,y);
      albedo=mix(albedo,accentLin,finCapAcc*.85);
      albedo=mix(albedo,mix(paintLin*1.3,vec3(.44,.47,.52),.5),finCapEdge*.62);
      // Subtle low-vis tail code diamond/chevron
      float chev=y-.42*abs(z+9.4);
      float chevEnds=1.-smoothstep(.65,1.05,abs(z+9.4));
      float chevA=lineAA(chev-3.1,.065,aaY)*chevEnds;
      albedo=mix(albedo,vec3(.82,.85,.88),chevA*.55);
      // Rudder hinge line parallel to trailing edge
      float rLine=lineAA(z+10.55+(y-2.5)*.32,.012,fwZ*1.4)*smoothstep(1.1,1.4,y);
      subtleSeam=max(subtleSeam,rLine*.16*detailFade);
    } else {
      albedo=mix(darkLin*1.32,paintLin*.88,.42);
      float slope=jetType==3?.08:.14;
      float aaY=max(.012,fwY*1.4);
      float finCapAcc=smoothstep(3.05+slope*(z+9.)-aaY,3.15+slope*(z+9.)+aaY,y);
      float finCapDark=smoothstep(3.64+slope*(z+9.)-aaY,3.74+slope*(z+9.)+aaY,y);
      albedo=mix(albedo,accentLin,finCapAcc*.94);
      albedo=mix(albedo,darkLin*1.18,finCapDark*.92);

      // Smooth anti-aliased squadron chevron with softly tapered ends (no clipped box edges!)
      float chev=y-.44*abs(z+7.6);
      float chevEnds=1.-smoothstep(.78,1.18,abs(z+7.6));
      float chevA=lineAA(chev-2.28,.085,aaY)*chevEnds;
      float chevB=lineAA(chev-1.88,.065,aaY)*chevEnds;
      albedo=mix(albedo,vec3(.88,.89,.91),clamp(max(chevA,chevB),0.,1.)*.92);

      // Ultra-soft rudder hinge line parallel to trailing edge (distance-faded)
      float rudderLine=lineAA(z+9.05,.012,fwZ*1.4)*smoothstep(.95,1.25,y);
      subtleSeam=max(subtleSeam,rudderLine*.10*detailFade);
    }
  } else if(m==1){
    albedo=darkLin*1.15;
    roughness=.50;
    metallic=.24;
    clearcoat=.12;
  } else if(m==3){
    albedo=vec3(.008,.010,.015);
    roughness=.85;
    metallic=.05;
    clearcoat=0.;
  } else if(m==4){
    albedo=vec3(.40,.44,.49);
    metallic=.86;
    roughness=.24;
    clearcoat=.2;
  } else if(m==8){
    albedo=darkLin*1.4;
    metallic=.34;
    roughness=.36;
    clearcoat=.25;
  } else if(m==10){
    // Silky brushed longitudinal titanium exhaust nozzle with smooth heat-temper iridescence
    float angle=atan(P.y+.15,P.x);
    float fluteWave=.5+.5*cos(angle*(stlJet?28.:18.));
    float brush=vnoise(vec2(z*10.,angle*26.))-.5;
    float grad=stlJet?smoothstep(-13.3,-10.2,z):smoothstep(-10.6,-8.8,z);
    albedo=mix(vec3(.18,.19,.22),titaniumLin*(stlJet?1.18:1.0),grad);
    albedo*=.94+.12*brush;
    // Ultra-soft petal shading faded cleanly with distance (no zebra bands!)
    albedo*=1.-.08*(1.-fluteWave)*detailFade;
    // Smooth iridescent heat annealing (bronze -> straw -> titanium blue)
    vec3 blueTint=vec3(.24,.34,.66);
    vec3 strawTint=vec3(.66,.48,.28);
    float heatMask=stlJet?smoothstep(-10.6,-13.1,z):smoothstep(-9.1,-10.35,z);
    float heatBlue=stlJet?smoothstep(-11.4,-13.1,z):smoothstep(-9.55,-10.35,z);
    albedo=mix(albedo,mix(strawTint,blueTint,heatBlue),heatMask*.58);
    metallic=.94;
    roughness=.22+.12*(1.-grad)+.04*(1.-fluteWave)*detailFade;
    clearcoat=.18;
    bumpH+=brush*.015*detailFade;
  }

  // Smooth exhaust heat darkening along rear deck
  if(heatTint>0.){
    albedo=mix(albedo,vec3(.14,.11,.10),heatTint*.50);
    roughness=mix(roughness,.46,heatTint*.35);
    clearcoat=mix(clearcoat,.10,heatTint*.4);
  }

  // Silky satin skin sheen & ultra-subtle directional airflow modulation (zero grid darkening!)
  if(m==0 || m==6 || m==7 || m==12){
    albedo*=(1.+.028*flowStreak+.018*satinVariation+.014*microFlake-subtleSeam);
    roughness=clamp(roughness+.035*flowStreak+.025*satinVariation,.08,.92);
    bumpH+=(flowStreak*.008+microFlake*.006)*detailFade;
  }

  // Compute remaining derivatives UNCONDITIONALLY before any discard or early return!
  float dhdx=dFdx(bumpH);
  float dhdy=dFdy(bumpH);

  if(shouldDiscard) discard;

  // Afterburner plume: silky volumetric Gaussian + Mach shock diamonds, ZERO stipple discard!
  if(isPlume){
    float anchor=stlJet?-13.15:(jetType==3?-10.65:-11.35);
    float stretch=mix(.18,1.58,clamp(boost,0.,1.5));
    float distBack=max(0.,anchor-z)/max(.2,stretch);
    float axial=exp(-distBack*distBack*.065)*smoothstep(-.05,.38,distBack+.12);
    float radial=pow(max(0.,abs(dot(N,V))),1.25);
    // Supersonic Mach shock diamond modulation
    float diamond=pow(max(0.,cos((distBack-.42)*5.4-clock*14.)),6.);
    float coreBoost=smoothstep(0.,4.2,4.2-distBack);
    float plumeOn=smoothstep(.04,.22,boost);

    // Classic incandescent blue-white core / orange-amber plasma (cyan-violet on turbo!)
    vec3 colOuter=vec3(1.55,.42,.08);
    vec3 colInner=vec3(.55,.82,2.15);
    vec3 colDiamond=vec3(2.8,2.1,1.35);
    if(boost>1.1){
      colOuter=vec3(.18,.95,2.4);
      colInner=vec3(.88,.58,2.8);
      colDiamond=vec3(1.6,2.8,3.2);
    }
    vec3 pCol=mix(colOuter,colInner,smoothstep(.15,.85,radial*.65+coreBoost*.48));
    pCol+=colDiamond*diamond*coreBoost*.85*clamp(boost,0.,1.4);
    float intensity=axial*radial*plumeOn*(.85+boost*.95);
    vec3 outCol=pCol*intensity;
    if(hdr<=.5){
      outCol=pow(max(vec3(0.),aces(outCol*.72)),vec3(1./2.2));
    }
    float alpha=clamp(intensity*.82,0.,1.);
    color=vec4(outCol,alpha);
    return;
  }

  // Ultra-gentle tangent-free surface normal micro-variation (zero 2x2 blocky seam spikes!)
  vec3 bumpN=N;
  vec3 surfGrad=cross(dPdy,N)*dhdx+cross(N,dPdx)*dhdy;
  float detArea=dot(dPdx,cross(dPdy,N));
  if(abs(detArea)>1e-8 && m!=2 && m!=9 && m!=5){
    bumpN=normalize(N-sign(detArea)*surfGrad*.065);
  }

  // Environment / lighting setup calibrated per atmosphere preset + Hangar studio
  vec3 L=normalize(lightDir);
  vec3 H=normalize(L+V);
  float NdotV=max(.001,dot(bumpN,V));
  float NdotL=max(0.,dot(bumpN,L));
  float NdotH=max(0.,dot(bumpN,H));
  float VdotH=max(0.,dot(V,H));
  vec3 R=reflect(-V,bumpN);

  vec3 sunColor=vec3(3.1,2.95,2.72);
  vec3 skyColor=vec3(.42,.66,1.08);
  vec3 groundColor=vec3(.16,.18,.20);
  vec3 rimColor=vec3(.48,.76,1.18);
  float envIntensity=1.0;

  if(atmo==1){ // golden hour
    sunColor=vec3(3.8,2.05,1.02);
    skyColor=vec3(.48,.42,.68);
    groundColor=vec3(.24,.15,.11);
    rimColor=vec3(1.15,.65,.34);
  } else if(atmo==2){ // night
    sunColor=vec3(.55,.72,1.15);
    skyColor=vec3(.07,.11,.22);
    groundColor=vec3(.03,.04,.06);
    rimColor=vec3(.28,.52,.98);
    envIntensity=.52;
  } else if(atmo==3){ // storm
    sunColor=vec3(1.25,1.38,1.58);
    skyColor=vec3(.22,.28,.36);
    groundColor=vec3(.09,.10,.12);
    rimColor=vec3(.42,.56,.75);
    envIntensity=.78;
  } else if(atmo==4){ // aurora
    sunColor=vec3(.42,1.15,.98);
    skyColor=vec3(.06,.24,.22);
    groundColor=vec3(.03,.05,.07);
    rimColor=vec3(.24,1.25,.88);
    envIntensity=.68;
  }
  if(studio>.5){
    // Hangar studio: crisp warm overhead key + sleek cool rim bounce
    sunColor=mix(vec3(3.35,2.92,2.45),vec3(1.4,2.1,3.2),night*.7);
    skyColor=mix(vec3(.55,.68,.88),vec3(.16,.28,.48),night*.75);
    groundColor=vec3(.11,.13,.17);
    rimColor=mix(vec3(.75,.9,1.2),vec3(.35,.75,1.35),night*.75);
    envIntensity=1.05;
  }

  // Cook-Torrance specular + subtle satin aerospace clearcoat lobe
  vec3 F0=mix(vec3(.04),albedo,metallic);
  vec3 F=F_Schlick(VdotH,F0);
  float D=D_GGX(NdotH,roughness);
  float G=G_Smith(NdotV,NdotL,roughness);
  vec3 specular=(D*G*F)/max(1e-4,4.*NdotV*NdotL+.001);
  // Second tight clearcoat reflection lobe for realistic painted aircraft curves
  float coatD=D_GGX(NdotH,max(.11,roughness*.42));
  float coatG=G_Smith(NdotV,NdotL,.18);
  vec3 coatSpec=vec3(.04)*(coatD*coatG)/max(1e-4,4.*NdotV*NdotL+.001)*clearcoat;
  vec3 kD=(vec3(1.)-F)*(1.-metallic);
  vec3 diffuse=kD*albedo/PI;

  // Hemisphere + specular IBL reflection approximation
  vec3 hemi=mix(groundColor,skyColor,clamp(bumpN.y*.5+.5,0.,1.));
  vec3 envRefl=mix(groundColor,skyColor,smoothstep(-.22,.48,R.y));
  envRefl+=sunColor*pow(max(0.,dot(R,L)),mix(6.,96.,1.-roughness))*.16;
  float oneMinusNV=clamp(1.-NdotV,0.,1.);
  vec3 Fenv=F0+(max(vec3(1.-roughness),F0)-F0)*pow(oneMinusNV,5.);

  vec3 lit=(diffuse*sunColor*NdotL+(specular+coatSpec)*sunColor*NdotL);
  lit+=(diffuse*hemi*1.38+envRefl*Fenv*(1.-roughness*.52))*envIntensity;

  // Smooth continuous cross-material contact AO (no sudden darkening step at wing/body join!)
  float rb=(x-1.95)/1.15;
  float bodyRootBand=exp(-rb*rb)*(1.-smoothstep(.12,.95,abs(y+.18)))*smoothstep(-7.5,-2.5,z)*(1.-smoothstep(2.8,5.8,z));
  float bellyAO=.88+.12*smoothstep(-.9,.25,y);
  lit*=(1.-.16*bodyRootBand)*bellyAO;

  // Atmospheric Fresnel grazing rim light
  float rim=pow(oneMinusNV,3.2);
  lit+=rim*rimColor*.36*envIntensity;

  // Bubble Canopy Glass (m == 2): tinted stealth gold/smoke + sharp sun glints + cockpit HUD glow
  if(m==2){
    vec3 glassTint=isStealth?vec3(.78,.56,.18):vec3(.12,.22,.32);
    float rSky=smoothstep(-.12,.38,R.y);
    vec3 reflCol=mix(groundColor*1.3,mix(vec3(1.1,.85,.62),skyColor*1.35,smoothstep(.15,.92,R.y)),rSky);
    float glassFres=pow(oneMinusNV,3.5);
    vec3 interior=vec3(.01,.02,.035);
    // Subtle glowing cyan/emerald cockpit HUD reflection inside windscreen
    float hudZ=stlJet?smoothstep(6.2,8.4,z):smoothstep(6.2,7.9,z);
    float hudY=stlJet?smoothstep(1.0,1.75,y):smoothstep(.65,1.2,y);
    float hudGlow=hudZ*hudY*smoothstep(.52,.0,x);
    interior+=vec3(.04,.24,.32)*hudGlow*(.65+.25*studio);
    lit=mix(interior,reflCol*mix(vec3(1.),glassTint,isStealth?.72:.28),.22+glassFres*.78);
    // Razor sharp sun specular highlight on canopy dome
    lit+=sunColor*(pow(max(0.,NdotH),180.)*2.4+pow(max(0.,NdotH),28.)*.22);
    lit+=rim*rimColor*.25;
  }

  // Emissive nav lights (port red / starboard green)
  if(m==9){
    lit=P.x<0.?vec3(4.2,.18,.04):vec3(.12,4.0,1.45);
  }
  // Glowing internal afterburner flameholder
  if(m==5){
    vec3 abCol=boost>1.1?vec3(.25,2.2,4.2):vec3(4.2,1.25,.18);
    lit=abCol*(.45+boost*1.65+.12*sin(clock*48.));
  }
  // Stealth cloak violet shimmer
  if(cloaked>.5){
    float cloakRim=pow(oneMinusNV,2.2);
    lit=mix(lit,vec3(.55,.22,1.35)*(.65+cloakRim*1.8),.58);
  }

  // HDR switch: output linear radiance when hdr > 0.5, else inline ACES + sRGB encode!
  vec3 finalCol=hdr>.5?lit:pow(max(vec3(0.),aces(lit*.92)),vec3(1./2.2));
  color=vec4(finalCol,1.);
}`;
