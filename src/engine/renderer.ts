import { hangarDusk } from './lighting';
import { patchSize, terrainPatch } from './terrain-mesh';
import { sites } from '../../shared/regions.js';
import { buildSite } from './scenery';
import { FOREST_REACH_HIGH, FOREST_REACH_LOW, PINE_STRIDE_FLOATS, PineForest, pineMesh, type ElevationView } from './forest';
import { pineFragment, pineVertex, sceneryFragment, sceneryVertex } from './scenery-shaders';
import { rescueMesh } from './rescue';
import { finishFor } from './livery';
import { airframe, airframePlumeStart, jetFragment, jetVertex } from './airframe';
import { JET_MODEL_METAS, parseLojModel } from './jet-models';
import {
  SHADER_ATMOSPHERE_GLSL,
  SHADER_NOISE_GLSL,
  SHADER_PBR_GLSL,
  SHADER_PCSS_GLSL,
  SHADER_TONEMAP_GLSL,
  SHADER_WATER_GLSL,
} from './shader-lib';
import type { AtmospherePreset, TrailSample, Vec3 } from './types';
import {
  add,
  AIRCRAFT_WING_GEOMETRY,
  aircraftBasis,
  clamp,
  consumeTerrainDirty,
  setModelWingtipOffset,
  cross,
  dot,
  ELEVATION_SPAN,
  ELEVATION_STEP,
  ELEVATION_TEXELS,
  getTerrainRevision,
  GLACIER_VAULT,
  norm,
  planes,
  sampleElevationRGRect,
  sampleElevationRGWindow,
  shiftElevationRGWindow,
  scale,
  sub,
  TERRAIN_HEIGHT,
  TRAIL_MAX_AGE,
  VOLCANO,
} from './world';
import { getLandmarkChunks, type LandmarkChunk } from './landmarks';

export type { TrailSample };

export interface CameraState {
  eye: Vec3;
  front: Vec3;
  right: Vec3;
  up: Vec3;
  fov: number;
}

export interface RenderObject {
  kind?: string;
  type?: number;
  pos: Vec3;
  yaw?: number;
  pitch?: number;
  roll?: number;
  scale?: number;
  size?: number;
  tint?: Vec3;
  boost?: number;
  livery?: number;
  cloaked?: boolean;
  opacity?: number;
}

export type RenderTrail = { samples: TrailSample[]; opacity?: number };

export interface RenderState {
  map: number;
  atmosphere: AtmospherePreset;
  night: boolean;
  showroom?: boolean;
}

const WATER_LEVEL = 10.0;
const MAX_TRAIL_SAMPLES = 96;
const TRAIL_VERTEX_FLOATS = 5; // x, y, z, alpha, across (0..1)

function atmosphereIndex(preset: AtmospherePreset, night: boolean): number {
  if (preset === 'golden') return 1;
  if (preset === 'night') return 2;
  if (preset === 'storm') return 3;
  if (preset === 'aurora') return 4;
  return night ? 2 : 0;
}

// ---------------------------------------------------------------------------
// Shaders (Pure GLSL ES 3.00 Core — zero extensions required)
// ---------------------------------------------------------------------------

const fullscreenVertex = `#version 300 es
precision highp float;
in vec2 a;
out vec2 uv;
void main() {
  uv = a * 0.5 + 0.5;
  gl_Position = vec4(a, 1.0, 1.0);
}`;

const skyFragment = `#version 300 es
precision highp float;
precision highp int;
in vec2 uv;
out vec4 color;
uniform vec3 right, up, front;
uniform float aspect, fov, hdr;
${SHADER_NOISE_GLSL}
${SHADER_TONEMAP_GLSL}
${SHADER_ATMOSPHERE_GLSL}
void main() {
  vec2 ndc = uv * 2.0 - 1.0;
  vec3 ray = normalize(front + right * ndc.x * aspect * fov + up * ndc.y * fov);
  vec3 sky = computeClouds(computeSkyRadiance(ray, true), ray);
  if (hdr < 0.5) {
    sky = linearToSrgb(acesFilm(sky));
  }
  color = vec4(sky, 1.0);
}`;

const surfaceVertex = `#version 300 es
precision highp float;
precision highp int;
in vec3 a, n;
in float aScorch;
in vec2 tileOrigin;
out vec3 world, direction, normal;
out float vScorch, vRawH;
uniform vec3 eye, right, up, front;
uniform vec2 elevationOrigin;
uniform float aspect, fov, landmark, elevationSpan, elevationTexel, clock;
uniform sampler2D elevation;

vec2 groundSampleRaw(vec2 p) {
  vec2 uv = clamp((p - elevationOrigin + 0.5 * elevationTexel) / elevationSpan, 0.0, 1.0);
  return textureLod(elevation, uv, 0.0).rg;
}

// Fast 4-tap hardware-accelerated Cubic B-Spline interpolation (Sigg & Hadwiger).
// All weights are strictly non-negative: eliminates 4m staircase steps, 8m grid creases,
// and 8-bit RG8 contour terracing with zero overshoot/ringing.
vec2 groundSampleSmooth(vec2 p) {
  vec2 texSize = vec2(elevationSpan / elevationTexel);
  vec2 invSize = vec2(1.0) / texSize;
  vec2 tc = (p - elevationOrigin) / elevationTexel;
  vec2 f = fract(tc);
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;

  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) * (1.0 / 6.0);
  vec2 w1 = (3.0 * f3 - 6.0 * f2 + 4.0) * (1.0 / 6.0);
  vec2 w2 = (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0) * (1.0 / 6.0);
  vec2 w3 = f3 * (1.0 / 6.0);

  vec2 s0 = w0 + w1;
  vec2 s1 = w2 + w3;
  vec2 t0 = (floor(tc) - 0.5 + w1 / s0) * invSize;
  vec2 t1 = (floor(tc) + 1.5 + w3 / s1) * invSize;

  vec2 c0 = vec2(0.5) * invSize;
  vec2 c1 = vec2(1.0) - c0;
  t0 = clamp(t0, c0, c1);
  t1 = clamp(t1, c0, c1);

  vec2 a00 = textureLod(elevation, vec2(t0.x, t0.y), 0.0).rg;
  vec2 a10 = textureLod(elevation, vec2(t1.x, t0.y), 0.0).rg;
  vec2 a01 = textureLod(elevation, vec2(t0.x, t1.y), 0.0).rg;
  vec2 a11 = textureLod(elevation, vec2(t1.x, t1.y), 0.0).rg;

  return mix(mix(a00, a10, s1.x), mix(a01, a11, s1.x), s1.y);
}

vec2 groundSample(vec2 p) {
  vec2 sm = groundSampleSmooth(p);
  vec2 raw = groundSampleRaw(p);
  // Keep blast craters crisp by blending toward raw bilinear inside scorch zones
  return mix(sm, raw, smoothstep(0.05, 0.30, max(sm.g, raw.g)));
}

float groundRawHeight(vec2 p) {
  return groundSample(p).r * ${TERRAIN_HEIGHT}.0;
}

float groundAt(vec2 p) {
  return max(${WATER_LEVEL.toFixed(1)}, groundRawHeight(p));
}

float microHash(vec2 p) {
  vec3 q = fract(p.xyx * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float microNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(microHash(i), microHash(i + vec2(1.0, 0.0)), f.x),
    mix(microHash(i + vec2(0.0, 1.0)), microHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  world = a + vec3(tileOrigin.x, 0.0, tileOrigin.y);
  if (landmark > 0.5) {
    normal = n;
    vScorch = aScorch;
    vRawH = world.y;
  } else {
    vec2 p = world.xz;
    vec2 s = groundSample(p);
    float rawH = s.r * ${TERRAIN_HEIGHT}.0;
    float baseY = max(${WATER_LEVEL.toFixed(1)}, rawH);
    vRawH = rawH;

    // Smooth central-difference normal over 8m half-span for crisp natural mountain ridges
    float hL = groundRawHeight(p - vec2(8.0, 0.0));
    float hR = groundRawHeight(p + vec2(8.0, 0.0));
    float hD = groundRawHeight(p - vec2(0.0, 8.0));
    float hU = groundRawHeight(p + vec2(0.0, 8.0));
    // Clamp below water level only on dry-to-dry faces; preserve bank slope into the water
    float dx = max(${WATER_LEVEL.toFixed(1)} - 0.5, hR) - max(${WATER_LEVEL.toFixed(1)} - 0.5, hL);
    float dz = max(${WATER_LEVEL.toFixed(1)} - 0.5, hU) - max(${WATER_LEVEL.toFixed(1)} - 0.5, hD);
    normal = normalize(vec3(-dx, 16.0, -dz));
    vScorch = s.g;

    float distCam = length(p - eye.xz);
    float dispFade = 1.0 - smoothstep(420.0, 1850.0, distCam);
    if (rawH <= ${WATER_LEVEL.toFixed(1)} + 0.02) {
      // Gentle multi-wave ocean/river vertex heave that tapers cleanly to zero at the shoreline
      float shoreFade = 1.0 - smoothstep(${WATER_LEVEL.toFixed(1)} - 2.6, ${WATER_LEVEL.toFixed(1)} + 0.02, rawH);
      float wave = sin(p.x * 0.042 + clock * 1.35) * cos(p.y * 0.036 - clock * 1.05) * 0.34
                 + sin((p.x * 0.78 - p.y * 0.62) * 0.088 - clock * 1.95) * 0.14;
      baseY += wave * shoreFade * dispFade;
    } else {
      // Subtle ridged rock crag relief on steep mountain slopes (kept grounded within ~1-2m)
      float slope = 1.0 - max(0.0, normal.y);
      float ridge1 = 1.0 - abs(microNoise(p * 0.038) * 2.0 - 1.0);
      float ridge2 = 1.0 - abs(microNoise(p * 0.086 + vec2(13.7, 29.1)) * 2.0 - 1.0);
      float crag = (ridge1 * 0.65 + ridge2 * 0.35 - 0.5) * 2.4;
      float rockLift = crag * smoothstep(0.18, 0.55, slope) * smoothstep(22.0, 68.0, baseY);
      float rimUplift = smoothstep(0.05, 0.35, s.g) * (1.0 - smoothstep(0.45, 0.92, s.g)) * 1.45;
      baseY += (rockLift + rimUplift) * dispFade;
    }
    world.y = baseY;
  }
  direction = world - eye;
  float z = dot(direction, front);
  gl_Position = vec4(dot(direction, right) / (aspect * fov), dot(direction, up) / fov, (z - 1.0) * 0.999, z);
}`;

const surfaceFragment = `#version 300 es
precision highp float;
precision highp int;
in vec3 world, direction, normal;
in float vScorch, vRawH;
out vec4 color;

uniform vec3 jet;
uniform vec2 elevationOrigin, viewportSize;
uniform float landmark, elevationSpan, elevationTexel, hdr, clipY, isReflection, hasReflection;
uniform int map;
uniform sampler2D elevation;
uniform sampler2D reflectionMap;

${SHADER_NOISE_GLSL}
${SHADER_PBR_GLSL}
${SHADER_TONEMAP_GLSL}
${SHADER_WATER_GLSL}
${SHADER_ATMOSPHERE_GLSL}
${SHADER_PCSS_GLSL}

// Analytical river centerline & flow tangent matching shared/regions.js riverX(z).
float riverCenterX(float z) {
  return sin(z * 0.0028) * 146.0 + sin(z * 0.0065) * 51.0 + sin(z * 0.0011) * 202.0;
}
float riverSlopeX(float z) {
  return cos(z * 0.0028) * 146.0 * 0.0028
       + cos(z * 0.0065) * 51.0 * 0.0065
       + cos(z * 0.0011) * 202.0 * 0.0011;
}

// Fast 4-tap Cubic B-Spline elevation lookup for smooth shoreline & optical water depth.
vec2 elevationSmooth(vec2 p) {
  vec2 texSize = vec2(elevationSpan / elevationTexel);
  vec2 invSize = vec2(1.0) / texSize;
  vec2 tc = (p - elevationOrigin) / elevationTexel;
  vec2 f = fract(tc);
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;

  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) * (1.0 / 6.0);
  vec2 w1 = (3.0 * f3 - 6.0 * f2 + 4.0) * (1.0 / 6.0);
  vec2 w2 = (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0) * (1.0 / 6.0);
  vec2 w3 = f3 * (1.0 / 6.0);

  vec2 s0 = w0 + w1;
  vec2 s1 = w2 + w3;
  vec2 t0 = (floor(tc) - 0.5 + w1 / s0) * invSize;
  vec2 t1 = (floor(tc) + 1.5 + w3 / s1) * invSize;

  vec2 c0 = vec2(0.5) * invSize;
  vec2 c1 = vec2(1.0) - c0;
  t0 = clamp(t0, c0, c1);
  t1 = clamp(t1, c0, c1);

  vec2 a00 = textureLod(elevation, vec2(t0.x, t0.y), 0.0).rg;
  vec2 a10 = textureLod(elevation, vec2(t1.x, t0.y), 0.0).rg;
  vec2 a01 = textureLod(elevation, vec2(t0.x, t1.y), 0.0).rg;
  vec2 a11 = textureLod(elevation, vec2(t1.x, t1.y), 0.0).rg;

  return mix(mix(a00, a10, s1.x), mix(a01, a11, s1.x), s1.y);
}

// Compute realistic slope-aligned mountain surface detail:
// multi-scale ridged rock + vertical rainwater erosion gullies + strata steps.
float terrainReliefField(vec2 p, float h, vec3 baseN, float slope, float detail, float macroWarp) {
  float ridge = ridgedFbm2(p * 0.044 + vec2(macroWarp * 0.9, -macroWarp * 0.7));

  // Contour-projected domain so gullies/scree chutes run vertically down steep mountain flanks!
  vec2 horiz = baseN.xz;
  float hLen = length(horiz);
  vec2 dirSlope = hLen > 0.02 ? horiz / hLen : vec2(1.0, 0.0);
  vec2 dirContour = vec2(-dirSlope.y, dirSlope.x);
  float gullyCoord = dot(p, dirContour) * 0.068 + macroWarp * 4.5 + vnoise(p * 0.015) * 1.4;
  float chute1 = 1.0 - abs(sin(gullyCoord * 2.1 + vnoise(vec2(gullyCoord, h * 0.045)) * 1.6));
  float chute2 = 1.0 - abs(vnoise(vec2(dot(p, dirContour) * 0.14, h * 0.022)) * 2.0 - 1.0);
  float gullies = (chute1 * 0.55 + chute2 * 0.45) * smoothstep(0.14, 0.52, slope);

  // Subtle horizontal sedimentary strata relief strongest in Ember Canyon
  float strataFreq = map == 0 ? 0.24 : 0.11;
  float strataWarp = macroWarp * 5.2 + ridge * 1.8;
  float strata = sin(h * strataFreq + strataWarp) * 0.5 + 0.5;
  float strataStep = pow(strata, 2.2) * smoothstep(0.18, 0.55, slope) * (map == 0 ? 0.85 : 0.22);

  return (ridge * 0.58 - gullies * 0.42 + strataStep * 0.34) * detail;
}

// Compute dry terrain PBR properties for a point & normal (reused for shoreline wet bed blending).
void evalTerrainMaterial(
  vec3 p,
  vec3 baseNormal,
  float slope,
  float dist,
  float footprint,
  float detail,
  float scorch,
  float isNight,
  vec3 V,
  vec3 sunDir,
  out vec3 outNormal,
  out vec3 outAlbedo,
  out float outRoughness,
  out float outMetallic,
  out float outCavity,
  out vec3 outEmission,
  out vec3 outSss
) {
  outNormal = baseNormal;
  outEmission = vec3(0.0);
  outSss = vec3(0.0);
  outMetallic = 0.0;
  outCavity = 1.0;

  // 2-frequency domain-warped geological variation to break up large faces at 80m..1500m
  vec2 warpOff = vec2(
    fbm2Fast(p.xz * 0.0024 + vec2(3.1, -5.7)),
    fbm2Fast(p.xz * 0.0024 + vec2(-8.3, 2.9))
  );
  float macroA = fbm2Fast(p.xz * 0.0038 + warpOff * 1.6);
  float macroB = fbm2Fast(p.xz * 0.0115 - warpOff * 1.2 + vec2(14.2, -9.8));
  float stone = fbm2Fast(p.xz * 0.028 + macroA * 1.45);
  float micro = vnoise(p.xz * 0.16 + vec2(p.y * 0.03, -p.y * 0.02)) - 0.5;
  float microFade = 1.0 - smoothstep(2.0, 16.0, footprint);
  float tileVar = mix(0.86, 1.14, macroA * 0.6 + macroB * 0.4);

  // Slope-aligned erosion gully + ridged rock + strata analytical micro-normals (skip distant & water reflection pixels!)
  float hC = 0.0;
  if (detail > 0.04 && isReflection < 0.5) {
    hC = terrainReliefField(p.xz, p.y, baseNormal, slope, detail, macroA);
    float eps = clamp(0.35 + footprint * 0.35, 0.35, 2.5);
    float hX = terrainReliefField(p.xz + vec2(eps, 0.0), p.y, baseNormal, slope, detail, macroA);
    float hZ = terrainReliefField(p.xz + vec2(0.0, eps), p.y, baseNormal, slope, detail, macroA);
    float bumpStrength = (0.55 + 0.72 * smoothstep(0.14, 0.55, slope)) * detail;
    vec2 dH = vec2(hC - hX, hC - hZ) / eps;
    outNormal = normalize(baseNormal + vec3(dH.x, 0.0, dH.y) * bumpStrength * 2.15);
  }

  // Recalculate effective slope with sculpted micro-normal for crisp rock/snow/moss splatting
  float detSlope = 1.0 - max(0.0, outNormal.y);
  // Subtle crevice cavity darkening from relief depression
  outCavity = clamp(0.76 + hC * 0.44, 0.62, 1.08);

  // Vertical rain-streak / gully wear mask (skip extra fbm octave in water reflections)
  float streak = macroB;
  if (isReflection < 0.5) {
    vec2 hDir = length(baseNormal.xz) > 0.02 ? normalize(baseNormal.xz) : vec2(1.0, 0.0);
    float streakCoord = dot(p.xz, vec2(-hDir.y, hDir.x)) * 0.052 + macroA * 3.8;
    streak = fbm2Fast(vec2(streakCoord, p.y * 0.012));
  }

  if (map == 0) {
    // Ember Canyon: stratified iron-oxide terracotta / burnt sienna / sandstone + dark basalt ridges + ochre talus dust
    float layerPos = p.y * 0.068 + macroA * 3.8 + macroB * 1.4;
    float fineBand = sin(layerPos * 2.7 + stone * 1.8) * 0.5 + 0.5;
    float medBand = fbm2Fast(vec2(layerPos * 0.55, dot(p.xz, vec2(0.6, -0.8)) * 0.0028));
    float ironBand = smoothstep(0.45, 0.85, sin(layerPos * 1.15 - macroB * 2.2) * 0.5 + 0.5);

    vec3 deepRust = vec3(0.28, 0.078, 0.036);
    vec3 terracotta = vec3(0.64, 0.21, 0.088);
    vec3 warmSandstone = vec3(0.78, 0.40, 0.19);
    vec3 paleBuff = vec3(0.68, 0.48, 0.31);
    vec3 darkBasalt = vec3(0.075, 0.064, 0.066);
    vec3 ochreDust = vec3(0.56, 0.35, 0.17);

    // Rich horizontal sedimentary rock layering
    vec3 cliffRock = mix(deepRust, terracotta, medBand);
    cliffRock = mix(cliffRock, warmSandstone, fineBand * 0.62);
    cliffRock = mix(cliffRock, paleBuff, smoothstep(0.68, 0.94, medBand) * 0.45);
    // Iron-oxide dark staining streaks down steep faces
    cliffRock = mix(cliffRock, deepRust * 0.55, ironBand * smoothstep(0.22, 0.52, detSlope) * 0.42);
    cliffRock *= 0.82 + 0.32 * streak;

    // Dark volcanic basalt along jagged upper crests & sheer ridges
    float basaltMask = clamp(
      smoothstep(0.42, 0.66, detSlope + (stone - 0.5) * 0.22) * smoothstep(95.0, 290.0, p.y)
      + smoothstep(370.0, 520.0, p.y + (macroA - 0.5) * 90.0) * 0.72,
      0.0, 1.0
    );

    // Wind-blown warm ochre desert dust / scree talus accumulating on gentle ledges & canyon floor
    float ledgeDust = (1.0 - smoothstep(0.06, 0.29, detSlope + (stone - 0.5) * 0.16));
    float floorDust = 1.0 - smoothstep(14.0, 62.0, p.y + (macroB - 0.5) * 26.0);
    float dustMask = clamp(max(ledgeDust * 0.78, floorDust * 0.88), 0.0, 1.0);

    outAlbedo = mix(cliffRock, darkBasalt, basaltMask * 0.78);
    outAlbedo = mix(outAlbedo, mix(ochreDust, vec3(0.44, 0.24, 0.12), macroB), dustMask);
    outRoughness = mix(mix(0.76, 0.90, dustMask), 0.68, basaltMask);

    // Subtle ember glow drifting near volcano flanks at night
    if (isNight > 0.5 && length(p.xz) < 620.0) {
      float emberSpore = smoothstep(0.74, 0.97, vnoise(p.xz * 0.045 + vec2(0.0, -clock * 0.18)));
      outEmission += vec3(1.15, 0.28, 0.04) * emberSpore * (1.0 - smoothstep(180.0, 620.0, length(p.xz))) * 0.40;
    }
  } else if (map == 2) {
    // Verdant Vale: lush multi-tone emerald/olive/mossy alpine meadows + grey-brown granite cliffs + river cobbles
    float moisture = clamp(
      (1.0 - smoothstep(12.0, 135.0, p.y)) * 0.65
      + (1.0 - smoothstep(0.0, 0.35, baseNormal.y)) * 0.15
      + (macroA - 0.5) * 0.55,
      0.0, 1.0
    );
    vec3 deepMoss = vec3(0.022, 0.068, 0.026);
    vec3 richEmerald = vec3(0.052, 0.148, 0.036);
    vec3 oliveMeadow = vec3(0.145, 0.235, 0.058);
    vec3 sunlitGrass = vec3(0.215, 0.295, 0.072);
    vec3 dampHumus = vec3(0.058, 0.048, 0.028);

    // Break up meadows organically with conifer duff, olive patches & mossy hollows
    vec3 meadow = mix(deepMoss, richEmerald, smoothstep(0.22, 0.78, macroB * 0.62 + stone * 0.38));
    meadow = mix(meadow, oliveMeadow, smoothstep(0.38, 0.80, macroA * 0.65 + (1.0 - moisture) * 0.45));
    meadow = mix(meadow, sunlitGrass, smoothstep(0.58, 0.90, stone * 0.6 + macroA * 0.4) * (1.0 - moisture * 0.5));
    meadow = mix(meadow, dampHumus, smoothstep(0.62, 0.92, moisture) * (1.0 - smoothstep(10.0, 38.0, p.y)) * 0.45);

    // Realistic cool grey-brown weathered granite cliffs with subtle vertical streaks & moss ledges
    vec3 slateGranite = vec3(0.088, 0.095, 0.098);
    vec3 warmGranite = vec3(0.21, 0.195, 0.172);
    vec3 lichen = vec3(0.16, 0.19, 0.095);
    vec3 cliffRock = mix(slateGranite, warmGranite, smoothstep(0.22, 0.78, stone * 0.55 + streak * 0.45));
    cliffRock *= 0.78 + 0.36 * streak;
    float mossLedge = smoothstep(0.55, 0.82, outNormal.y) * smoothstep(0.25, 0.75, moisture) * 0.58;
    cliffRock = mix(cliffRock, mix(deepMoss, lichen, macroB), mossLedge);

    float cliffMask = smoothstep(0.20, 0.44, detSlope + (stone - 0.5) * 0.18);
    float alpineLine = smoothstep(265.0, 420.0, p.y + (macroA - 0.5) * 95.0);
    float rockMask = clamp(max(cliffMask, alpineLine * 0.92), 0.0, 1.0);

    // Subtle alpine dusting of pale rock scree / high-peak frost above 430m
    vec3 highScree = mix(vec3(0.24, 0.25, 0.24), vec3(0.46, 0.50, 0.52), smoothstep(445.0, 565.0, p.y));
    float highMask = smoothstep(420.0, 535.0, p.y + (macroB - 0.5) * 70.0) * (1.0 - detSlope * 0.55);

    // Damp river pebble / cobble / silt bank transitioning above water level (skip 9-tap worley2 far away / in reflections)
    float cobble = macroB;
    if (detail > 0.04 && microFade > 0.04 && isReflection < 0.5) {
      vec2 pebbleW = worley2(p.xz * 0.48 + vec2(macroB * 1.3));
      cobble = smoothstep(0.18, 0.82, 1.0 - pebbleW.x);
    }
    vec3 silt = vec3(0.24, 0.20, 0.145);
    vec3 pebbleCol = mix(vec3(0.16, 0.15, 0.135), vec3(0.36, 0.32, 0.26), macroB);
    vec3 bankCol = mix(silt, pebbleCol, cobble * (0.45 + 0.55 * detail));
    float bankMask = (1.0 - smoothstep(10.8, 17.5, p.y + (stone - 0.5) * 4.5)) * (1.0 - smoothstep(0.38, 0.62, detSlope));

    outAlbedo = mix(meadow, cliffRock, rockMask);
    outAlbedo = mix(outAlbedo, highScree, highMask * 0.55);
    outAlbedo = mix(outAlbedo, bankCol, bankMask);
    outRoughness = mix(mix(0.86, 0.72, rockMask), mix(0.82, 0.56, cobble), bankMask);

    // Subtle glowing moss spores along damp riverbanks at night/aurora
    if (isNight > 0.5 && p.y < 30.0) {
      float mossGlow = smoothstep(0.78, 0.97, vnoise(p.xz * 0.095 + vec2(clock * 0.06, -clock * 0.05)));
      outEmission += vec3(0.06, 0.78, 0.64) * mossGlow * (1.0 - smoothstep(12.0, 30.0, p.y)) * 0.38;
    }
  } else {
    // Frostline Reach: exposed charcoal-blue alpine granite cliffs + wind-sculpted sparkling snow
    // + soft cyan-blue subsurface scattering + frozen meltwater ice sheen in hollows
    vec3 darkGranite = vec3(0.055, 0.072, 0.102);
    vec3 blueGranite = vec3(0.145, 0.175, 0.225);
    vec3 cliffRock = mix(darkGranite, blueGranite, smoothstep(0.18, 0.80, stone * 0.58 + streak * 0.42));
    cliffRock *= 0.76 + 0.38 * streak;

    // Wind-drift streaks across snowfields
    float windStreak = fbm2Fast(vec2(p.x * 0.032 + p.z * 0.014, p.z * 0.088 - p.x * 0.036));
    float snowHeight = smoothstep(24.0, 118.0, p.y + (macroA - 0.5) * 68.0 + (windStreak - 0.5) * 28.0);
    float snowSlope = 1.0 - smoothstep(0.24, 0.54, detSlope + (stone - 0.5) * 0.18);
    float snowMask = clamp(snowHeight * snowSlope, 0.0, 1.0);
    // Faint frost clinging to sheltered cliff ledges
    float creviceFrost = smoothstep(0.58, 0.88, streak) * (1.0 - snowMask) * smoothstep(55.0, 180.0, p.y) * 0.28;

    vec3 snowLit = vec3(0.84, 0.90, 0.98);
    vec3 snowHollow = vec3(0.58, 0.73, 0.88);
    vec3 snowCol = mix(snowHollow, snowLit, clamp(0.45 + 0.55 * windStreak, 0.0, 1.0));

    // Delicate frozen meltwater / glacier ice sheen in shaded hollows & lower basins
    float shadeHollow = (1.0 - max(0.0, dot(outNormal, sunDir))) * smoothstep(0.05, 0.30, detSlope);
    float icePatch = smoothstep(0.60, 0.86, macroB) * clamp((1.0 - smoothstep(14.0, 145.0, p.y)) * 0.75 + shadeHollow * 0.55, 0.0, 1.0);
    vec3 iceCol = vec3(0.24, 0.44, 0.62);

    outAlbedo = mix(cliffRock, snowCol, max(snowMask, creviceFrost));
    outAlbedo = mix(outAlbedo, iceCol, icePatch * (1.0 - snowMask * 0.65) * 0.52);
    outRoughness = mix(mix(0.76, 0.44, snowMask), 0.17, icePatch * (1.0 - snowMask * 0.55));
    outMetallic = icePatch * 0.06;

    // Fresh powder snow micro-sparkle sun glints
    vec3 H = normalize(V + sunDir);
    float glintCell = hash21(floor(p.xz * 2.2) + floor(V.xz * 3.5));
    float sparkle = pow(clamp(glintCell * max(0.0, dot(outNormal, H)), 0.0, 1.0), 18.0);
    outEmission += vec3(1.15, 1.30, 1.55) * sparkle * snowMask * detail * (1.0 - isNight * 0.85) * 1.45;

    // Soft cyan-blue subsurface scattering on sunlit snow crests & glacier walls
    float sss = pow(clamp(dot(V, -sunDir) * 0.5 + 0.5, 0.0, 1.0), 2.8) * snowMask * max(0.0, 0.35 + 0.65 * outNormal.y);
    outSss = vec3(0.18, 0.52, 0.88) * sss * 0.38;
  }

  outAlbedo = max(vec3(0.008), outAlbedo * tileVar * outCavity + (stone - 0.5) * 0.055 * detail + micro * 0.065 * microFade);

  // Shoreline wet collar: darken rock/sand/pebbles & drop roughness within 0..2.2m above WATER_LEVEL
  float aboveWater = p.y - ${WATER_LEVEL.toFixed(1)};
  if (aboveWater < 2.6) {
    float wet = (1.0 - smoothstep(0.0, 2.2, max(0.0, aboveWater))) * smoothstep(-0.2, 0.05, aboveWater + 0.15);
    float wetNoise = 0.72 + 0.28 * fbm2Fast(p.xz * 0.18);
    float wetAmt = clamp(wet * wetNoise, 0.0, 1.0);
    outAlbedo = mix(outAlbedo, outAlbedo * 0.48, wetAmt);
    outRoughness = mix(outRoughness, 0.14, wetAmt * 0.88);
  }

  // Verdant Vale asphalt road to Canopy Labs
  if (map == 2 && p.x >= 292.0 && p.x < 504.0 && p.z < -140.0 && p.z > -398.0) {
    vec2 delta = p.xz - vec2(292.0, -222.0);
    float offset = delta.y < 0.0 ? abs(length(delta) - 138.0) : abs(delta.x - 138.0);
    float stripe = (1.0 - smoothstep(0.35, 1.2, offset)) * 0.65 + (1.0 - smoothstep(0.25, 0.9, abs(offset - 11.5)));
    vec3 road = mix(vec3(0.062, 0.072, 0.086) + micro * 0.025, vec3(0.76, 0.64, 0.32), stripe);
    float rMask = 1.0 - smoothstep(14.0, 16.0, offset + micro);
    outAlbedo = mix(outAlbedo, road, rMask);
    outRoughness = mix(outRoughness, 0.64, rMask);
  }

  // Decal projection: blast scorch rings, ember craters, fractured dark ice
  if (scorch > 0.005) {
    float scorchBreakup = fbm2Fast(p.xz * 0.13) * 0.36 + fbm2Fast(p.xz * 0.37) * 0.18;
    float charMask = smoothstep(0.04, 0.56, scorch + (scorchBreakup - 0.22) * scorch);
    float coreMask = smoothstep(0.42, 0.94, scorch + (scorchBreakup - 0.24) * 0.45);
    if (map == 0) {
      vec3 soot = mix(vec3(0.015, 0.011, 0.01), vec3(0.04, 0.025, 0.02), scorchBreakup);
      outAlbedo = mix(outAlbedo, soot, charMask * 0.92);
      outRoughness = mix(outRoughness, 0.94, charMask);
      float hotCracks = pow(clamp(1.0 - abs(2.0 * fbm2Fast(p.xz * 0.26) - 1.0), 0.0, 1.0), 1.8);
      vec3 ember = mix(vec3(1.5, 0.24, 0.02), vec3(3.1, 1.15, 0.14), hotCracks);
      outEmission += ember * coreMask * (0.45 + hotCracks * 0.85) * (0.86 + 0.14 * sin(clock * 3.1 + p.x * 0.08));
    } else if (map == 2) {
      outAlbedo = mix(outAlbedo, vec3(0.022, 0.017, 0.012), charMask);
      outRoughness = mix(outRoughness, 0.95, charMask);
    } else {
      float fracture = pow(clamp(1.0 - abs(2.0 * fbm2Fast(p.xz * 0.24) - 1.0), 0.0, 1.0), 2.0);
      vec3 darkIce = mix(vec3(0.032, 0.072, 0.12), vec3(0.068, 0.14, 0.22), fracture);
      vec3 basalt = mix(vec3(0.018, 0.022, 0.032), vec3(0.04, 0.048, 0.065), scorchBreakup);
      outAlbedo = mix(outAlbedo, darkIce, charMask * 0.86);
      outAlbedo = mix(outAlbedo, basalt, coreMask * 0.88);
      outRoughness = mix(outRoughness, 0.34, charMask * (1.0 - coreMask));
    }
  }
}

void main() {
  // Compute ALL screen derivatives & unconditional LOD lookups before any early return/discard.
  vec3 p = world;
  vec3 dPdx = dFdx(p);
  vec3 dPdy = dFdy(p);
  float footprint = length(fwidth(p.xz));
  vec2 elevUv = clamp((p.xz - elevationOrigin + 0.5 * elevationTexel) / elevationSpan, 0.0, 1.0);
  vec2 elevSm = elevationSmooth(p.xz);
  vec2 elevRaw = textureLod(elevation, elevUv, 0.0).rg;
  vec2 elevSample = mix(elevSm, elevRaw, smoothstep(0.05, 0.30, max(elevSm.g, elevRaw.g)));

  if (clipY > -1e4 && p.y < clipY + (isReflection > 0.5 ? 0.06 : 0.0)) discard;

  float dist = length(direction);
  vec3 ray = direction / max(dist, 1.0);
  vec3 V = -ray;
  vec3 sky = computeSkyRadiance(ray, false);
  float fogFast = smoothstep(atmo == 3 ? 1750.0 : 2750.0, 4100.0, dist);
  if (fogFast > 0.998) {
    vec3 outSky = hdr < 0.5 ? linearToSrgb(acesFilm(sky)) : sky;
    color = vec4(outSky, 1.0);
    return;
  }

  vec3 surfaceNormal = normalize(normal);
  if (landmark < 0.5) {
    vec3 facet = cross(dPdx, dPdy);
    if (dot(facet, facet) > 0.00001) {
      facet = normalize(facet);
      if (facet.y < 0.0) facet = -facet;
      // Blend only lightly so smooth B-spline mountain contours never look faceted
      surfaceNormal = normalize(mix(surfaceNormal, facet, 0.12 * (1.0 - smoothstep(4.0, 20.0, footprint))));
    }
  }

  float slope = 1.0 - max(0.0, surfaceNormal.y);
  float detail = 1.0 - smoothstep(380.0, 2300.0, dist);
  float scorch = landmark > 0.5 ? vScorch : elevSample.g;
  float jitter = hash21(floor(gl_FragCoord.xy));
  float isNight = float(atmo == 2 || atmo == 4 || night > 0.5);
  vec3 sunDir = computeSunDir();
  float rawH = landmark < 0.5 ? elevSample.r * ${TERRAIN_HEIGHT}.0 : vRawH;

  // Lighting palette: rich cool-sky shadow bounce vs crisp warm directional sun
  vec3 sunRadiance = vec3(2.65, 2.28, 1.76);
  vec3 skyIbl = vec3(0.24, 0.42, 0.72);
  vec3 gndIbl = vec3(0.095, 0.088, 0.078);
  if (atmo == 1) {
    sunRadiance = vec3(3.05, 1.56, 0.76);
    skyIbl = vec3(0.36, 0.27, 0.40);
    gndIbl = vec3(0.15, 0.08, 0.055);
  } else if (atmo == 3) {
    sunRadiance = vec3(0.54, 0.65, 0.76);
    skyIbl = vec3(0.20, 0.27, 0.34);
    gndIbl = vec3(0.068, 0.078, 0.092);
  } else if (isNight > 0.5) {
    sunRadiance = vec3(0.34, 0.50, 0.84);
    skyIbl = vec3(0.045, 0.085, 0.165);
    gndIbl = vec3(0.014, 0.020, 0.034);
  }

  vec3 lit;
  bool isWater = landmark < 0.5 && p.y <= ${WATER_LEVEL.toFixed(1)} + 0.85 && rawH <= ${WATER_LEVEL.toFixed(1)} + 0.18;

  if (landmark > 0.5 && map == 0) {
    // Ashmouth Caldera: rugged dark obsidian/basalt outside, glowing molten lava strictly inside bowl & sharp cracks
    vec2 q = p.xz - vec2(${VOLCANO.x}.0, ${VOLCANO.z}.0);
    float rad = length(q);
    float warp = fbm2Fast(q * 0.018 + vec2(p.y * 0.009, -p.y * 0.007)) * 2.4;
    float crackA = 1.0 - abs(2.0 * fbm2Fast(q * 0.042 + vec2(warp, p.y * 0.034)) - 1.0);
    float crackB = 1.0 - abs(2.0 * fbm2Fast(q * 0.071 - vec2(p.y * 0.028, warp)) - 1.0);
    float veins = pow(clamp(crackA * crackB * 1.44, 0.0, 1.0), 5.2);
    float mCaust = magmaCaustics(q + vec2(warp * 6.0), clock);

    vec3 basalt = mix(vec3(0.032, 0.028, 0.033), vec3(0.115, 0.086, 0.082), smoothstep(20.0, 350.0, p.y));
    basalt *= 0.82 + 0.34 * fbm2Fast(p.xz * 0.036 + p.y * 0.024);
    float roughness = mix(0.84, 0.50, veins);

    vec2 nGrad = vec2(
      fbm2Fast(p.xz * 0.08 + vec2(0.4, 0.0)) - fbm2Fast(p.xz * 0.08 - vec2(0.4, 0.0)),
      fbm2Fast(p.xz * 0.08 + vec2(0.0, 0.4)) - fbm2Fast(p.xz * 0.08 - vec2(0.0, 0.4))
    );
    surfaceNormal = normalize(surfaceNormal + vec3(nGrad.x, 0.0, nGrad.y) * 0.62 * detail);

    // Strictly gate molten lava glow to inner caldera bowl, ceiling overhangs, and razor-sharp deep fissures
    float insideBowl = clamp(smoothstep(0.08, 0.48, -surfaceNormal.y) + (1.0 - smoothstep(82.0, 140.0, rad)), 0.0, 1.0);
    float deepCrackGlow = smoothstep(0.55, 0.92, veins) * (1.0 - smoothstep(135.0, 225.0, rad)) * 0.25;
    float pulse = 0.84 + 0.16 * sin(clock * 2.1 + p.y * 0.04 + warp);
    vec3 emission = mix(vec3(1.5, 0.22, 0.02), vec3(3.0, 0.92, 0.10), veins)
                  * veins * clamp(insideBowl + deepCrackGlow, 0.0, 1.0) * pulse * (0.48 + 0.52 * detail);

    // Molten lava lake floor with dual-phase flow map + magma caustics
    if (p.y < 64.0 && rad < 142.0) {
      vec2 radialDir = rad > 1.0 ? q / rad : vec2(1.0, 0.0);
      vec2 swirl = vec2(-radialDir.y, radialDir.x) * 0.55 + radialDir * 0.25;
      float ph;
      vec2 flowSample = sampleFlowDual(q * 0.032, swirl * 0.9, clock, 0.14, ph);
      float molten = smoothstep(0.24, 0.72, flowSample.x * 0.65 + mCaust * 0.45);
      basalt = mix(vec3(0.035, 0.018, 0.018), basalt, smoothstep(55.0, 64.0, p.y));
      roughness = mix(0.28, roughness, smoothstep(55.0, 64.0, p.y));
      emission += mix(vec3(1.6, 0.22, 0.015), vec3(3.6, 1.42, 0.16), molten) * (0.76 + molten * 0.88);
    }

    if (scorch > 0.02) {
      float blastCrack = 1.0 - abs(2.0 * fbm2Fast(p.xz * 0.18 + p.y * 0.11) - 1.0);
      basalt = mix(basalt, vec3(0.020, 0.015, 0.015), smoothstep(0.04, 0.65, scorch) * 0.88);
      emission += mix(vec3(1.6, 0.25, 0.02), vec3(3.2, 1.25, 0.16), blastCrack)
                * smoothstep(0.32, 0.95, scorch) * (0.55 + blastCrack * 0.85);
    }

    vec2 axis = abs(q);
    if (min(axis.x, axis.y) > 33.0 && min(axis.x, axis.y) < 51.0 && abs(p.y - ${VOLCANO.tunnelAltitude}.0) < 12.0) {
      float strip = 1.0 - smoothstep(2.0, 6.0, abs(mod(max(axis.x, axis.y), 35.0) - 17.5));
      emission += vec3(2.4, 0.72, 0.16) * strip * 0.9 * detail;
    }

    if (p.y < 68.0 && rad < 34.0) {
      float ring = smoothstep(24.0, 25.5, rad) * (1.0 - smoothstep(28.5, 30.0, rad));
      float hBar = (step(abs(q.x), 7.5) * step(abs(abs(q.y) - 5.5), 1.6))
                 + (step(abs(q.y), 7.0) * step(abs(q.x), 1.6));
      float decal = clamp(ring + hBar * 0.85, 0.0, 1.0);
      emission += vec3(0.18, 1.65, 1.25) * decal * 0.55;
    }

    float visibility = pcssShadow(p, jitter) * mix(0.76, 1.0, smoothstep(0.18, 0.68, vnoise(p.xz * 0.0017 + vec2(clock * 0.005, clock * 0.001))));
    vec3 direct = evalPbrLight(surfaceNormal, V, sunDir, basalt, roughness, 0.0, sunRadiance * visibility);
    vec3 ambient = evalHemiIbl(surfaceNormal, V, basalt, roughness, 0.0, skyIbl, gndIbl);
    lit = direct + ambient + emission;
  } else if (landmark > 0.5 && map == 1) {
    // Glacier Vault: obsidian, snow cap, crystalline ice caustics, SSS & bioluminescent crystal glow
    vec2 q = p.xz - vec2(${GLACIER_VAULT.x}.0, ${GLACIER_VAULT.z}.0);
    float rad = length(q);
    float rockNoise = fbm2Fast(p.xz * 0.032 + p.y * 0.018);
    float iceFacet = fbm2Fast(q * 0.048 - vec2(p.y * 0.022, -p.y * 0.019));
    float iCaust = iceCaustics(q + vec2(p.y * 0.35), clock);

    vec3 obsidian = mix(vec3(0.035, 0.048, 0.068), vec3(0.11, 0.135, 0.18), rockNoise);
    float inside = clamp(smoothstep(0.04, 0.45, -surfaceNormal.y) + (1.0 - smoothstep(95.0, 148.0, rad)), 0.0, 1.0);
    float snowCap = smoothstep(135.0, 295.0, p.y + (rockNoise - 0.5) * 44.0) * clamp(surfaceNormal.y * 1.15, 0.0, 1.0);
    float floorFrost = (1.0 - smoothstep(44.0, 78.0, p.y)) * (1.0 - smoothstep(80.0, 138.0, rad));
    float iceShelf = clamp(inside * (0.45 + iceFacet * 0.45) + floorFrost * 0.88, 0.0, 1.0);

    vec3 albedo = mix(obsidian, vec3(0.78, 0.89, 0.98), snowCap * 0.92);
    albedo = mix(albedo, mix(vec3(0.16, 0.48, 0.72), vec3(0.68, 0.90, 0.98), iceFacet), iceShelf * 0.84);
    float roughness = mix(mix(0.45, 0.58, snowCap), 0.13, iceShelf);
    float metallic = iceShelf * 0.08;

    float sss = pow(clamp(dot(V, -sunDir) * 0.5 + 0.5, 0.0, 1.0), 3.0) * max(0.0, 0.4 + 0.6 * surfaceNormal.y);
    vec3 sssGlow = vec3(0.16, 0.56, 0.92) * sss * (iceShelf * 0.70 + snowCap * 0.28);

    if (scorch > 0.02) {
      float fracture = pow(clamp(1.0 - abs(2.0 * fbm2Fast(p.xz * 0.21 + p.y * 0.14) - 1.0), 0.0, 1.0), 2.2);
      albedo = mix(albedo, mix(vec3(0.025, 0.04, 0.068), vec3(0.09, 0.18, 0.28), fracture), smoothstep(0.04, 0.75, scorch) * 0.9);
    }

    vec3 emission = vec3(0.14, 0.78, 1.18) * iCaust * iceShelf * (0.32 + 0.26 * isNight) * (0.4 + 0.6 * detail);
    vec2 axis = abs(q);
    if (min(axis.x, axis.y) > 34.0 && min(axis.x, axis.y) < 54.0 && abs(p.y - ${GLACIER_VAULT.tunnelAltitude}.0) < 14.0) {
      float strip = 1.0 - smoothstep(2.0, 6.0, abs(mod(max(axis.x, axis.y), 32.0) - 16.0));
      emission += vec3(0.32, 1.65, 2.2) * strip * 0.95 * detail;
    }

    float visibility = pcssShadow(p, jitter) * mix(0.76, 1.0, smoothstep(0.18, 0.68, vnoise(p.xz * 0.0017 + vec2(clock * 0.005, clock * 0.001))));
    vec3 direct = evalPbrLight(surfaceNormal, V, sunDir, albedo, roughness, metallic, sunRadiance * visibility);
    vec3 ambient = evalHemiIbl(surfaceNormal, V, albedo, roughness, metallic, skyIbl, gndIbl);
    lit = direct + ambient + sssGlow * visibility + emission;
  } else if (isWater) {
    // Photorealistic Water: Beer-Lambert absorption + refracted shallow bed + subtle organic caustics
    // + 5-octave animated flow-advected wave normals + Schlick Fresnel planar reflections + GGX solar glints.
    float waterDepthMeters = max(0.0, ${WATER_LEVEL.toFixed(1)} - rawH);
    float pathLen = waterDepthMeters / max(V.y, 0.20);

    // Directional flow map (Alder River follows centerline tangent with faster center channel & bend eddies)
    vec2 flow = vec2(0.14, -0.09);
    float riverSpeed = 0.0;
    if (map == 2) {
      float rSlope = riverSlopeX(p.z);
      float rDist = abs(p.x - riverCenterX(p.z));
      float centerBoost = 1.0 - smoothstep(0.0, 92.0, rDist);
      riverSpeed = centerBoost * (0.45 + 0.55 * abs(rSlope));
      flow = normalize(vec2(rSlope, 1.0)) * (0.44 + 0.52 * centerBoost);
    }

    float choppiness = map == 2 ? (0.46 + 0.34 * riverSpeed) : (atmo == 3 ? 0.95 : 0.68);
    vec3 waterN = evalWaterNormal(p.xz, flow, clock, detail, choppiness);
    // Slightly flatten waves right along the very shallow water's edge
    waterN = normalize(mix(vec3(0.0, 1.0, 0.0), waterN, 0.28 + 0.72 * smoothstep(0.0, 0.9, waterDepthMeters)));

    // Per-map Beer-Lambert absorption coefficients & deep scattered water body color
    vec3 sigma = vec3(0.52, 0.22, 0.15);          // Ember Canyon: mineral canyon teal-blue
    vec3 deepScatter = vec3(0.012, 0.056, 0.088);
    if (map == 2) {
      sigma = vec3(0.58, 0.17, 0.14);             // Verdant Vale: deep alpine emerald-teal
      deepScatter = vec3(0.008, 0.054, 0.052);
    } else if (map == 1) {
      sigma = vec3(0.62, 0.28, 0.12);             // Frostline Reach: frigid arctic sapphire-slate
      deepScatter = vec3(0.009, 0.038, 0.112);
    }
    vec3 transmittance = exp(-sigma * pathLen);

    // Refracted shallow riverbed texture (visible smoothly through 0..4m water)
    vec2 refractUv = p.xz + waterN.xz * min(waterDepthMeters, 2.2) * 0.55;
    vec2 cobbleW = worley2(refractUv * 0.46);
    float bedVar = fbm2Fast(refractUv * 0.09);
    float cobble = smoothstep(0.18, 0.80, 1.0 - cobbleW.x);
    vec3 bedAlbedo = map == 0
      ? mix(vec3(0.24, 0.12, 0.065), vec3(0.42, 0.23, 0.12), bedVar)
      : map == 2
        ? mix(vec3(0.11, 0.105, 0.082), vec3(0.28, 0.25, 0.19), cobble * 0.65 + bedVar * 0.35)
        : mix(vec3(0.048, 0.068, 0.092), vec3(0.14, 0.175, 0.22), cobble * 0.5 + bedVar * 0.5);

    // Subtle organic sunlight caustics strictly on shallow bed (faded at depth, grazing angle, night & storm)
    float sunVis = 1.0 - isNight * 0.88;
    if (atmo == 3) sunVis *= 0.28;
    float grazingFade = pow(clamp(V.y, 0.0, 1.0), 0.72);
    float caust = waterCaustics(refractUv + flow * clock * 2.4, clock);
    float caustFade = exp(-waterDepthMeters * 0.58) * smoothstep(0.06, 0.45, waterDepthMeters)
                    * grazingFade * (0.35 + 0.65 * detail) * sunVis;
    vec3 caustCol = atmo == 1 ? vec3(1.15, 0.72, 0.38) : vec3(0.75, 0.94, 0.98);
    vec3 bedLit = bedAlbedo * (skyIbl * 1.15 + sunRadiance * 0.52 * sunVis)
                + caustCol * caust * caustFade * 0.46;

    // Deep volume scattered water lit by actual sky & sun irradiance (darkens naturally at night/storm!)
    vec3 waterIrrad = skyIbl * 1.35 + sunRadiance * 0.28 * (0.25 + 0.75 * max(0.0, sunDir.y));
    vec3 deepLit = deepScatter * waterIrrad * 2.2;
    vec3 waterBody = mix(deepLit, bedLit, transmittance);

    // Subtle lacy animated shoreline foam (never thick solid white stripes)
    float fbmFoamA = fbm2Fast(p.xz * 0.32 - flow * clock * 1.8);
    float fbmFoamB = vnoise(p.xz * 0.85 + vec2(clock * 0.55, -clock * 0.42));
    float lace = smoothstep(0.46, 0.82, fbmFoamA * 0.65 + fbmFoamB * 0.35);
    float lap = 0.65 + 0.35 * sin(waterDepthMeters * 11.0 - clock * 2.4 + fbmFoamA * 5.0);
    float shoreFoam = (1.0 - smoothstep(0.05, 0.82, waterDepthMeters)) * lace * lap * 0.62;
    // Delicate streaky whitewater along faster Alder River center bends
    float bendStreaks = 0.0;
    if (map == 2) {
      float streakN = fbm2Fast(vec2((p.x - riverCenterX(p.z)) * 0.16, p.z * 0.045 - clock * 0.85));
      bendStreaks = smoothstep(0.68, 0.92, streakN) * riverSpeed * smoothstep(0.4, 2.2, waterDepthMeters) * 0.32;
    }
    float foamMask = clamp(shoreFoam + bendStreaks, 0.0, 0.72) * (0.35 + 0.65 * detail);
    vec3 foamCol = vec3(0.84, 0.90, 0.93) * (skyIbl * 1.3 + sunRadiance * 0.38);
    waterBody = mix(waterBody, foamCol, foamMask);

    // Physical Schlick Fresnel (F0 = 0.02) + undistorted-brightness planar reflection FBO
    float NdotV = max(dot(waterN, V), 0.001);
    float fresnel = 0.02 + 0.98 * pow(1.0 - NdotV, 5.0);
    vec3 reflSky = computeSkyRadiance(reflect(ray, waterN), false);
    vec3 reflCol = reflSky;
    if (hasReflection > 0.5 && isReflection < 0.5) {
      vec2 baseUv = gl_FragCoord.xy / max(viewportSize, vec2(1.0));
      float distortAmp = 0.036 * (1.0 - smoothstep(180.0, 1750.0, dist)) * (0.35 + 0.65 * smoothstep(0.0, 1.2, waterDepthMeters));
      vec2 rUv = clamp(baseUv + waterN.xz * distortAmp, vec2(0.003), vec2(0.997));
      reflCol = textureLod(reflectionMap, rUv, 0.0).rgb;
    }

    // Dual-scale GGX solar micro-glints shimmering across moving ripples
    vec3 sunSkyDir = computeSkySunDir();
    vec3 H = normalize(V + sunSkyDir);
    float NdotH = max(dot(waterN, H), 0.0);
    float NdotL = max(dot(waterN, sunSkyDir), 0.0);
    float D_tight = ggxDistribution(NdotH, 0.038);
    float D_broad = ggxDistribution(NdotH, 0.14);
    float specAtten = (atmo == 3 ? 0.14 : (1.0 - isNight * 0.80)) * NdotL;
    vec3 glintTint = atmo == 1 ? vec3(3.4, 1.72, 0.68) : isNight > 0.5 ? vec3(0.65, 0.84, 1.25) : vec3(2.8, 2.38, 1.75);
    vec3 sunGlint = glintTint * (min(D_tight, 48.0) * 0.048 + D_broad * 0.018) * specAtten * (0.15 + 0.85 * fresnel);

    // Subtle bioluminescent shoreline algae at night / aurora on Verdant Vale
    vec3 waterEmis = vec3(0.0);
    if (map == 2 && (isNight > 0.5 || atmo == 3)) {
      float bioBand = (1.0 - smoothstep(0.05, 1.8, waterDepthMeters)) * smoothstep(0.02, 0.25, waterDepthMeters);
      float bioPulse = 0.62 + 0.38 * sin(clock * 1.4 + p.x * 0.07 + p.z * 0.05);
      float bioSpark = smoothstep(0.58, 0.92, vnoise(p.xz * 0.14 - flow * clock * 1.2));
      waterEmis = vec3(0.05, 0.92, 0.82) * bioBand * bioPulse * bioSpark * 0.68;
    }

    lit = mix(waterBody, reflCol, clamp(fresnel * 0.96, 0.0, 0.96)) + sunGlint + waterEmis;

    // Smooth per-pixel edge transition right at dry bank (rawH in [9.95..10.18])
    if (rawH > ${WATER_LEVEL.toFixed(1)} - 0.04) {
      float shoreBlend = smoothstep(${WATER_LEVEL.toFixed(1)} - 0.04, ${WATER_LEVEL.toFixed(1)} + 0.18, rawH);
      vec3 bankN, bankAlb, bankEmis, bankSss;
      float bankRough, bankMet, bankCav;
      evalTerrainMaterial(p, surfaceNormal, slope, dist, footprint, detail, scorch, isNight, V, sunDir,
                          bankN, bankAlb, bankRough, bankMet, bankCav, bankEmis, bankSss);
      vec3 bankLit = evalPbrLight(bankN, V, sunDir, bankAlb, bankRough, bankMet, sunRadiance)
                   + evalHemiIbl(bankN, V, bankAlb, bankRough, bankMet, skyIbl, gndIbl) * bankCav + bankEmis;
      lit = mix(lit, bankLit, shoreBlend);
    }
  } else {
    // Dry terrain PBR with erosion gullies, slope splatting, strata, snow sparkle & wet shoreline collar
    vec3 tNormal, tAlbedo, tEmission, tSss;
    float tRough, tMet, tCavity;
    evalTerrainMaterial(p, surfaceNormal, slope, dist, footprint, detail, scorch, isNight, V, sunDir,
                        tNormal, tAlbedo, tRough, tMet, tCavity, tEmission, tSss);

    // Terrain horizon shadow + PCSS directional shadow + subtle drifting cloud gobo (skip inside planar water reflection)
    float visibility = 1.0;
    if (isReflection < 0.5) {
      if (landmark < 0.5 && dist < 2650.0) {
        for (int i = 0; i < 6; i++) {
          float d = 20.0 * exp2(float(i) * 0.92);
          float hill = textureLod(elevation, elevUv + d * sunDir.xz / elevationSpan, 0.0).r * ${TERRAIN_HEIGHT}.0;
          visibility = min(visibility, smoothstep(-0.14, 0.09, (p.y + sunDir.y * d + 4.0 - hill) / d));
        }
        visibility = mix(visibility, 1.0, smoothstep(1750.0, 2650.0, dist));
      }
      visibility *= pcssShadow(p, jitter);
      float cloudGobo = vnoise(p.xz * 0.0017 + vec2(clock * 0.005, clock * 0.001));
      visibility *= mix(0.74, 1.0, smoothstep(0.18, 0.68, cloudGobo));
    }

    vec3 direct = evalPbrLight(tNormal, V, sunDir, tAlbedo, tRough, tMet, sunRadiance * visibility);
    vec3 ambient = evalHemiIbl(tNormal, V, tAlbedo, tRough, tMet, skyIbl, gndIbl) * tCavity;
    lit = direct + ambient + tSss * visibility + tEmission;
    surfaceNormal = tNormal;

    // Aurora subtle sky tint bounce on upward snow/meadow/rock faces
    if (atmo == 4) {
      lit += tAlbedo * vec3(0.05, 0.24, 0.22) * max(0.0, surfaceNormal.y);
    }
  }

  // Contact aircraft shadow on terrain & water below player jet
  vec2 jetSh = (p.xz - jet.xz + (jet.y - p.y) * vec2(0.18, -0.12)) / vec2(11.0, 15.0);
  float below = smoothstep(-1.0, 4.0, jet.y - p.y);
  lit *= 1.0 - (1.0 - smoothstep(0.5, 1.2, dot(jetSh, jetSh))) * 0.28 * below;

  // Height-stratified volumetric valley mist & aerial perspective
  lit = computeVolumetricFog(lit, p, ray, dist, sky);

  if (hdr < 0.5) {
    lit = linearToSrgb(acesFilm(lit));
  }
  color = vec4(lit, 1.0);
}`;

const pointVertex = `#version 300 es
precision highp float;
in vec3 a;
in vec3 c;
out vec3 col;
out float vDepth;
uniform vec3 eye, right, up, front, origin;
uniform vec3 axisX, axisY, axisZ;
uniform float aspect, fov, size, screenHeight;
void main() {
  vec3 world = origin + axisX * a.x + axisY * a.y + axisZ * a.z;
  vec3 d = world - eye;
  float z = dot(d, front);
  gl_Position = vec4(dot(d, right) / (aspect * fov), dot(d, up) / fov, (z - 1.0) * 0.999, z);
  gl_PointSize = clamp(size * screenHeight / (max(z, 1.0) * 2.0 * fov), 1.0, 140.0);
  if (z < 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  col = c;
  vDepth = z;
}`;

// Upgraded volumetric smoke, HDR fire/ember/shockwave/spark/mote particle shader + structure shader
const pointFragment = `#version 300 es
precision highp float;
in vec3 col;
in float vDepth;
out vec4 color;
uniform float night, tintStrength, emissive, opacity, softness, gate, fxKind, hdr, clock;
uniform vec3 tint;

${SHADER_NOISE_GLSL}
${SHADER_TONEMAP_GLSL}

void main() {
  if (gate > 0.5) {
    vec3 gCol = mix(col, tint * mix(0.74, 1.0, col.b), tintStrength);
    if (hdr > 0.5) {
      gCol = srgbToLinear(gCol) * 1.85;
    }
    color = vec4(gCol, clamp(opacity, 0.0, 1.0));
    return;
  }

  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  vec3 base = mix(col, tint * (0.48 + col.r * 0.52), tintStrength);
  float isHdr = step(0.5, hdr);

  // fxKind: 0 = structure dot, 1 = volumetric smoke puff, 2 = fire/explosion, 3 = spark/tracer/missile/flare, 4 = debris rock, 5 = shockwave/beacon
  if (fxKind < 0.5) {
    float dotMask = 1.0 - smoothstep(0.65, 1.0, r);
    vec3 sc = isHdr > 0.5 ? srgbToLinear(base) * (1.2 + max(0.0, emissive - 1.0)) : base;
    color = vec4(sc, dotMask * opacity);
  } else if (fxKind < 1.5) {
    // Volumetric FBM smoke puff with subtle top-lit shading
    float n = fbm2Fast(p * 2.2 + vec2(clock * 0.12, -clock * 0.09) + col.rg * 5.0);
    float body = smoothstep(1.0, 0.18, r + (n - 0.5) * 0.42);
    float shade = 0.62 + 0.38 * clamp(0.5 - p.y * 0.55 + n * 0.25, 0.0, 1.0);
    vec3 smokeCol = base * shade * mix(1.0, 0.46, night);
    if (isHdr > 0.5) smokeCol = srgbToLinear(smokeCol);
    color = vec4(smokeCol, body * opacity * 0.78);
  } else if (fxKind < 2.5) {
    // Fiery explosion puff with hot white-yellow core fading to orange/red edges
    float n = vnoise(p * 3.1 - vec2(0.0, clock * 0.8));
    float flame = smoothstep(1.0, 0.05, r + (n - 0.5) * 0.35);
    vec3 core = vec3(3.4, 2.2, 0.85);
    vec3 mid = vec3(2.8, 0.85, 0.12);
    vec3 edgeC = vec3(1.1, 0.14, 0.02);
    vec3 fc = mix(edgeC, mix(mid, core, smoothstep(0.45, 0.0, r)), flame);
    if (isHdr < 0.5) fc = acesFilm(fc * 0.75);
    color = vec4(fc, flame * opacity);
  } else if (fxKind < 3.5) {
    // Glowing HDR spark / tracer / missile / flare core + halo
    float core = exp(-r * r * 14.0);
    float halo = exp(-r * r * 3.2);
    vec3 sc = base * (core * 4.5 + halo * 1.45) + vec3(core * 1.6);
    if (isHdr < 0.5) sc = clamp(acesFilm(sc * 0.72), 0.0, 1.0);
    color = vec4(sc, clamp(halo * opacity, 0.0, 1.0));
  } else if (fxKind < 4.5) {
    // Crisp faceted rock / crater debris
    float ang = atan(p.y, p.x);
    float poly = 0.72 + 0.22 * sin(ang * 5.0 + col.r * 20.0) + 0.1 * cos(ang * 3.0);
    if (r > poly) discard;
    float facet = 0.58 + 0.42 * clamp(p.x * -0.5 - p.y * 0.7 + 0.3, 0.0, 1.0);
    vec3 dc = base * facet * mix(1.0, 0.45, night);
    if (isHdr > 0.5) dc = srgbToLinear(dc);
    color = vec4(dc, opacity);
  } else {
    // Shockwave Mach ring / pulsing bioluminescent beacon
    float ring = exp(-pow((r - 0.68) * 6.5, 2.0));
    float center = exp(-r * r * 6.0) * 0.7;
    vec3 bc = base * (ring * 3.2 + center * 2.5);
    if (isHdr < 0.5) bc = acesFilm(bc * 0.75);
    color = vec4(bc, clamp((ring + center) * opacity, 0.0, 1.0));
  }
}`;

// Tapered camera-facing contrail ribbon shader
const trailVertex = `#version 300 es
precision highp float;
in vec3 a;
in float alpha;
in float across;
out float vAlpha;
out float vAcross;
uniform vec3 eye, right, up, front;
uniform float aspect, fov;
void main() {
  vec3 d = a - eye;
  float z = dot(d, front);
  gl_Position = vec4(dot(d, right) / (aspect * fov), dot(d, up) / fov, (z - 1.0) * 0.999, z);
  vAlpha = alpha;
  vAcross = across;
}`;

const trailFragment = `#version 300 es
precision highp float;
in float vAlpha;
in float vAcross;
out vec4 color;
uniform float night, hdr;
void main() {
  float edge = 1.0 - abs(vAcross * 2.0 - 1.0);
  float core = smoothstep(0.0, 0.85, edge);
  float alpha = clamp(vAlpha * core, 0.0, 1.0);
  vec3 dayCol = mix(vec3(0.75, 0.88, 1.0), vec3(1.18, 1.24, 1.32), core);
  vec3 nightCol = mix(vec3(0.22, 0.36, 0.62), vec3(0.62, 0.78, 1.05), core);
  vec3 base = mix(dayCol, nightCol, night);
  if (hdr < 0.5) base = clamp(base * 0.92, 0.0, 1.0);
  color = vec4(base, alpha);
}`;

// Depth reconstruction matching (z - 1.0) * 0.999 / z clip formula
const DEPTH_LINEAR_GLSL = `
float linearizeDepth(float d) {
  return 0.4995 / max(0.9995 - d, 1e-5);
}
vec3 viewPosFromUv(vec2 pUv, float z, float aspect, float fov) {
  vec2 ndc = pUv * 2.0 - 1.0;
  return vec3(ndc.x * aspect * fov * z, ndc.y * fov * z, z);
}
`;

// GTAO: Half-resolution horizon-based ground-truth ambient occlusion
const gtaoFragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D sceneDepth;
uniform vec2 texelSize;
uniform float aspect, fov;
${SHADER_NOISE_GLSL}
${DEPTH_LINEAR_GLSL}

void main() {
  float dC = textureLod(sceneDepth, uv, 0.0).r;
  if (dC >= 0.9997) {
    color = vec4(1.0, 1.0, 1.0, 1.0);
    return;
  }
  float zC = linearizeDepth(dC);
  vec3 P = viewPosFromUv(uv, zC, aspect, fov);

  // Edge-preserving view-space normal from depth
  float zL = linearizeDepth(textureLod(sceneDepth, uv - vec2(texelSize.x, 0.0), 0.0).r);
  float zR = linearizeDepth(textureLod(sceneDepth, uv + vec2(texelSize.x, 0.0), 0.0).r);
  float zD = linearizeDepth(textureLod(sceneDepth, uv - vec2(0.0, texelSize.y), 0.0).r);
  float zU = linearizeDepth(textureLod(sceneDepth, uv + vec2(0.0, texelSize.y), 0.0).r);

  vec3 dX = abs(zR - zC) < abs(zL - zC)
    ? viewPosFromUv(uv + vec2(texelSize.x, 0.0), zR, aspect, fov) - P
    : P - viewPosFromUv(uv - vec2(texelSize.x, 0.0), zL, aspect, fov);
  vec3 dY = abs(zU - zC) < abs(zD - zC)
    ? viewPosFromUv(uv + vec2(0.0, texelSize.y), zU, aspect, fov) - P
    : P - viewPosFromUv(uv - vec2(0.0, texelSize.y), zD, aspect, fov);
  vec3 N = normalize(cross(dX, dY));
  if (dot(N, -P) < 0.0) N = -N;

  float radiusWorld = clamp(zC * 0.085, 2.2, 24.0);
  vec2 maxUvRad = clamp(vec2(radiusWorld / max(zC * fov * aspect, 1.0), radiusWorld / max(zC * fov, 1.0)), texelSize * 2.0, vec2(0.085));
  float rotAngle = hash21(floor(gl_FragCoord.xy)) * 6.2831853;

  float occ = 0.0;
  float total = 0.0;
  for (int i = 0; i < 4; i++) {
    float a = rotAngle + float(i) * 1.5707963;
    vec2 dir = vec2(cos(a), sin(a));
    for (int s = 1; s <= 2; s++) {
      float t = float(s) * 0.5;
      vec2 suv = clamp(uv + dir * maxUvRad * t, vec2(0.002), vec2(0.998));
      float dS = textureLod(sceneDepth, suv, 0.0).r;
      if (dS >= 0.9997) continue;
      float zS = linearizeDepth(dS);
      vec3 S = viewPosFromUv(suv, zS, aspect, fov);
      vec3 diff = S - P;
      float dist = length(diff);
      if (dist < 0.001 || dist > radiusWorld * 1.8) continue;
      float nd = dot(N, diff / dist);
      float falloff = 1.0 - smoothstep(radiusWorld * 0.35, radiusWorld * 1.8, dist);
      occ += max(0.0, nd - 0.12) * falloff;
      total += 1.0;
    }
  }
  float ao = 1.0 - clamp((occ / max(total, 1.0)) * 1.75, 0.0, 0.72);
  // Gently fade GTAO into atmospheric horizon distance
  ao = mix(ao, 1.0, smoothstep(650.0, 2100.0, zC));
  color = vec4(ao, dC, 0.0, 1.0);
}`;

// Depth-aware bilateral blur for silky noise-free GTAO
const gtaoBlurFragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D src;
uniform vec2 dir;
void main() {
  vec2 center = textureLod(src, uv, 0.0).rg;
  float sum = center.r * 0.28;
  float wSum = 0.28;
  const float offsets[4] = float[4](-2.0, -1.0, 1.0, 2.0);
  const float weights[4] = float[4](0.12, 0.24, 0.24, 0.12);
  for (int i = 0; i < 4; i++) {
    vec2 s = textureLod(src, clamp(uv + dir * offsets[i], vec2(0.001), vec2(0.999)), 0.0).rg;
    float dw = exp(-abs(s.g - center.g) * 650.0);
    float w = weights[i] * dw;
    sum += s.r * w;
    wSum += w;
  }
  color = vec4(sum / max(wSum, 0.0001), center.g, 0.0, 1.0);
}`;

// Emissive HDR bright-pass extraction
const bloomExtractFragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D src;
uniform float threshold;
void main() {
  vec3 c = textureLod(src, uv, 0.0).rgb;
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float knee = 0.45;
  float soft = clamp(lum - threshold + knee, 0.0, 2.0 * knee);
  soft = soft * soft / (4.0 * knee + 0.0001);
  float contrib = max(soft, lum - threshold) / max(lum, 0.0001);
  color = vec4(max(vec3(0.0), c * contrib), 1.0);
}`;

// 9-tap separable Gaussian blur
const gaussianBlurFragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D src;
uniform vec2 dir;
void main() {
  vec3 sum = textureLod(src, uv, 0.0).rgb * 0.227027;
  sum += textureLod(src, clamp(uv + dir * 1.3846, vec2(0.001), vec2(0.999)), 0.0).rgb * 0.316216;
  sum += textureLod(src, clamp(uv - dir * 1.3846, vec2(0.001), vec2(0.999)), 0.0).rgb * 0.316216;
  sum += textureLod(src, clamp(uv + dir * 3.2308, vec2(0.001), vec2(0.999)), 0.0).rgb * 0.070270;
  sum += textureLod(src, clamp(uv - dir * 3.2308, vec2(0.001), vec2(0.999)), 0.0).rgb * 0.070270;
  color = vec4(sum, 1.0);
}`;

// Volumetric Lighting: screen-space radial crepuscular god rays testing real scene depth
const godRayFragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D sceneDepth;
uniform vec2 sunUv;
uniform float intensity;
${SHADER_NOISE_GLSL}
void main() {
  if (intensity <= 0.001) {
    color = vec4(0.0);
    return;
  }
  vec2 delta = (sunUv - uv) * (1.0 / 18.0) * 0.88;
  float jitter = hash21(floor(gl_FragCoord.xy));
  vec2 sampleUv = uv + delta * jitter;
  float illumination = 1.0;
  float accum = 0.0;
  for (int i = 0; i < 18; i++) {
    sampleUv += delta;
    if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) break;
    float d = textureLod(sceneDepth, sampleUv, 0.0).r;
    float skyVis = step(0.9996, d);
    accum += skyVis * illumination * 0.068;
    illumination *= 0.945;
  }
  float radial = 1.0 - smoothstep(0.08, 1.15, length(uv - sunUv));
  color = vec4(vec3(accum * radial * intensity), 1.0);
}`;

// Final ACES Filmic composite: AO * Scene + God Rays + Multi-level Bloom + Directional FXAA + Edge-Masked Clarity + Vignette -> sRGB
const compositeFragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D sceneColor, gtaoTex, bloomTight, bloomWide, godRayTex;
uniform vec2 texelSize;
uniform float hdr, aoStrength, exposure, bloomStrength;
uniform vec3 godRayTint;
${SHADER_TONEMAP_GLSL}
float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}
vec3 mapTone(vec3 sc) {
  return hdr > 0.5 ? linearToSrgb(acesFilm(sc * exposure)) : clamp(sc, 0.0, 1.0);
}
vec3 samplePost(vec2 pUv) {
  vec3 sc = textureLod(sceneColor, pUv, 0.0).rgb;
  float ao = textureLod(gtaoTex, pUv, 0.0).r;
  vec3 b1 = textureLod(bloomTight, pUv, 0.0).rgb;
  vec3 b2 = textureLod(bloomWide, pUv, 0.0).rgb;
  float rays = textureLod(godRayTex, pUv, 0.0).r;
  float lum = luma(sc);
  float aoMask = aoStrength * (1.0 - smoothstep(0.75, 2.2, lum));
  sc *= mix(1.0, ao, aoMask);
  vec3 combined = sc + godRayTint * rays + (b1 * 0.56 + b2 * 0.44) * bloomStrength;
  return mapTone(combined);
}
void main() {
  // Fast directional FXAA using 4 diagonal corners + 2 span taps (smooths wing, ridge & bridge stair-steps)
  vec3 cM = samplePost(uv);
  vec3 cNW = mapTone(textureLod(sceneColor, uv + vec2(-0.5,  0.5) * texelSize, 0.0).rgb);
  vec3 cNE = mapTone(textureLod(sceneColor, uv + vec2( 0.5,  0.5) * texelSize, 0.0).rgb);
  vec3 cSW = mapTone(textureLod(sceneColor, uv + vec2(-0.5, -0.5) * texelSize, 0.0).rgb);
  vec3 cSE = mapTone(textureLod(sceneColor, uv + vec2( 0.5, -0.5) * texelSize, 0.0).rgb);

  float lM  = luma(cM);
  float lNW = luma(cNW);
  float lNE = luma(cNE);
  float lSW = luma(cSW);
  float lSE = luma(cSE);

  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  float range = lMax - lMin;

  vec3 outCol = cM;
  if (range > max(0.035, lMax * 0.08)) {
    vec2 dir;
    dir.x = -((lNW + lNE) - (lSW + lSE));
    dir.y =  ((lNW + lSW) - (lNE + lSE));
    float dirReduce = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
    float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
    dir = clamp(dir * rcpDirMin, vec2(-4.0), vec2(4.0)) * texelSize;

    vec3 rgbA = 0.5 * (
      mapTone(textureLod(sceneColor, uv + dir * (1.0 / 3.0 - 0.5), 0.0).rgb) +
      mapTone(textureLod(sceneColor, uv + dir * (2.0 / 3.0 - 0.5), 0.0).rgb)
    );
    vec3 rgbB = rgbA * 0.5 + 0.25 * (
      mapTone(textureLod(sceneColor, uv + dir * -0.5, 0.0).rgb) +
      mapTone(textureLod(sceneColor, uv + dir *  0.5, 0.0).rgb)
    );
    float lB = luma(rgbB);
    vec3 aaCol = (lB < lMin || lB > lMax) ? rgbA : rgbB;
    outCol = mix(cM, aaCol, smoothstep(0.035, 0.14, range));
  } else {
    // Gentle Contrast-Adaptive Sharpening on low-edge interior detail (terrain, pines, water) without aliasing silhouettes
    vec3 avg4 = (cNW + cNE + cSW + cSE) * 0.25;
    vec3 cMin = min(cM, min(min(cNW, cNE), min(cSW, cSE)));
    vec3 cMax = max(cM, max(max(cNW, cNE), max(cSW, cSE)));
    outCol = clamp(cM + (cM - avg4) * 0.28, cMin, cMax);
  }

  // Subtle edge vignette for filmic framing
  vec2 v = uv - 0.5;
  float vig = 1.0 - dot(v, v) * 0.24;
  outCol *= clamp(vig, 0.82, 1.0);
  color = vec4(outCol, 1.0);
}`;

// ---------------------------------------------------------------------------
// Helpers & Types
// ---------------------------------------------------------------------------

function createProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string
): WebGLProgram {
  const compile = (type: number, source: string): WebGLShader => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) || 'Shader compile error');
    }
    return shader;
  };
  const vertex = compile(gl.VERTEX_SHADER, vertexSource);
  const fragment = compile(gl.FRAGMENT_SHADER, fragmentSource);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vertex);
  gl.attachShader(prog, fragment);
  gl.linkProgram(prog);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(prog) || 'Program link error');
  }
  return prog;
}

type StructureKind =
  | 'radar'
  | 'aa'
  | 'relay'
  | 'core'
  | 'radar_ruin'
  | 'aa_ruin'
  | 'relay_ruin'
  | 'core_ruin'
  | 'ring'
  | 'rearm'
  | 'refuel';

function buildStructurePoints(kind: StructureKind): Float32Array {
  const pts: number[] = [];
  if (kind === 'radar_ruin') {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const r = 7 + (i % 3) * 2.2;
      const h = (i % 4) * 1.4;
      pts.push(Math.cos(a) * r, h, Math.sin(a) * r, 0.16, 0.15, 0.14);
      if (i % 2 === 0) {
        pts.push(Math.cos(a + 0.2) * (r * 0.55), h + 1.5, Math.sin(a + 0.2) * (r * 0.55), 0.34, 0.18, 0.12);
      }
    }
    pts.push(0, 2.2, 0, 0.92, 0.32, 0.08, 2, 1.5, -1.5, 0.85, 0.24, 0.06);
    return new Float32Array(pts);
  }
  if (kind === 'aa_ruin') {
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const r = 5 + (i % 3) * 1.8;
      pts.push(Math.cos(a) * r, (i % 3) * 1.2, Math.sin(a) * r, 0.15, 0.13, 0.12);
    }
    for (let t = 0; t < 4; t++) {
      pts.push(t * 1.1, 3 + t * 0.6, -t * 0.9, 0.24, 0.18, 0.16);
    }
    pts.push(-1, 2.4, 1, 0.95, 0.34, 0.08);
    return new Float32Array(pts);
  }
  if (kind === 'relay_ruin') {
    for (let y = 0; y <= 14; y += 2.5) {
      const lean = y * 0.45;
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2;
        pts.push(Math.cos(a) * 3.5 + lean, y, Math.sin(a) * 3.5 + lean * 0.4, 0.22, 0.23, 0.24);
      }
    }
    pts.push(6, 13, 2.5, 0.96, 0.42, 0.12, 1, 2, 0, 0.85, 0.26, 0.08);
    return new Float32Array(pts);
  }
  if (kind === 'core_ruin') {
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const r = 6 + (i % 3) * 2.2;
      pts.push(Math.cos(a) * r, ((i % 3) - 1) * 2.2, Math.sin(a) * r, 0.18, 0.14, 0.13);
    }
    pts.push(0, 0, 0, 0.95, 0.35, 0.08, 2, 1, -2, 0.72, 0.22, 0.08);
    return new Float32Array(pts);
  }
  if (kind === 'refuel') {
    const segs = 36;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(Math.cos(a) * 26, 0, Math.sin(a) * 26, 0.2, 1.0, 0.84);
      if (i % 3 === 0) {
        pts.push(Math.cos(a) * 30, 0, Math.sin(a) * 30, 0.9, 1.0, 0.96);
      }
    }
    for (let y = -16; y <= 16; y += 2.5) {
      const r = Math.max(0.8, 7 - Math.abs(y) * 0.42);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        pts.push(Math.cos(a) * r, y, Math.sin(a) * r, 0.35, 1.0, 0.78);
      }
    }
    pts.push(0, 20, 0, 1, 1, 1, 0, -20, 0, 1, 1, 1);
    return new Float32Array(pts);
  }
  if (kind === 'ring' || kind === 'rearm') {
    const col: Vec3 = kind === 'rearm' ? [0.22, 1.0, 0.62] : [1.0, 0.82, 0.24];
    const sector = (i: number, inner: number, outer: number, z: number, shade: Vec3) => {
      const a = (i * Math.PI) / 60;
      const b = ((i + 1) * Math.PI) / 60;
      for (const [angle, r] of [[a, inner], [a, outer], [b, outer], [b, outer], [b, inner], [a, inner]]) {
        pts.push(Math.cos(angle) * r, Math.sin(angle) * r, z, ...shade);
      }
    };
    for (let i = 0; i < 120; i++) {
      sector(i, 27.3, 28.25, 0, col);
      sector(i, 28.25, 28.57, 0, [1, 1, 0.95]);
      if (i % 10 < 3) sector(i, 28.91, 29.5, 0, col);
      const a = (i * Math.PI) / 60;
      const b = ((i + 1) * Math.PI) / 60;
      for (const [angle, z] of [[a, -0.39], [a, 0.39], [b, 0.39], [b, 0.39], [b, -0.39], [a, -0.39]]) {
        pts.push(Math.cos(angle) * 27.3, Math.sin(angle) * 27.3, z, ...scale(col, 0.8));
      }
    }
    return new Float32Array(pts);
  }
  if (kind === 'radar') {
    for (let y = 0; y <= 14; y += 2.2) {
      const r = y < 5 ? 11 : Math.sqrt(Math.max(0, 81 - (y - 6) ** 2));
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const c: Vec3 = y < 5 ? [0.42, 0.45, 0.48] : [0.92, 0.94, 0.96];
        pts.push(Math.cos(a) * r, y, Math.sin(a) * r, c[0], c[1], c[2]);
      }
    }
    pts.push(0, 16, 0, 1.0, 0.28, 0.2);
  } else if (kind === 'aa') {
    for (let y = 0; y <= 10; y += 2.2) {
      const r = 8 - y * 0.35;
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        pts.push(Math.cos(a) * r, y, Math.sin(a) * r, 0.48, 0.42, 0.38);
      }
    }
    for (let t = 0; t < 6; t++) {
      pts.push(0, 10 + t * 2, t * 1.4, 0.95, 0.35, 0.22);
    }
  } else if (kind === 'core') {
    for (let y = -10; y <= 10; y += 2.5) {
      const r = 10 - Math.abs(y) * 0.5;
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        pts.push(Math.cos(a) * r, y, Math.sin(a) * r, 1.0, 0.46, 0.14);
      }
    }
  } else {
    for (let y = 0; y <= 38; y += 3) {
      const r = Math.max(1.5, 6 - y * 0.12);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2;
        pts.push(Math.cos(a) * r, y, Math.sin(a) * r, 0.72, 0.85, 0.88);
      }
    }
    pts.push(0, 41, 0, 0.28, 1.0, 0.82);
  }
  return new Float32Array(pts);
}

const mapRadius = 3900;
const terrainRanges = [1200, 2250, Infinity];

function visibleBounds(
  center: Vec3,
  radius: number,
  camera: CameraState,
  aspect: number,
  range: number
): boolean {
  const offset = sub(center, camera.eye);
  const depth = dot(offset, camera.front);
  if (depth < -radius || Math.hypot(offset[0], offset[1], offset[2]) > range + radius) return false;
  const horizontal = aspect * camera.fov;
  const vertical = camera.fov;
  return (
    Math.abs(dot(offset, camera.right)) <= depth * horizontal + radius * Math.hypot(1, horizontal) &&
    Math.abs(dot(offset, camera.up)) <= depth * vertical + radius * Math.hypot(1, vertical)
  );
}

const FX_DEFAULT = { fxKind: 0, additive: false } as const;
const FX_SMOKE = { fxKind: 1, additive: false } as const;
const FX_FIRE = { fxKind: 2, additive: true } as const;
const FX_GLOW = { fxKind: 3, additive: true } as const;
const FX_DEBRIS = { fxKind: 4, additive: false } as const;
const FX_BEACON = { fxKind: 5, additive: true } as const;

function effectCategory(kind: string): { readonly fxKind: number; readonly additive: boolean } {
  if (kind === 'smoke') return FX_SMOKE;
  if (kind === 'fire') return FX_FIRE;
  if (kind === 'tracer' || kind === 'enemyTracer' || kind === 'missile' || kind === 'enemyMissile' || kind === 'rocket' || kind === 'flare' || kind === 'spark') {
    return FX_GLOW;
  }
  if (kind === 'debris') return FX_DEBRIS;
  if (kind === 'beacon') return FX_BEACON;
  return FX_DEFAULT;
}

interface UniformMeta {
  loc: WebGLUniformLocation;
  type: number;
}

interface BufferHandle {
  vao: WebGLVertexArrayObject;
  count: number;
  plumeStart?: number;
  isModel?: boolean;
  doubleSided?: boolean;
}

interface SurfaceHandle {
  vao: WebGLVertexArrayObject;
  vertexBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  count: number;
  type: number;
}

interface LandmarkChunkGpu {
  handle: SurfaceHandle;
  version: number;
  center: Vec3;
  radius: number;
}

interface RenderTarget {
  fbo: WebGLFramebuffer;
  colorTex: WebGLTexture;
  depthTex?: WebGLTexture;
  width: number;
  height: number;
  valid: boolean;
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

export class Renderer {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  sky: WebGLProgram;
  terrain: WebGLProgram;
  points: WebGLProgram;
  trailProgram: WebGLProgram;
  jet: WebGLProgram;
  private scenery: WebGLProgram;
  private depthProgram: WebGLProgram;
  private pineProgram: WebGLProgram;
  private pineDepthProgram: WebGLProgram;
  private gtaoProgram: WebGLProgram;
  private gtaoBlurProgram: WebGLProgram;
  private bloomExtractProgram: WebGLProgram;
  private gaussianBlurProgram: WebGLProgram;
  private godRayProgram: WebGLProgram;
  private compositeProgram: WebGLProgram;

  skyPosition: number;
  terrainPosition: number;
  terrainNormal: number;
  terrainScorch: number;
  terrainOffset: number;
  pointPosition: number;
  pointColor: number;
  trailPosition: number;
  trailAlpha: number;
  trailAcross: number;

  skyVao: WebGLVertexArrayObject;
  trailVao: WebGLVertexArrayObject;
  patches: SurfaceHandle[];
  instances: WebGLBuffer;
  private instancesCapacity = 0;
  origins: Float32Array;
  models: BufferHandle[];
  private proceduralModels: BufferHandle[];
  modelsReady: Promise<void> = Promise.resolve();

  private shadowFrame: WebGLFramebuffer;
  private shadowMap: WebGLTexture;
  private shadowSamplerRaw: WebGLSampler;
  private shadowSamplerCmp: WebGLSampler;
  private shadowSize = 1024;
  private shadowValid = false;
  private shadowOrigin: [number, number] = [0, 0];
  private shadowKey = '';

  private isHdr = false;
  private sceneRt: RenderTarget | null = null;
  private reflRt: RenderTarget | null = null;
  private gtaoRt: RenderTarget | null = null;
  private gtaoBlurRt: RenderTarget | null = null;
  private bloomARt: RenderTarget | null = null;
  private bloomATmpRt: RenderTarget | null = null;
  private bloomBRt: RenderTarget | null = null;
  private bloomBTmpRt: RenderTarget | null = null;
  private godRayRt: RenderTarget | null = null;
  private rtWidth = 0;
  private rtHeight = 0;

  private regions = new Map<number, (BufferHandle & { center: Vec3; radius: number })[]>();
  private pines?: BufferHandle & { buffer: WebGLBuffer; capacity: number; forest: PineForest };
  structures: Map<string, BufferHandle>;
  effects: Map<string, BufferHandle>;
  private uniformCache = new Map<WebGLProgram, Map<string, UniformMeta>>();
  elevations: Map<
    number,
    {
      texture: WebGLTexture;
      originX: number;
      originZ: number;
      buffer: Uint8Array;
      subBuffer: Uint8Array;
      revision: number;
    }
  >;
  trailBuffer: WebGLBuffer;
  trailData: Float32Array;
  landmarkGpuChunks: Map<number, { source: LandmarkChunk[]; handles: Map<string, LandmarkChunkGpu> }>;

  // Track every allocated GL object so dispose() leaks nothing.
  private ownedPrograms: WebGLProgram[] = [];
  private ownedVaos: WebGLVertexArrayObject[] = [];
  private ownedBuffers: WebGLBuffer[] = [];
  private ownedTextures: WebGLTexture[] = [];
  private ownedFbos: WebGLFramebuffer[] = [];
  private ownedSamplers: WebGLSampler[] = [];
  private disposed = false;
  private patchList: Array<[number, number, number]> = [];
  private transparentList: RenderObject[] = [];

  constructor(canvas: HTMLCanvasElement, onProgress?: (pct: number, status: string) => void) {
    this.canvas = canvas;
    onProgress?.(4, 'Starting WebGL2 engine…');
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 is required. Please enable hardware acceleration in your browser.');
    }
    this.gl = gl;

    // Optional HDR render-target support (safe RGBA8 fallback if unavailable)
    const hasFloatRT =
      Boolean(gl.getExtension('EXT_color_buffer_float')) ||
      Boolean(gl.getExtension('EXT_color_buffer_half_float'));
    this.isHdr = hasFloatRT;

    const registerProg = (vs: string, fs: string) => {
      const p = createProgram(gl, vs, fs);
      this.ownedPrograms.push(p);
      this.buildUniformCache(p);
      return p;
    };

    const depthOnlyFrag = `#version 300 es
precision highp float;
void main() {}`;

    this.sky = registerProg(fullscreenVertex, skyFragment);
    this.terrain = registerProg(surfaceVertex, surfaceFragment);
    this.points = registerProg(pointVertex, pointFragment);
    this.trailProgram = registerProg(trailVertex, trailFragment);
    this.jet = registerProg(jetVertex, jetFragment);
    this.scenery = registerProg(sceneryVertex, sceneryFragment);
    this.depthProgram = registerProg(sceneryVertex, depthOnlyFrag);
    this.pineProgram = registerProg(pineVertex, pineFragment);
    this.pineDepthProgram = registerProg(pineVertex, depthOnlyFrag);
    this.gtaoProgram = registerProg(fullscreenVertex, gtaoFragment);
    this.gtaoBlurProgram = registerProg(fullscreenVertex, gtaoBlurFragment);
    this.bloomExtractProgram = registerProg(fullscreenVertex, bloomExtractFragment);
    this.gaussianBlurProgram = registerProg(fullscreenVertex, gaussianBlurFragment);
    this.godRayProgram = registerProg(fullscreenVertex, godRayFragment);
    this.compositeProgram = registerProg(fullscreenVertex, compositeFragment);

    // Shadow map FBO (raw depth texture + dual sampler objects for PCSS & compare-mode compatibility)
    this.shadowMap = this.trackTexture();
    this.shadowFrame = this.trackFbo();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowMap);
    try {
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, this.shadowSize, this.shadowSize);
    } catch {
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT16, this.shadowSize, this.shadowSize);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFrame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowMap, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    this.shadowValid = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    if (!this.shadowValid) {
      // Fallback to 16-bit depth texture
      gl.deleteTexture(this.shadowMap);
      this.shadowMap = gl.createTexture()!;
      this.ownedTextures.push(this.shadowMap);
      gl.bindTexture(gl.TEXTURE_2D, this.shadowMap);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT16, this.shadowSize, this.shadowSize);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowMap, 0);
      this.shadowValid = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    // Sampler 1: raw depth (for true PCSS blocker search)
    this.shadowSamplerRaw = gl.createSampler()!;
    this.ownedSamplers.push(this.shadowSamplerRaw);
    gl.samplerParameteri(this.shadowSamplerRaw, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.samplerParameteri(this.shadowSamplerRaw, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.samplerParameteri(this.shadowSamplerRaw, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(this.shadowSamplerRaw, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(this.shadowSamplerRaw, gl.TEXTURE_COMPARE_MODE, gl.NONE);

    // Sampler 2: hardware compare (for any shader declaring sampler2DShadow)
    this.shadowSamplerCmp = gl.createSampler()!;
    this.ownedSamplers.push(this.shadowSamplerCmp);
    gl.samplerParameteri(this.shadowSamplerCmp, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.shadowSamplerCmp, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.shadowSamplerCmp, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(this.shadowSamplerCmp, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(this.shadowSamplerCmp, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.samplerParameteri(this.shadowSamplerCmp, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);

    this.skyPosition = gl.getAttribLocation(this.sky, 'a');
    this.terrainPosition = gl.getAttribLocation(this.terrain, 'a');
    this.terrainNormal = gl.getAttribLocation(this.terrain, 'n');
    this.terrainScorch = gl.getAttribLocation(this.terrain, 'aScorch');
    this.terrainOffset = gl.getAttribLocation(this.terrain, 'tileOrigin');
    this.pointPosition = gl.getAttribLocation(this.points, 'a');
    this.pointColor = gl.getAttribLocation(this.points, 'c');
    this.trailPosition = gl.getAttribLocation(this.trailProgram, 'a');
    this.trailAlpha = gl.getAttribLocation(this.trailProgram, 'alpha');
    this.trailAcross = gl.getAttribLocation(this.trailProgram, 'across');
    if (this.terrainScorch >= 0) {
      gl.vertexAttrib1f(this.terrainScorch, 0);
    }

    const quad = this.trackBuffer();
    this.skyVao = this.trackVao();
    gl.bindVertexArray(this.skyVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(this.skyPosition);
    gl.vertexAttribPointer(this.skyPosition, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.origins = new Float32Array((Math.ceil(mapRadius / patchSize) * 2 + 3) ** 2 * 2);
    this.instances = this.trackBuffer();
    this.instancesCapacity = this.origins.byteLength;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, this.instancesCapacity, gl.STREAM_DRAW);

    this.patches = ([1, 2, 4] as const).map((step) => {
      const mesh = this.surfaceBuffer(terrainPatch(step));
      gl.bindVertexArray(mesh.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
      gl.enableVertexAttribArray(this.terrainOffset);
      gl.vertexAttribPointer(this.terrainOffset, 2, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(this.terrainOffset, 1);
      gl.bindVertexArray(null);
      return mesh;
    });

    this.proceduralModels = planes.map((_, index) => {
      const data = airframe(index);
      const plumeStart = airframePlumeStart(index);
      const vao = this.trackVao();
      const buf = this.trackBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      for (const [slot, width, offset] of [[0, 3, 0], [1, 3, 12], [2, 1, 24]]) {
        gl.enableVertexAttribArray(slot);
        gl.vertexAttribPointer(slot, width, gl.FLOAT, false, 28, offset);
      }
      gl.bindVertexArray(null);
      return { vao, count: data.length / 7, plumeStart };
    });
    this.models = [...this.proceduralModels];

    onProgress?.(15, 'Loading aircraft models…');
    this.modelsReady = this.loadJetModels(onProgress);

    this.structures = new Map([
      ['radar', this.buffer(buildStructurePoints('radar'))],
      ['aa', this.buffer(buildStructurePoints('aa'))],
      ['relay', this.buffer(buildStructurePoints('relay'))],
      ['core', this.buffer(buildStructurePoints('core'))],
      ['radar_ruin', this.buffer(buildStructurePoints('radar_ruin'))],
      ['aa_ruin', this.buffer(buildStructurePoints('aa_ruin'))],
      ['relay_ruin', this.buffer(buildStructurePoints('relay_ruin'))],
      ['core_ruin', this.buffer(buildStructurePoints('core_ruin'))],
      ['pilot', this.buffer(rescueMesh('pilot'))],
      ['parachute', this.buffer(rescueMesh('parachute'))],
      ['ring', this.buffer(buildStructurePoints('ring'))],
      ['rearm', this.buffer(buildStructurePoints('rearm'))],
      ['refuel', this.buffer(buildStructurePoints('refuel'))],
    ]);

    this.effects = new Map(
      Object.entries({
        tracer: [1, 0.78, 0.25],
        enemyTracer: [1, 0.36, 0.24],
        missile: [1, 0.69, 0.36],
        enemyMissile: [1, 0.29, 0.19],
        rocket: [1, 0.52, 0.18],
        flare: [1, 0.9, 0.55],
        spark: [1, 0.44, 0.15],
        fire: [1, 0.3, 0.08],
        smoke: [0.65, 0.7, 0.74],
        debris: [0.32, 0.34, 0.36],
        beacon: [0.3, 1, 0.84],
      }).map(([kind, color]) => [kind, this.buffer(new Float32Array([0, 0, 0, ...color]))])
    );

    this.elevations = new Map();
    this.landmarkGpuChunks = new Map();

    // Preallocated tapered quad-ribbon trail buffer
    this.trailData = new Float32Array(MAX_TRAIL_SAMPLES * 2 * TRAIL_VERTEX_FLOATS);
    this.trailBuffer = this.trackBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trailBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.trailData.byteLength, gl.DYNAMIC_DRAW);
    this.trailVao = this.trackVao();
    gl.bindVertexArray(this.trailVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trailBuffer);
    const stride = TRAIL_VERTEX_FLOATS * 4;
    gl.enableVertexAttribArray(this.trailPosition);
    gl.vertexAttribPointer(this.trailPosition, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(this.trailAlpha);
    gl.vertexAttribPointer(this.trailAlpha, 1, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(this.trailAcross);
    gl.vertexAttribPointer(this.trailAcross, 1, gl.FLOAT, false, stride, 16);
    gl.bindVertexArray(null);
  }

  private trackBuffer(): WebGLBuffer {
    const b = this.gl.createBuffer()!;
    this.ownedBuffers.push(b);
    return b;
  }
  private trackVao(): WebGLVertexArrayObject {
    const v = this.gl.createVertexArray()!;
    this.ownedVaos.push(v);
    return v;
  }
  private trackTexture(): WebGLTexture {
    const t = this.gl.createTexture()!;
    this.ownedTextures.push(t);
    return t;
  }
  private trackFbo(): WebGLFramebuffer {
    const f = this.gl.createFramebuffer()!;
    this.ownedFbos.push(f);
    return f;
  }

  private buildUniformCache(prog: WebGLProgram): void {
    const gl = this.gl;
    const map = new Map<string, UniformMeta>();
    const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(prog, i);
      if (!info) continue;
      const cleanName = info.name.replace(/\[0\]$/, '');
      const loc = gl.getUniformLocation(prog, cleanName);
      if (loc) map.set(cleanName, { loc, type: info.type });
    }
    this.uniformCache.set(prog, map);
  }

  private uniformType(prog: WebGLProgram, name: string): number | null {
    return this.uniformCache.get(prog)?.get(name)?.type ?? null;
  }

  dispose(): void {
    this.disposed = true;
    const gl = this.gl;
    this.destroyRenderTargets();
    for (const entry of this.elevations.values()) gl.deleteTexture(entry.texture);
    this.elevations.clear();
    for (const cached of this.landmarkGpuChunks.values()) {
      for (const gpu of cached.handles.values()) {
        gl.deleteVertexArray(gpu.handle.vao);
        gl.deleteBuffer(gpu.handle.vertexBuffer);
        gl.deleteBuffer(gpu.handle.indexBuffer);
      }
    }
    this.landmarkGpuChunks.clear();
    for (const s of this.ownedSamplers) gl.deleteSampler(s);
    for (const f of this.ownedFbos) gl.deleteFramebuffer(f);
    for (const t of this.ownedTextures) gl.deleteTexture(t);
    for (const b of this.ownedBuffers) gl.deleteBuffer(b);
    for (const v of this.ownedVaos) gl.deleteVertexArray(v);
    for (const p of this.ownedPrograms) gl.deleteProgram(p);
    this.ownedSamplers = [];
    this.ownedFbos = [];
    this.ownedTextures = [];
    this.ownedBuffers = [];
    this.ownedVaos = [];
    this.ownedPrograms = [];
    this.uniformCache.clear();
    this.regions.clear();
    this.structures.clear();
    this.effects.clear();
    this.pines = undefined;
  }

  private destroyTarget(rt: RenderTarget | null): void {
    if (!rt) return;
    const gl = this.gl;
    gl.deleteFramebuffer(rt.fbo);
    gl.deleteTexture(rt.colorTex);
    if (rt.depthTex) gl.deleteTexture(rt.depthTex);
  }

  private destroyRenderTargets(): void {
    this.destroyTarget(this.sceneRt);
    this.destroyTarget(this.reflRt);
    this.destroyTarget(this.gtaoRt);
    this.destroyTarget(this.gtaoBlurRt);
    this.destroyTarget(this.bloomARt);
    this.destroyTarget(this.bloomATmpRt);
    this.destroyTarget(this.bloomBRt);
    this.destroyTarget(this.bloomBTmpRt);
    this.destroyTarget(this.godRayRt);
    this.sceneRt = null;
    this.reflRt = null;
    this.gtaoRt = null;
    this.gtaoBlurRt = null;
    this.bloomARt = null;
    this.bloomATmpRt = null;
    this.bloomBRt = null;
    this.bloomBTmpRt = null;
    this.godRayRt = null;
    this.rtWidth = 0;
    this.rtHeight = 0;
  }

  private createTarget(
    width: number,
    height: number,
    hdrColor: boolean,
    withDepth: boolean
  ): RenderTarget {
    const gl = this.gl;
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const fbo = gl.createFramebuffer()!;
    const colorTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, colorTex);
    const internalFmt = hdrColor ? gl.RGBA16F : gl.RGBA8;
    const srcType = hdrColor ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, w, h, 0, gl.RGBA, srcType, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);

    let depthTex: WebGLTexture | undefined;
    if (withDepth) {
      depthTex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, depthTex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.DEPTH_COMPONENT24,
        w,
        h,
        0,
        gl.DEPTH_COMPONENT,
        gl.UNSIGNED_INT,
        null
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.DEPTH_COMPONENT16,
          w,
          h,
          0,
          gl.DEPTH_COMPONENT,
          gl.UNSIGNED_SHORT,
          null
        );
      }
    }

    const valid = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return { fbo, colorTex, depthTex, width: w, height: h, valid };
  }

  private ensureRenderTargets(width: number, height: number): boolean {
    if (this.sceneRt && this.rtWidth === width && this.rtHeight === height) {
      return this.sceneRt.valid;
    }
    this.destroyRenderTargets();
    this.rtWidth = width;
    this.rtHeight = height;

    let rt = this.createTarget(width, height, this.isHdr, true);
    if (!rt.valid && this.isHdr) {
      this.destroyTarget(rt);
      this.isHdr = false;
      rt = this.createTarget(width, height, false, true);
    }
    this.sceneRt = rt;
    if (!rt.valid) return false;

    const hw = Math.max(1, Math.floor(width * 0.5));
    const hh = Math.max(1, Math.floor(height * 0.5));
    const qw = Math.max(1, Math.floor(width * 0.25));
    const qh = Math.max(1, Math.floor(height * 0.25));
    const ew = Math.max(1, Math.floor(width * 0.125));
    const eh = Math.max(1, Math.floor(height * 0.125));

    // Half-res reflection keeps water sharp now that reflection shading skips heavy detail taps;
    // quarter-res GTAO cuts fill-rate by 4x with smooth bilaterally-blurred AO.
    this.reflRt = this.createTarget(hw, hh, this.isHdr, true);
    this.gtaoRt = this.createTarget(qw, qh, false, false);
    this.gtaoBlurRt = this.createTarget(qw, qh, false, false);
    this.bloomARt = this.createTarget(qw, qh, this.isHdr, false);
    this.bloomATmpRt = this.createTarget(qw, qh, this.isHdr, false);
    this.bloomBRt = this.createTarget(ew, eh, this.isHdr, false);
    this.bloomBTmpRt = this.createTarget(ew, eh, this.isHdr, false);
    this.godRayRt = this.createTarget(qw, qh, false, false);
    return true;
  }

  buffer(data: Float32Array): BufferHandle {
    const gl = this.gl;
    const buffer = this.trackBuffer();
    const vao = this.trackVao();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(this.pointPosition);
    gl.vertexAttribPointer(this.pointPosition, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(this.pointColor);
    gl.vertexAttribPointer(this.pointColor, 3, gl.FLOAT, false, 24, 12);
    gl.bindVertexArray(null);
    return { vao, count: data.length / 6 };
  }

  uniform(prog: WebGLProgram, name: string, value: number | Vec3 | [number, number]): void {
    const gl = this.gl;
    const meta = this.uniformCache.get(prog)?.get(name);
    if (!meta) return;
    if (Array.isArray(value)) {
      if (value.length === 2) gl.uniform2fv(meta.loc, value);
      else gl.uniform3fv(meta.loc, value);
      return;
    }
    const t = meta.type;
    if (
      t === gl.INT ||
      t === gl.BOOL ||
      t === gl.UNSIGNED_INT ||
      t === gl.SAMPLER_2D ||
      t === gl.SAMPLER_2D_SHADOW ||
      t === gl.SAMPLER_CUBE
    ) {
      gl.uniform1i(meta.loc, value);
    } else {
      gl.uniform1f(meta.loc, value);
    }
  }

  setup(prog: WebGLProgram, camera: CameraState, state: RenderState, time: number): void {
    this.gl.useProgram(prog);
    const { eye, right, up, front, fov } = camera;
    const atmo = atmosphereIndex(state.atmosphere, state.night);
    const isNight = atmo === 2 || atmo === 4 || state.night ? 1 : 0;
    const hdrVal = !state.showroom && this.isHdr && this.sceneRt?.valid ? 1.0 : 0.0;
    const values: Record<string, number | Vec3> = {
      eye,
      right,
      up,
      front,
      fov,
      aspect: this.canvas.width / Math.max(1, this.canvas.height),
      night: isNight,
      atmo,
      clock: time,
      map: state.map,
      hdr: hdrVal,
      screenHeight: this.canvas.height,
      shadowTexel: 1 / this.shadowSize,
    };
    for (const [name, value] of Object.entries(values)) this.uniform(prog, name, value);
  }

  elevationTexture(
    map: number,
    eyeX = 0,
    eyeZ = 0
  ): ElevationView & { texture: WebGLTexture } {
    const gl = this.gl;
    const snapX = Math.round(eyeX / 128) * 128;
    const snapZ = Math.round(eyeZ / 128) * 128;
    const originX = snapX - ELEVATION_SPAN / 2;
    const originZ = snapZ - ELEVATION_SPAN / 2;
    const rev = getTerrainRevision(map);
    const existing = this.elevations.get(map);
    if (!existing) {
      const texture = gl.createTexture()!;
      const buffer = sampleElevationRGWindow(map, originX, originZ, ELEVATION_TEXELS, ELEVATION_STEP);
      const subBuffer = new Uint8Array(ELEVATION_TEXELS * ELEVATION_TEXELS * 2);
      consumeTerrainDirty(map);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RG8,
        ELEVATION_TEXELS,
        ELEVATION_TEXELS,
        0,
        gl.RG,
        gl.UNSIGNED_BYTE,
        buffer
      );
      const entry = { texture, originX, originZ, buffer, subBuffer, revision: rev };
      this.elevations.set(map, entry);
      return entry;
    }

    if (existing.originX !== originX || existing.originZ !== originZ) {
      if (existing.revision === rev) {
        shiftElevationRGWindow(map, existing.buffer, existing.originX, existing.originZ, originX, originZ);
      } else {
        sampleElevationRGWindow(map, originX, originZ, ELEVATION_TEXELS, ELEVATION_STEP, existing.buffer);
      }
      consumeTerrainDirty(map);
      existing.originX = originX;
      existing.originZ = originZ;
      existing.revision = rev;
      gl.bindTexture(gl.TEXTURE_2D, existing.texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        ELEVATION_TEXELS,
        ELEVATION_TEXELS,
        gl.RG,
        gl.UNSIGNED_BYTE,
        existing.buffer
      );
      return existing;
    }

    if (existing.revision !== rev) {
      existing.revision = rev;
      const dirty = consumeTerrainDirty(map);
      gl.bindTexture(gl.TEXTURE_2D, existing.texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      if (dirty.full || !dirty.bounds) {
        sampleElevationRGWindow(map, originX, originZ, ELEVATION_TEXELS, ELEVATION_STEP, existing.buffer);
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          0,
          ELEVATION_TEXELS,
          ELEVATION_TEXELS,
          gl.RG,
          gl.UNSIGNED_BYTE,
          existing.buffer
        );
      } else {
        const minCol = Math.max(0, Math.floor((dirty.bounds.minX - originX) / ELEVATION_STEP));
        const maxCol = Math.min(
          ELEVATION_TEXELS - 1,
          Math.ceil((dirty.bounds.maxX - originX) / ELEVATION_STEP)
        );
        const minRow = Math.max(0, Math.floor((dirty.bounds.minZ - originZ) / ELEVATION_STEP));
        const maxRow = Math.min(
          ELEVATION_TEXELS - 1,
          Math.ceil((dirty.bounds.maxZ - originZ) / ELEVATION_STEP)
        );
        if (minCol <= maxCol && minRow <= maxRow) {
          const subW = maxCol - minCol + 1;
          const subH = maxRow - minRow + 1;
          const packed = sampleElevationRGRect(
            map,
            originX,
            originZ,
            minCol,
            minRow,
            maxCol,
            maxRow,
            ELEVATION_TEXELS,
            ELEVATION_STEP,
            existing.buffer,
            existing.subBuffer
          );
          gl.texSubImage2D(
            gl.TEXTURE_2D,
            0,
            minCol,
            minRow,
            subW,
            subH,
            gl.RG,
            gl.UNSIGNED_BYTE,
            packed.subarray(0, subW * subH * 2)
          );
        }
      }
    }
    return existing;
  }

  surfaceBuffer(
    mesh: { vertices: Float32Array; indices: Uint16Array | Uint32Array },
    withNormals = false
  ): SurfaceHandle {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    const vertexBuffer = gl.createBuffer()!;
    const indexBuffer = gl.createBuffer()!;
    if (!withNormals) {
      this.ownedVaos.push(vao);
      this.ownedBuffers.push(vertexBuffer, indexBuffer);
    }
    const stride = withNormals ? 28 : 12;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(this.terrainPosition);
    gl.vertexAttribPointer(this.terrainPosition, 3, gl.FLOAT, false, stride, 0);
    if (withNormals) {
      gl.enableVertexAttribArray(this.terrainNormal);
      gl.vertexAttribPointer(this.terrainNormal, 3, gl.FLOAT, false, stride, 12);
      if (this.terrainScorch >= 0) {
        gl.enableVertexAttribArray(this.terrainScorch);
        gl.vertexAttribPointer(this.terrainScorch, 1, gl.FLOAT, false, stride, 24);
      }
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return {
      vao,
      vertexBuffer,
      indexBuffer,
      count: mesh.indices.length,
      type: withNormals ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
    };
  }

  private syncLandmarkChunks(map: number): Map<string, LandmarkChunkGpu> {
    const chunks = getLandmarkChunks(map);
    const cached = this.landmarkGpuChunks.get(map);
    if (cached?.source === chunks) return cached.handles;
    const gpuMap = cached?.handles ?? new Map<string, LandmarkChunkGpu>();
    this.landmarkGpuChunks.set(map, { source: chunks, handles: gpuMap });
    const gl = this.gl;
    const activeKeys = new Set<string>();
    for (const chunk of chunks) {
      activeKeys.add(chunk.key);
      const existing = gpuMap.get(chunk.key);
      if (!existing || existing.version !== chunk.version) {
        if (existing) {
          gl.deleteVertexArray(existing.handle.vao);
          gl.deleteBuffer(existing.handle.vertexBuffer);
          gl.deleteBuffer(existing.handle.indexBuffer);
        }
        gpuMap.set(chunk.key, {
          handle: this.surfaceBuffer(chunk, true),
          version: chunk.version,
          center: chunk.center,
          radius: chunk.radius,
        });
      }
    }
    for (const [key, gpu] of gpuMap.entries()) {
      if (!activeKeys.has(key)) {
        gl.deleteVertexArray(gpu.handle.vao);
        gl.deleteBuffer(gpu.handle.vertexBuffer);
        gl.deleteBuffer(gpu.handle.indexBuffer);
        gpuMap.delete(key);
      }
    }
    return gpuMap;
  }

  private sceneryBuffers(map: number) {
    const gl = this.gl;
    let batches = this.regions.get(map);
    if (batches) return batches;
    batches = [];
    for (const site of sites[map]) {
      const vertices = buildSite(site);
      if (!vertices.length) continue;
      const vao = this.trackVao();
      const buf = this.trackBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 16, 12);
      const center: Vec3 = [site.x, site.y + site.rise * 0.3, site.z];
      const radius = site.kind === 'bridge' ? site.span / 2 + 90 : 225;
      batches.push({ vao, count: vertices.length / 4, center, radius });
    }
    gl.bindVertexArray(null);
    this.regions.set(map, batches);
    return batches;
  }

  private bindShadowForProgram(prog: WebGLProgram): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowMap);
    // Automatically choose raw vs compare sampler to match shader's declared sampler type
    const hasRaw = this.uniformType(prog, 'shadeMapRaw') === gl.SAMPLER_2D;
    const shadeType = this.uniformType(prog, 'shadeMap');
    const useRaw = hasRaw || shadeType === gl.SAMPLER_2D;
    gl.bindSampler(1, useRaw ? this.shadowSamplerRaw : this.shadowSamplerCmp);
    if (hasRaw) this.uniform(prog, 'shadeMapRaw', 1);
    if (shadeType !== null) this.uniform(prog, 'shadeMap', 1);
    gl.activeTexture(gl.TEXTURE0);
  }

  private lightDirFor(state: RenderState): Vec3 {
    if (state.atmosphere === 'golden') return [-0.75, 0.32, 0.63];
    return [-0.59, 0.71, 0.38];
  }

  private drawArchitecture(camera: CameraState, state: RenderState, time: number, depth: boolean) {
    const gl = this.gl;
    const program = depth ? this.depthProgram : this.scenery;
    const lightDir = this.lightDirFor(state);
    this.setup(program, camera, state, time);
    this.uniform(program, 'shadowOrigin', this.shadowOrigin);
    this.uniform(program, 'shadowPass', Number(depth));
    this.uniform(program, 'pine', 0);
    this.uniform(program, 'lightDir', lightDir);
    if (!depth) this.bindShadowForProgram(program);
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    for (const batch of this.sceneryBuffers(state.map)) {
      if (!depth && !visibleBounds(batch.center, batch.radius, camera, aspect, mapRadius)) continue;
      gl.bindVertexArray(batch.vao);
      gl.drawArrays(gl.TRIANGLES, 0, batch.count);
    }

    if (state.map === 2 && this.pines && this.pines.forest.count > 0) {
      const pProg = depth ? this.pineDepthProgram : this.pineProgram;
      this.setup(pProg, camera, state, time);
      this.uniform(pProg, 'shadowOrigin', this.shadowOrigin);
      this.uniform(pProg, 'shadowPass', Number(depth));
      this.uniform(pProg, 'pine', 1);
      this.uniform(pProg, 'lightDir', lightDir);
      this.uniform(pProg, 'reach', this.canvas.width <= 900 ? FOREST_REACH_LOW : FOREST_REACH_HIGH);
      if (!depth) this.bindShadowForProgram(pProg);
      gl.bindVertexArray(this.pines.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, this.pines.count, gl.UNSIGNED_SHORT, 0, this.pines.forest.count);
    }
    gl.bindVertexArray(null);
  }

  private updateShadows(camera: CameraState, state: RenderState, time: number, elev: ElevationView) {
    const gl = this.gl;
    const x = state.map === 2 ? Math.round(camera.eye[0] / 256) * 256 : 0;
    const z = state.map === 2 ? Math.round(camera.eye[2] / 256) * 256 : 0;
    const key = [state.map, state.atmosphere === 'golden', x, z].join('/');
    let dirty = this.shadowKey !== key;

    if (state.map === 2) {
      if (!this.pines) {
        const vao = this.trackVao();
        const vbo = this.trackBuffer();
        const ibo = this.trackBuffer();
        const instanceBuf = this.trackBuffer();
        const { vertices, indices } = pineMesh();
        const forest = new PineForest();
        const strideBytes = PINE_STRIDE_FLOATS * 4;

        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
        // loc 0: vec3 pos, loc 1: vec2 uv, loc 2: float kind
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, strideBytes, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, strideBytes, 12);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 1, gl.FLOAT, false, strideBytes, 20);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

        // loc 3: instanced vec4 (wx, wy, wz, scale) — preallocated for bufferSubData updates
        const capacity = forest.instances.byteLength;
        gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
        gl.bufferData(gl.ARRAY_BUFFER, capacity, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 16, 0);
        gl.vertexAttribDivisor(3, 1);

        gl.bindVertexArray(null);
        this.pines = { vao, buffer: instanceBuf, capacity, count: indices.length, forest };
      }
      const { forest, buffer } = this.pines;
      if (forest.update(x, z, this.canvas.width <= 900, elev)) {
        const slice = forest.instances.subarray(0, forest.count * 4);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        if (slice.byteLength > this.pines.capacity) {
          this.pines.capacity = slice.byteLength;
          gl.bufferData(gl.ARRAY_BUFFER, slice, gl.DYNAMIC_DRAW);
        } else if (slice.byteLength > 0) {
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, slice);
        }
        dirty = true;
      }
    }

    if (dirty && this.shadowValid) {
      this.shadowKey = key;
      this.shadowOrigin = [x, z];
      // Unbind shadow texture from unit 1 during shadow rendering to avoid feedback loop
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindSampler(1, null);
      gl.activeTexture(gl.TEXTURE0);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFrame);
      gl.viewport(0, 0, this.shadowSize, this.shadowSize);
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      this.drawArchitecture(camera, state, time, true);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  prepare(map: number, eyeX = 0, eyeZ = 0): void {
    this.elevationTexture(map, eyeX, eyeZ);
    if (map !== 2) this.syncLandmarkChunks(map);
    this.sceneryBuffers(map);
  }

  private drawSurfaces(
    camera: CameraState,
    state: RenderState,
    time: number,
    objects: RenderObject[],
    aspect: number,
    elev: ElevationView & { texture: WebGLTexture },
    opts: { clipY: number; isReflection: boolean; hasReflection: boolean; viewportW: number; viewportH: number }
  ): void {
    const gl = this.gl;
    this.setup(this.terrain, camera, state, time);
    this.uniform(this.terrain, 'shadowOrigin', this.shadowOrigin);
    this.uniform(this.terrain, 'elevationOrigin', [elev.originX, elev.originZ]);
    this.uniform(this.terrain, 'elevationSpan', ELEVATION_SPAN);
    this.uniform(this.terrain, 'elevationTexel', ELEVATION_STEP);
    this.uniform(this.terrain, 'viewportSize', [opts.viewportW, opts.viewportH]);
    this.uniform(this.terrain, 'clipY', opts.clipY);
    this.uniform(this.terrain, 'isReflection', opts.isReflection ? 1.0 : 0.0);
    this.uniform(this.terrain, 'elevation', 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, elev.texture);
    this.bindShadowForProgram(this.terrain);

    const useRefl = !opts.isReflection && opts.hasReflection && Boolean(this.reflRt?.valid);
    this.uniform(this.terrain, 'hasReflection', useRefl ? 1.0 : 0.0);
    if (useRefl && this.reflRt) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.reflRt.colorTex);
      gl.bindSampler(2, null);
      this.uniform(this.terrain, 'reflectionMap', 2);
      gl.activeTexture(gl.TEXTURE0);
    }

    const player = objects.find((obj) => !obj.kind);
    this.uniform(this.terrain, 'jet', player?.pos ?? [1e8, 0, 1e8]);

    const centerX = Math.floor(camera.eye[0] / patchSize);
    const centerZ = Math.floor(camera.eye[2] / patchSize);
    const reach = Math.ceil(mapRadius / patchSize);
    const patches = this.patchList;
    patches.length = 0;
    for (let z = centerZ - reach; z <= centerZ + reach; z++) {
      for (let x = centerX - reach; x <= centerX + reach; x++) {
        const cornerX = x * patchSize;
        const cornerZ = z * patchSize;
        const center: Vec3 = [cornerX + patchSize / 2, TERRAIN_HEIGHT / 2, cornerZ + patchSize / 2];
        if (!visibleBounds(center, 484, camera, aspect, mapRadius)) continue;
        patches.push([
          cornerX,
          cornerZ,
          Math.hypot(center[0] - camera.eye[0], center[2] - camera.eye[2]),
        ]);
      }
    }
    patches.sort((a, b) => a[2] - b[2]);
    for (let i = 0; i < patches.length; i++) {
      this.origins[2 * i] = patches[i][0];
      this.origins[2 * i + 1] = patches[i][1];
    }

    this.uniform(this.terrain, 'landmark', 0);
    const slice = this.origins.subarray(0, patches.length * 2);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    if (slice.byteLength > this.instancesCapacity) {
      this.instancesCapacity = slice.byteLength;
      gl.bufferData(gl.ARRAY_BUFFER, slice, gl.STREAM_DRAW);
    } else if (slice.byteLength > 0) {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, slice);
    }

    gl.enable(gl.CULL_FACE);
    let start = 0;
    for (let i = 0; i < this.patches.length; i++) {
      let end = start;
      while (end < patches.length && patches[end][2] <= terrainRanges[i]) end++;
      if (end === start) continue;
      const mesh = this.patches[i];
      gl.bindVertexArray(mesh.vao);
      gl.vertexAttribPointer(this.terrainOffset, 2, gl.FLOAT, false, 0, start * 8);
      gl.drawElementsInstanced(gl.TRIANGLES, mesh.count, mesh.type, 0, end - start);
      start = end;
    }
    gl.disable(gl.CULL_FACE);

    const lmCenter: Vec3 = state.map === 1 ? [GLACIER_VAULT.x, 200, GLACIER_VAULT.z] : [VOLCANO.x, 220, VOLCANO.z];
    const lmRadius = state.map === 1 ? 400 : 435;
    if (state.map !== 2 && visibleBounds(lmCenter, lmRadius, camera, aspect, mapRadius)) {
      const gpuChunks = this.syncLandmarkChunks(state.map);
      this.uniform(this.terrain, 'landmark', 1);
      for (const chunk of gpuChunks.values()) {
        if (!visibleBounds(chunk.center, chunk.radius, camera, aspect, mapRadius)) continue;
        gl.bindVertexArray(chunk.handle.vao);
        gl.drawElements(gl.TRIANGLES, chunk.handle.count, chunk.handle.type, 0);
      }
    }

    gl.bindVertexArray(null);
  }

  private renderPlanarReflection(
    camera: CameraState,
    state: RenderState,
    time: number,
    objects: RenderObject[],
    elev: ElevationView & { texture: WebGLTexture }
  ): boolean {
    const rt = this.reflRt;
    if (!rt || !rt.valid) return false;
    // Skip reflection pass when underwater, inverted, or looking high into zenith
    if (camera.eye[1] <= WATER_LEVEL + 0.5 || camera.up[1] < -0.25 || (camera.front[1] > 0.32 && camera.eye[1] > 210)) {
      return false;
    }
    const gl = this.gl;
    const reflCam: CameraState = {
      eye: [camera.eye[0], WATER_LEVEL * 2 - camera.eye[1], camera.eye[2]],
      front: [camera.front[0], -camera.front[1], camera.front[2]],
      right: [camera.right[0], -camera.right[1], camera.right[2]],
      up: [camera.up[0], -camera.up[1], camera.up[2]],
      fov: camera.fov,
    };

    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
    gl.viewport(0, 0, rt.width, rt.height);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // Sky dome
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
    this.setup(this.sky, reflCam, state, time);
    gl.bindVertexArray(this.skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.depthMask(true);

    // Mirror winding so front-face culling stays accurate
    gl.frontFace(gl.CW);
    this.drawSurfaces(reflCam, state, time, objects, this.canvas.width / Math.max(1, this.canvas.height), elev, {
      clipY: WATER_LEVEL,
      isReflection: true,
      hasReflection: false,
      viewportW: rt.width,
      viewportH: rt.height,
    });
    this.drawArchitecture(reflCam, state, time, false);
    gl.frontFace(gl.CCW);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return true;
  }

  private runPostProcess(camera: CameraState, state: RenderState, time: number): void {
    const gl = this.gl;
    const scene = this.sceneRt!;
    const atmo = atmosphereIndex(state.atmosphere, state.night);
    const isNight = atmo === 2 || atmo === 4 || state.night;
    const aspect = scene.width / Math.max(1, scene.height);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.skyVao);

    // 1. GTAO quarter-res + separable depth-aware bilateral blur
    if (this.gtaoRt?.valid && this.gtaoBlurRt?.valid && scene.depthTex) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.gtaoRt.fbo);
      gl.viewport(0, 0, this.gtaoRt.width, this.gtaoRt.height);
      gl.useProgram(this.gtaoProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, scene.depthTex);
      this.uniform(this.gtaoProgram, 'sceneDepth', 0);
      this.uniform(this.gtaoProgram, 'texelSize', [1 / this.gtaoRt.width, 1 / this.gtaoRt.height]);
      this.uniform(this.gtaoProgram, 'aspect', aspect);
      this.uniform(this.gtaoProgram, 'fov', camera.fov);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // Horizontal bilateral blur
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.gtaoBlurRt.fbo);
      gl.useProgram(this.gtaoBlurProgram);
      gl.bindTexture(gl.TEXTURE_2D, this.gtaoRt.colorTex);
      this.uniform(this.gtaoBlurProgram, 'src', 0);
      this.uniform(this.gtaoBlurProgram, 'dir', [1 / this.gtaoRt.width, 0]);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // Vertical bilateral blur back into gtaoRt
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.gtaoRt.fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.gtaoBlurRt.colorTex);
      this.uniform(this.gtaoBlurProgram, 'dir', [0, 1 / this.gtaoRt.height]);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    // 2. Multi-level emissive HDR bloom (quarter-res tight + eighth-res wide)
    const runBlur = (src: RenderTarget, tmp: RenderTarget) => {
      gl.useProgram(this.gaussianBlurProgram);
      this.uniform(this.gaussianBlurProgram, 'src', 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, tmp.fbo);
      gl.viewport(0, 0, tmp.width, tmp.height);
      gl.bindTexture(gl.TEXTURE_2D, src.colorTex);
      this.uniform(this.gaussianBlurProgram, 'dir', [1 / src.width, 0]);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.bindFramebuffer(gl.FRAMEBUFFER, src.fbo);
      gl.bindTexture(gl.TEXTURE_2D, tmp.colorTex);
      this.uniform(this.gaussianBlurProgram, 'dir', [0, 1 / src.height]);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };

    if (this.bloomARt?.valid && this.bloomATmpRt?.valid && this.bloomBRt?.valid && this.bloomBTmpRt?.valid) {
      // Quarter-res bright extract
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomARt.fbo);
      gl.viewport(0, 0, this.bloomARt.width, this.bloomARt.height);
      gl.useProgram(this.bloomExtractProgram);
      gl.bindTexture(gl.TEXTURE_2D, scene.colorTex);
      this.uniform(this.bloomExtractProgram, 'src', 0);
      this.uniform(this.bloomExtractProgram, 'threshold', this.isHdr ? 1.05 : 0.78);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // Eighth-res downsample extract from bloomA
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomBRt.fbo);
      gl.viewport(0, 0, this.bloomBRt.width, this.bloomBRt.height);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomARt.colorTex);
      this.uniform(this.bloomExtractProgram, 'threshold', 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      runBlur(this.bloomARt, this.bloomATmpRt);
      runBlur(this.bloomBRt, this.bloomBTmpRt);
      runBlur(this.bloomBRt, this.bloomBTmpRt);
    }

    // 3. Crepuscular God Rays (quarter-res radial depth march from projected sun)
    let godRayTint: Vec3 = [0.46, 0.36, 0.24];
    if (atmo === 1) godRayTint = [0.85, 0.42, 0.16];
    else if (atmo === 2 || atmo === 4 || isNight) godRayTint = [0.10, 0.16, 0.28];
    else if (atmo === 3) godRayTint = [0, 0, 0];

    if (this.godRayRt?.valid && scene.depthTex) {
      const sunDir: Vec3 =
        atmo === 1 ? norm([-0.37, 0.135, 0.92]) : norm([-0.48, 0.325, 0.82]);
      const sunZ = dot(sunDir, camera.front);
      const sunFacing = clamp((sunZ - 0.05) / 0.55, 0, 1);
      const invZ = 1 / Math.max(sunZ, 0.12);
      const sx = (dot(sunDir, camera.right) * invZ) / (aspect * camera.fov);
      const sy = (dot(sunDir, camera.up) * invZ) / camera.fov;
      const sunUv: [number, number] = [sx * 0.5 + 0.5, sy * 0.5 + 0.5];
      const offscreenFade = clamp(1 - Math.max(0, Math.hypot(sunUv[0] - 0.5, sunUv[1] - 0.5) - 0.85) * 0.9, 0, 1);
      const rayStrength = atmo === 3 ? 0 : sunFacing * offscreenFade * (atmo === 1 ? 0.85 : isNight ? 0.28 : 0.48);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.godRayRt.fbo);
      gl.viewport(0, 0, this.godRayRt.width, this.godRayRt.height);
      gl.useProgram(this.godRayProgram);
      gl.bindTexture(gl.TEXTURE_2D, scene.depthTex);
      this.uniform(this.godRayProgram, 'sceneDepth', 0);
      this.uniform(this.godRayProgram, 'sunUv', sunUv);
      this.uniform(this.godRayProgram, 'intensity', rayStrength);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    // 4. Final ACES Filmic composite to screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.compositeProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, scene.colorTex);
    this.uniform(this.compositeProgram, 'sceneColor', 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.gtaoRt?.valid ? this.gtaoRt.colorTex : scene.colorTex);
    gl.bindSampler(1, null);
    this.uniform(this.compositeProgram, 'gtaoTex', 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomARt?.valid ? this.bloomARt.colorTex : scene.colorTex);
    gl.bindSampler(2, null);
    this.uniform(this.compositeProgram, 'bloomTight', 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomBRt?.valid ? this.bloomBRt.colorTex : scene.colorTex);
    gl.bindSampler(3, null);
    this.uniform(this.compositeProgram, 'bloomWide', 3);

    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.godRayRt?.valid ? this.godRayRt.colorTex : scene.colorTex);
    gl.bindSampler(4, null);
    this.uniform(this.compositeProgram, 'godRayTex', 4);

    this.uniform(this.compositeProgram, 'hdr', this.isHdr ? 1.0 : 0.0);
    this.uniform(this.compositeProgram, 'texelSize', [1 / scene.width, 1 / scene.height]);
    this.uniform(this.compositeProgram, 'aoStrength', this.gtaoRt?.valid ? (isNight ? 0.52 : 0.65) : 0.0);
    this.uniform(this.compositeProgram, 'exposure', atmo === 1 ? 1.06 : isNight ? 1.18 : 1.02);
    this.uniform(this.compositeProgram, 'bloomStrength', this.bloomARt?.valid ? (isNight ? 0.56 : 0.36) : 0.0);
    this.uniform(this.compositeProgram, 'godRayTint', godRayTint);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
    void time;
  }

  render(
    camera: CameraState,
    state: RenderState,
    time: number,
    objects: RenderObject[],
    trails: RenderTrail[],
    target = 640
  ): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    const viewW = this.canvas.clientWidth || innerWidth;
    const viewH = this.canvas.clientHeight || innerHeight;
    const pixelScale = state.showroom
      ? Math.min(devicePixelRatio, 1920 / viewW, 1280 / viewH)
      : Math.min(devicePixelRatio, target / viewW, (target * 0.85) / viewH);
    const width = Math.max(1, Math.round(viewW * pixelScale));
    const height = Math.max(1, Math.round(viewH * pixelScale));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);

    // Showroom / Hangar: direct transparent render preserving CSS alpine backdrop
    if (state.showroom) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      this.drawJets(camera, state, time, objects);
      return;
    }

    const useOffscreen = this.ensureRenderTargets(width, height);
    const elev = this.elevationTexture(state.map, camera.eye[0], camera.eye[2]);
    this.updateShadows(camera, state, time, elev);

    let hasReflection = false;
    if (useOffscreen && this.sceneRt) {
      hasReflection = this.renderPlanarReflection(camera, state, time, objects, elev);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneRt.fbo);
      gl.viewport(0, 0, width, height);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
    }

    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // Sky dome
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
    this.setup(this.sky, camera, state, time);
    gl.bindVertexArray(this.skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.depthMask(true);

    // Terrain, water, landmarks, architecture & pine forest
    this.drawSurfaces(camera, state, time, objects, width / Math.max(1, height), elev, {
      clipY: -1e6,
      isReflection: false,
      hasReflection,
      viewportW: width,
      viewportH: height,
    });
    this.drawArchitecture(camera, state, time, false);

    // Jets (opaque pass + additive afterburner plume pass)
    this.drawJets(camera, state, time, objects);

    // Structures (with proper alpha blending for ring/rearm/pilot/parachute!)
    this.setup(this.points, camera, state, time);
    const transparentStructures = this.transparentList;
    transparentStructures.length = 0;
    for (const object of objects) {
      if (!object.kind || !this.structures.has(object.kind)) continue;
      if (
        object.kind === 'ring' ||
        object.kind === 'rearm' ||
        object.kind === 'pilot' ||
        object.kind === 'parachute' ||
        (object.opacity !== undefined && object.opacity < 0.99)
      ) {
        transparentStructures.push(object);
      } else {
        this.draw(object);
      }
    }
    if (transparentStructures.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (const object of transparentStructures) {
        const isGate = object.kind === 'ring' || object.kind === 'rearm';
        gl.depthMask(!isGate);
        this.draw(object);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // Tapered camera-facing quad ribbon contrails
    if (trails.length > 0) {
      this.setup(this.trailProgram, camera, state, time);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(this.trailVao);
      for (const trail of trails) this.drawTrail(trail.samples, time, trail.opacity ?? 1, camera);
      gl.bindVertexArray(null);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // Upgraded particle effects: alpha-blended smoke/debris first, then additive HDR fire/sparks/glow
    this.setup(this.points, camera, state, time);
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    for (const object of objects) {
      if (!object.kind || !this.effects.has(object.kind)) continue;
      if (!effectCategory(object.kind).additive) this.draw(object);
    }
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    for (const object of objects) {
      if (!object.kind || !this.effects.has(object.kind)) continue;
      if (effectCategory(object.kind).additive) this.draw(object);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    if (useOffscreen && this.sceneRt) {
      this.runPostProcess(camera, state, time);
    }
  }

  drawTrail(trail: TrailSample[], time: number, opacity: number, camera?: CameraState): void {
    if (trail.length < 2) return;
    const gl = this.gl;
    const start = Math.max(0, trail.length - MAX_TRAIL_SAMPLES);
    const count = trail.length - start;
    const eye = camera?.eye ?? [0, 0, 0];

    for (const wing of ['left', 'right'] as const) {
      let offset = 0;
      for (let i = 0; i < count; i++) {
        const idx = start + i;
        const point = trail[idx];
        const age = Math.max(0, time - point.time);
        const fade = clamp(1 - age / TRAIL_MAX_AGE, 0, 1);
        const alpha = fade * fade * 0.72 * opacity;
        const p = point[wing];

        // Segment tangent along trail
        const prev = trail[Math.max(start, idx - 1)][wing];
        const next = trail[Math.min(trail.length - 1, idx + 1)][wing];
        const tan = norm(sub(next, prev));
        const toCam = norm(sub(eye, p));
        let side = cross(tan, toCam);
        const sLen = Math.hypot(side[0], side[1], side[2]);
        side = sLen > 0.001 ? [side[0] / sLen, side[1] / sLen, side[2] / sLen] : [1, 0, 0];

        // Taper smoothly from crisp wingtip vortex to soft dispersed tail
        const halfW = 0.22 + (1 - fade) * 0.85;
        this.trailData[offset++] = p[0] - side[0] * halfW;
        this.trailData[offset++] = p[1] - side[1] * halfW;
        this.trailData[offset++] = p[2] - side[2] * halfW;
        this.trailData[offset++] = alpha;
        this.trailData[offset++] = 0.0;

        this.trailData[offset++] = p[0] + side[0] * halfW;
        this.trailData[offset++] = p[1] + side[1] * halfW;
        this.trailData[offset++] = p[2] + side[2] * halfW;
        this.trailData[offset++] = alpha;
        this.trailData[offset++] = 1.0;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.trailBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.trailData.subarray(0, offset));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, count * 2);
    }
  }

  private loadJetModels(onProgress?: (pct: number, status: string) => void): Promise<void> {
    if (typeof fetch !== 'function') {
      onProgress?.(95, 'Preparing first frame…');
      return Promise.resolve();
    }
    const loadedBytes = JET_MODEL_METAS.map(() => 0);
    const totalBytes = JET_MODEL_METAS.map((m) => m.bytes);
    let doneCount = 0;

    const emit = () => {
      const got = loadedBytes.reduce((a, b) => a + b, 0);
      const sum = Math.max(1, totalBytes.reduce((a, b) => a + b, 0));
      const frac = Math.min(1, got / sum);
      const pct = Math.min(95, Math.round(15 + frac * 80));
      onProgress?.(pct, doneCount < JET_MODEL_METAS.length ? `Loading aircraft (${doneCount}/${JET_MODEL_METAS.length})…` : 'Preparing first frame…');
    };

    const tasks = JET_MODEL_METAS.map(async (meta, idx) => {
      try {
        const res = await fetch(meta.url);
        if (!res.ok) throw new Error(`Model fetch failed (${meta.id}): ${res.status}`);
        const contentLen = Number(res.headers.get('content-length') || 0);
        if (contentLen > 0) totalBytes[idx] = contentLen;

        let buf: ArrayBuffer;
        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          const chunks: Uint8Array[] = [];
          let received = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(value);
              received += value.byteLength;
              loadedBytes[idx] = received;
              emit();
            }
          }
          const merged = new Uint8Array(received);
          let off = 0;
          for (const ch of chunks) {
            merged.set(ch, off);
            off += ch.byteLength;
          }
          buf = merged.buffer;
        } else {
          buf = await res.arrayBuffer();
          loadedBytes[idx] = buf.byteLength;
        }

        if (this.disposed) return;
        const parsed = parseLojModel(buf);
        const gl = this.gl;
        if (this.disposed || gl.isContextLost()) return;
        const vao = this.trackVao();
        const vbo = this.trackBuffer();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, parsed.data, gl.STATIC_DRAW);
        for (const [slot, width, offset] of [[0, 3, 0], [1, 3, 12], [2, 1, 24]]) {
          gl.enableVertexAttribArray(slot);
          gl.vertexAttribPointer(slot, width, gl.FLOAT, false, 28, offset);
        }
        gl.bindVertexArray(null);
        this.models[meta.id] = {
          vao,
          count: parsed.data.length / 7,
          plumeStart: parsed.plumeStart,
          isModel: true,
          doubleSided: parsed.doubleSided,
        };
        setModelWingtipOffset(meta.id, meta.tipOffset);
      } catch {
        setModelWingtipOffset(meta.id, null);
        loadedBytes[idx] = totalBytes[idx];
      } finally {
        doneCount++;
        emit();
      }
    });

    return Promise.all(tasks).then(() => {
      onProgress?.(96, 'Warming up scene…');
    });
  }

  private drawJets(camera: CameraState, state: RenderState, time: number, objects: RenderObject[]) {
    const { gl, jet } = this;
    this.setup(jet, camera, state, time);
    const studio = Boolean(state.showroom);
    const viewW = this.canvas.clientWidth || innerWidth;
    const viewH = this.canvas.clientHeight || innerHeight;
    const portrait = viewW < 720 && viewH > viewW;
    this.uniform(jet, 'studio', Number(studio));
    if (studio) this.uniform(jet, 'night', hangarDusk(time) * 0.78);
    const drift = Math.min(0, camera.front[0]) * 0.105;
    this.uniform(jet, 'offset', !studio ? [0, 0] : portrait ? [0.055 + drift, 0.15] : [0.335 + drift, 0.135]);
    this.uniform(
      jet,
      'lightDir',
      studio ? [-0.41, 0.65, -0.79] : state.atmosphere === 'golden' ? [-0.75, 0.32, 0.63] : [-0.59, 0.71, 0.38]
    );

    for (const obj of objects) {
      if (obj.kind) continue;
      const spec = planes[obj.type ?? 0] ?? planes[0];
      const { front, rolledRight, rolledUp } = aircraftBasis(obj.yaw ?? 0, obj.pitch ?? 0, obj.roll ?? 0);
      const size = spec.size * (obj.scale ?? 1);
      const boost = obj.boost ?? 0;
      this.uniform(jet, 'jetType', spec.id);
      this.uniform(jet, 'origin', obj.pos);
      this.uniform(jet, 'axisX', scale(rolledRight, size));
      this.uniform(jet, 'axisY', scale(rolledUp, size));
      this.uniform(jet, 'axisZ', scale(front, size));
      const finish = obj.livery ? finishFor(spec, obj.livery) : spec;
      this.uniform(jet, 'paint', finish.color);
      this.uniform(jet, 'accent', obj.tint ?? finish.accent);
      this.uniform(jet, 'span', AIRCRAFT_WING_GEOMETRY[spec.id].span);
      this.uniform(jet, 'boost', boost);
      this.uniform(jet, 'opacity', obj.opacity ?? 1);
      this.uniform(jet, 'cloaked', Number(Boolean(obj.cloaked)));

      const distToCam = Math.hypot(
        obj.pos[0] - camera.eye[0],
        obj.pos[1] - camera.eye[1],
        obj.pos[2] - camera.eye[2]
      );
      // Use lightweight procedural airframe for distant horizon bots (> 780m) to save GPU vertex throughput
      const useLod = !studio && distToCam > 780;
      const model = useLod ? this.proceduralModels[spec.id] : this.models[spec.id];
      const meta = JET_MODEL_METAS[spec.id];
      const plumeStart = model.plumeStart ?? model.count;
      const plumeCount = model.count - plumeStart;
      this.uniform(jet, 'isModel', Number(Boolean(model.isModel)));
      this.uniform(jet, 'radomeZ', meta ? meta.radomeZ : 10.55);
      this.uniform(jet, 'nozzleZ', meta ? meta.nozzleZ : -11.35);
      this.uniform(jet, 'stealthGlass', Number(Boolean(meta?.isStealthGlass)));
      if (model.isModel && meta) this.uniform(jet, 'span', meta.span);
      gl.bindVertexArray(model.vao);

      // Opaque airframe pass (procedural airframes use CW front-face; double-sided LOJ1 models disable culling)
      const opaqueBlend = Boolean(obj.cloaked) || (obj.opacity !== undefined && obj.opacity < 0.99);
      if (model.doubleSided) {
        gl.disable(gl.CULL_FACE);
      } else {
        gl.enable(gl.CULL_FACE);
        gl.frontFace(gl.CW);
      }
      gl.depthMask(!opaqueBlend);
      if (opaqueBlend) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      } else {
        gl.disable(gl.BLEND);
      }
      gl.drawArrays(gl.TRIANGLES, 0, plumeStart);

      // Additive volumetric afterburner plume pass
      if (plumeCount > 0 && boost > 0.05) {
        gl.disable(gl.CULL_FACE);
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.drawArrays(gl.TRIANGLES, plumeStart, plumeCount);
      }
    }

    gl.frontFace(gl.CCW);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  draw(object: RenderObject): void {
    const gl = this.gl;
    const structure = object.kind ? this.structures.get(object.kind) : undefined;
    const effect = object.kind ? this.effects.get(object.kind) : undefined;
    const model = structure ?? effect;
    if (!model) return;
    const { front, rolledRight, rolledUp } = aircraftBasis(
      object.yaw || 0,
      object.pitch || 0,
      object.roll || 0
    );
    const modelScale = object.scale ?? 1;

    const triangles =
      object.kind === 'ring' ||
      object.kind === 'rearm' ||
      object.kind === 'pilot' ||
      object.kind === 'parachute';
    const pointSize = object.size ?? (structure ? 3.4 : 3);
    const fxCat = effect && object.kind ? effectCategory(object.kind) : { fxKind: 0, additive: false };
    this.uniform(this.points, 'origin', object.pos);
    this.uniform(this.points, 'axisX', scale(rolledRight, modelScale));
    this.uniform(this.points, 'axisY', scale(rolledUp, modelScale));
    this.uniform(this.points, 'axisZ', scale(front, modelScale));
    this.uniform(this.points, 'size', pointSize);
    this.uniform(this.points, 'emissive', 1);
    this.uniform(this.points, 'softness', effect && (object.kind === 'smoke' || object.kind === 'debris') ? 1 : effect ? 2 : 0);
    this.uniform(this.points, 'fxKind', fxCat.fxKind);
    this.uniform(this.points, 'tintStrength', Number(Boolean(object.tint)));
    this.uniform(this.points, 'tint', object.tint ?? [0, 0, 0]);
    this.uniform(this.points, 'gate', Number(triangles));
    this.uniform(this.points, 'opacity', object.opacity ?? (triangles && pointSize < 3 ? 0.87 : 1));
    gl.bindVertexArray(model.vao);
    gl.drawArrays(triangles ? gl.TRIANGLES : gl.POINTS, 0, model.count);
  }
}

export function cameraAt(eye: Vec3, target: Vec3, roll = 0, fov = 0.65): CameraState {
  const front = norm([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
  let right = norm(cross([0, 1, 0], front));
  if (Math.hypot(right[0], right[1], right[2]) < 0.01) right = [1, 0, 0];
  const up = cross(front, right);
  return {
    eye,
    front,
    fov,
    right: add(scale(right, Math.cos(roll)), scale(up, Math.sin(roll))),
    up: add(scale(up, Math.cos(roll)), scale(right, -Math.sin(roll))),
  };
}
