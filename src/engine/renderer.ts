import { hangarDusk } from './lighting';
import { patchSize, terrainPatch } from './terrain-mesh';
import { sites } from '../../shared/regions.js';
import { buildSite } from './scenery';
import { PINE_STRIDE_FLOATS, PineForest, pineMesh, type ElevationView } from './forest';
import { pineFragment, pineVertex, sceneryFragment, sceneryVertex } from './scenery-shaders';
import { rescueMesh } from './rescue';
import { finishFor } from './livery';
import { airframe, airframePlumeStart, jetFragment, jetVertex } from './airframe';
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
out float vScorch;
uniform vec3 eye, right, up, front;
uniform vec2 elevationOrigin;
uniform float aspect, fov, landmark, elevationSpan, elevationTexel, clock;
uniform int map;
uniform sampler2D elevation;

vec2 groundSample(vec2 p) {
  vec2 uv = clamp((p - elevationOrigin + 0.5 * elevationTexel) / elevationSpan, 0.0, 1.0);
  return textureLod(elevation, uv, 0.0).rg;
}

float groundAt(vec2 p) {
  vec2 s = groundSample(p);
  float h = s.r * ${TERRAIN_HEIGHT}.0;
  float stepped = max(${WATER_LEVEL.toFixed(1)}, floor(h * 0.25 + 0.0001) * 4.0);
  return mix(stepped, max(${WATER_LEVEL.toFixed(1)}, h), smoothstep(0.02, 0.25, s.g));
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
  } else {
    vec2 p = world.xz;
    vec2 s = groundSample(p);
    float baseY = groundAt(p);
    float dx = groundAt(p + vec2(12.0, 0.0)) - groundAt(p - vec2(12.0, 0.0));
    float dz = groundAt(p + vec2(0.0, 12.0)) - groundAt(p - vec2(0.0, 12.0));
    normal = normalize(vec3(-dx, 24.0, -dz));
    vScorch = s.g;

    float distCam = length(p - eye.xz);
    float dispFade = 1.0 - smoothstep(450.0, 1850.0, distCam);
    if (baseY <= ${WATER_LEVEL.toFixed(1)} + 0.02) {
      // Animated ocean/river wave vertex displacement
      float wave = sin(p.x * 0.045 + clock * 1.45) * cos(p.y * 0.038 - clock * 1.15) * 0.42
                 + sin((p.x + p.y) * 0.095 - clock * 2.1) * 0.18;
      float shore = smoothstep(4.0, 10.5, s.r * ${TERRAIN_HEIGHT}.0);
      baseY += wave * (1.0 - shore * 0.65) * dispFade;
    } else {
      // Subtle displacement mapping: ridged rock relief + crater rim uplift
      float slope = 1.0 - max(0.0, normal.y);
      float ridge = abs(microNoise(p * 0.042) * 2.0 - 1.0);
      float rockLift = (0.5 - ridge) * 2.2 * smoothstep(0.18, 0.55, slope) * smoothstep(26.0, 75.0, baseY);
      float rimUplift = smoothstep(0.05, 0.35, s.g) * (1.0 - smoothstep(0.45, 0.92, s.g)) * 1.65;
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
in float vScorch;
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

void main() {
  // Compute ALL screen derivatives & unconditional LOD lookups before any early return.
  vec3 p = world;
  vec3 dPdx = dFdx(p);
  vec3 dPdy = dFdy(p);
  float footprint = length(fwidth(p.xz));
  vec2 elevUv = clamp((p.xz - elevationOrigin + 0.5 * elevationTexel) / elevationSpan, 0.0, 1.0);
  vec2 elevSample = textureLod(elevation, elevUv, 0.0).rg;

  if (clipY > -1e4 && p.y < clipY + (isReflection > 0.5 ? 0.06 : 0.0)) discard;

  float dist = length(direction);
  vec3 ray = direction / max(dist, 1.0);
  vec3 V = -ray;
  vec3 sky = computeSkyRadiance(ray, false);
  float fogFast = smoothstep(atmo == 3 ? 1600.0 : 2500.0, 3900.0, dist);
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
      surfaceNormal = normalize(mix(surfaceNormal, facet, 0.28 * (1.0 - smoothstep(4.0, 24.0, footprint))));
    }
  }

  float slope = 1.0 - max(0.0, surfaceNormal.y);
  float detail = 1.0 - smoothstep(320.0, 2200.0, dist);
  float scorch = landmark > 0.5 ? vScorch : elevSample.g;
  float jitter = hash21(floor(gl_FragCoord.xy));
  float isNight = float(atmo == 2 || atmo == 4 || night > 0.5);
  vec3 sunDir = computeSunDir();

  vec3 albedo = vec3(0.5);
  float roughness = 0.82;
  float metallic = 0.0;
  vec3 emission = vec3(0.0);
  vec3 sssGlow = vec3(0.0);
  bool isWater = false;
  float waterDepth = 0.0;

  if (landmark > 0.5 && map == 0) {
    // Ashmouth Caldera: basalt, glowing magma caustics & flowing lava flow-map
    vec2 q = p.xz - vec2(${VOLCANO.x}.0, ${VOLCANO.z}.0);
    float rad = length(q);
    float warp = fbm2Fast(q * 0.018 + vec2(p.y * 0.009, -p.y * 0.007)) * 2.4;
    float crackA = 1.0 - abs(2.0 * fbm2Fast(q * 0.042 + vec2(warp, p.y * 0.034)) - 1.0);
    float crackB = 1.0 - abs(2.0 * fbm2Fast(q * 0.071 - vec2(p.y * 0.028, warp)) - 1.0);
    float veins = pow(clamp(crackA * crackB * 1.44, 0.0, 1.0), 4.2);
    float mCaust = magmaCaustics(q + vec2(warp * 6.0), clock);

    albedo = mix(vec3(0.042, 0.034, 0.040), vec3(0.135, 0.095, 0.088), smoothstep(20.0, 350.0, p.y));
    albedo *= 0.86 + 0.28 * fbm2Fast(p.xz * 0.036 + p.y * 0.024);
    roughness = mix(0.86, 0.52, veins);

    // Analytical micro-normal perturbation
    vec2 nGrad = vec2(
      fbm2Fast(p.xz * 0.08 + vec2(0.4, 0.0)) - fbm2Fast(p.xz * 0.08 - vec2(0.4, 0.0)),
      fbm2Fast(p.xz * 0.08 + vec2(0.0, 0.4)) - fbm2Fast(p.xz * 0.08 - vec2(0.0, 0.4))
    );
    surfaceNormal = normalize(surfaceNormal + vec3(nGrad.x, 0.0, nGrad.y) * 0.55 * detail);

    float inside = smoothstep(0.04, 0.45, -surfaceNormal.y) + 1.0 - smoothstep(95.0, 158.0, rad);
    float pulse = 0.84 + 0.16 * sin(clock * 2.1 + p.y * 0.04 + warp);
    emission = mix(vec3(1.4, 0.22, 0.02), vec3(2.8, 0.85, 0.08), veins)
             * veins * (0.04 + min(1.0, inside) * 0.96) * pulse * (0.45 + 0.55 * detail);

    // Molten lava lake floor with dual-phase flow map + magma caustics
    if (p.y < 64.0 && rad < 145.0) {
      vec2 radialDir = rad > 1.0 ? q / rad : vec2(1.0, 0.0);
      vec2 swirl = vec2(-radialDir.y, radialDir.x) * 0.55 + radialDir * 0.25;
      float ph;
      vec2 flowSample = sampleFlowDual(q * 0.032, swirl * 0.9, clock, 0.14, ph);
      float molten = smoothstep(0.24, 0.72, flowSample.x * 0.65 + mCaust * 0.45);
      albedo = mix(vec3(0.04, 0.02, 0.02), albedo, smoothstep(55.0, 64.0, p.y));
      roughness = mix(0.28, roughness, smoothstep(55.0, 64.0, p.y));
      emission += mix(vec3(1.5, 0.20, 0.015), vec3(3.4, 1.35, 0.14), molten) * (0.72 + molten * 0.85);
    }

    // Scorch decal projection & glowing ember crater cracks
    if (scorch > 0.02) {
      float blastCrack = 1.0 - abs(2.0 * fbm2Fast(p.xz * 0.18 + p.y * 0.11) - 1.0);
      albedo = mix(albedo, vec3(0.022, 0.016, 0.016), smoothstep(0.04, 0.65, scorch) * 0.88);
      emission += mix(vec3(1.6, 0.25, 0.02), vec3(3.2, 1.25, 0.16), blastCrack)
                * smoothstep(0.32, 0.95, scorch) * (0.55 + blastCrack * 0.85);
    }

    // Tunnel guide light strips
    vec2 axis = abs(q);
    if (min(axis.x, axis.y) > 33.0 && min(axis.x, axis.y) < 51.0 && abs(p.y - ${VOLCANO.tunnelAltitude}.0) < 12.0) {
      float strip = 1.0 - smoothstep(2.0, 6.0, abs(mod(max(axis.x, axis.y), 35.0) - 17.5));
      emission += vec3(2.4, 0.72, 0.16) * strip * 0.9 * detail;
    }

    // Projected depot H / REFUEL decal on caldera floor pad
    if (p.y < 68.0 && rad < 34.0) {
      float ring = smoothstep(24.0, 25.5, rad) * (1.0 - smoothstep(28.5, 30.0, rad));
      float hBar = (step(abs(q.x), 7.5) * step(abs(abs(q.y) - 5.5), 1.6))
                 + (step(abs(q.y), 7.0) * step(abs(q.x), 1.6));
      float decal = clamp(ring + hBar * 0.85, 0.0, 1.0);
      emission += vec3(0.18, 1.65, 1.25) * decal * 0.55;
    }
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

    albedo = mix(obsidian, vec3(0.76, 0.88, 0.96), snowCap * 0.9);
    albedo = mix(albedo, mix(vec3(0.16, 0.48, 0.72), vec3(0.68, 0.90, 0.98), iceFacet), iceShelf * 0.84);
    roughness = mix(mix(0.45, 0.64, snowCap), 0.14, iceShelf);
    metallic = iceShelf * 0.08;

    // Glacial subsurface translucency
    float sss = pow(clamp(dot(V, -sunDir) * 0.5 + 0.5, 0.0, 1.0), 3.0) * max(0.0, 0.4 + 0.6 * surfaceNormal.y);
    sssGlow = vec3(0.14, 0.52, 0.86) * sss * (iceShelf * 0.65 + snowCap * 0.25);

    // Fracture decal
    if (scorch > 0.02) {
      float fracture = pow(clamp(1.0 - abs(2.0 * fbm2Fast(p.xz * 0.21 + p.y * 0.14) - 1.0), 0.0, 1.0), 2.2);
      albedo = mix(albedo, mix(vec3(0.025, 0.04, 0.068), vec3(0.09, 0.18, 0.28), fracture), smoothstep(0.04, 0.75, scorch) * 0.9);
    }

    // Ice refraction caustics + faint crystal bioluminescence
    emission = vec3(0.14, 0.78, 1.18) * iCaust * iceShelf * (0.34 + 0.28 * isNight) * (0.4 + 0.6 * detail);
    vec2 axis = abs(q);
    if (min(axis.x, axis.y) > 34.0 && min(axis.x, axis.y) < 54.0 && abs(p.y - ${GLACIER_VAULT.tunnelAltitude}.0) < 14.0) {
      float strip = 1.0 - smoothstep(2.0, 6.0, abs(mod(max(axis.x, axis.y), 32.0) - 16.0));
      emission += vec3(0.32, 1.65, 2.2) * strip * 0.95 * detail;
    }
  } else if (p.y <= ${WATER_LEVEL.toFixed(1)} + 0.65 && landmark < 0.5 && elevSample.r * ${TERRAIN_HEIGHT}.0 <= 11.4) {
    // Ocean & Alder River water plane: planar reflection + directional flow map + caustics + Fresnel + shore foam
    isWater = true;
    float shelves = elevSample.r * ${TERRAIN_HEIGHT}.0;
    waterDepth = clamp((${WATER_LEVEL.toFixed(1)} - shelves) / 10.0, 0.0, 1.0);
    roughness = 0.06;

    // Directional flow map (Alder River follows centerline derivative; ocean gently drifts)
    vec2 flow = vec2(0.16, -0.10);
    if (map == 2) {
      float rSlope = riverSlopeX(p.z);
      float rDist = abs(p.x - riverCenterX(p.z));
      float centerBoost = 1.0 + 0.65 * (1.0 - smoothstep(0.0, 85.0, rDist));
      flow = normalize(vec2(rSlope, 1.0)) * 0.62 * centerBoost;
    }
    float phaseBlend;
    vec2 adv = sampleFlowDual(p.xz * 0.042, flow * 1.4, clock, 0.16, phaseBlend);
    vec2 advFine = sampleFlowDual(p.xz * 0.115 + vec2(3.7, -5.2), flow * 1.8, clock, 0.24, phaseBlend);
    float waveH = adv.x * 0.62 + advFine.x * 0.38;
    vec2 waveSlope = (adv - 0.5) * 0.26 + (advFine - 0.5) * 0.16;
    surfaceNormal = normalize(vec3(waveSlope.x, 1.0, waveSlope.y));

    // Beer-Lambert shallow-to-deep water absorption
    vec3 shallowCol = map == 0 ? vec3(0.055, 0.24, 0.20) : map == 2 ? vec3(0.045, 0.26, 0.20) : vec3(0.04, 0.22, 0.36);
    vec3 deepCol = map == 0 ? vec3(0.012, 0.075, 0.095) : map == 2 ? vec3(0.006, 0.048, 0.058) : vec3(0.010, 0.052, 0.155);
    vec3 waterBody = mix(shallowCol, deepCol, smoothstep(0.08, 0.85, waterDepth));

    // Dual-layer Voronoi water caustics dancing on riverbed & coastal shallows
    float caust = waterCaustics(p.xz + flow * clock * 8.0, clock);
    float caustMask = (1.0 - smoothstep(0.08, 0.72, waterDepth)) * (0.45 + 0.55 * detail);
    waterBody += vec3(0.16, 0.42, 0.38) * caust * caustMask * (1.0 - isNight * 0.65);

    // Shoreline foam collar
    float foamNoise = vnoise(p.xz * 0.22 + flow * clock * 2.5);
    float foam = smoothstep(0.76, 0.99, 1.0 - waterDepth) * smoothstep(0.28, 0.72, foamNoise);
    waterBody = mix(waterBody, vec3(0.78, 0.88, 0.90), foam * (0.55 + 0.25 * waveH));

    // Bioluminescent shoreline algae at night / aurora / storm on Verdant Vale
    if (map == 2 && (isNight > 0.5 || atmo == 3)) {
      float bioBand = smoothstep(0.55, 0.95, 1.0 - waterDepth) * smoothstep(0.0, 0.18, waterDepth);
      float bioPulse = 0.62 + 0.38 * sin(clock * 1.4 + p.x * 0.07 + p.z * 0.05);
      float bioSpark = smoothstep(0.55, 0.92, vnoise(p.xz * 0.14 - flow * clock * 1.2));
      emission += vec3(0.06, 1.05, 0.92) * bioBand * bioPulse * bioSpark * 0.85;
    }

    // Physical Schlick Fresnel + Planar Reflection FBO (with sky fallback when skipped)
    float NdotV = max(dot(surfaceNormal, V), 0.001);
    float fresnel = 0.02 + 0.98 * pow(1.0 - NdotV, 5.0);
    vec3 reflSky = computeSkyRadiance(reflect(ray, surfaceNormal), false);
    vec3 reflCol = reflSky;
    if (hasReflection > 0.5 && isReflection < 0.5) {
      vec2 baseUv = gl_FragCoord.xy / max(viewportSize, vec2(1.0));
      vec2 distort = surfaceNormal.xz * (0.042 * (1.0 - smoothstep(200.0, 1800.0, dist)));
      vec2 rUv = clamp(baseUv + distort, vec2(0.003), vec2(0.997));
      reflCol = textureLod(reflectionMap, rUv, 0.0).rgb;
    }

    // Crisp sun specular sparkle on animated ripples
    vec3 H = normalize(V + computeSkySunDir());
    float spark = pow(max(dot(surfaceNormal, H), 0.0), 260.0);
    vec3 sunGlint = (atmo == 1 ? vec3(3.2, 1.75, 0.72) : atmo == 3 ? vec3(0.28, 0.34, 0.40) : vec3(2.8, 2.35, 1.65))
                  * spark * (1.0 - isNight * 0.72);

    albedo = mix(waterBody, reflCol, clamp(fresnel * 0.92 + 0.06, 0.0, 0.96));
    emission += sunGlint;
  } else {
    // Terrain PBR with height-based texture splatting, analytical normal map,
    // roughness map, stochastic tile variation, decals, SSS & bioluminescence.
    float macroWarp = fbm2Fast(p.xz * 0.0046);
    float strata = fbm2Fast(vec2(p.y * 0.044 + macroWarp * 3.0, (p.x * 0.61 - p.z * 0.79) * 0.0036));
    float stone = fbm2Fast(p.xz * 0.026 + macroWarp * 1.4);
    float ridgeDetail = ridgedFbm2(p.xz * 0.048);
    float grain = vnoise(p.xz * 0.14 + vec2(p.y * 0.02, -p.y * 0.015)) - 0.5;
    float tileVar = 0.88 + 0.24 * vnoise(p.xz * 0.0092 + vec2(7.3, -4.1));
    float grainContrast = 0.085 * (1.0 - smoothstep(2.5, 14.0, footprint));

    // Analytical micro-normal perturbation (stronger on rocks & strata)
    float bumpScale = (0.34 + 0.42 * smoothstep(0.18, 0.55, slope)) * detail;
    float hC = ridgeDetail;
    float hX = ridgedFbm2(p.xz * 0.048 + vec2(0.08, 0.0));
    float hZ = ridgedFbm2(p.xz * 0.048 + vec2(0.0, 0.08));
    surfaceNormal = normalize(surfaceNormal + vec3(hC - hX, 0.0, hC - hZ) * 2.4 * bumpScale);

    if (map == 0) {
      // Ember Canyon: red sandstone → terracotta strata → cliff basalt → mesa ochre → ash peak
      vec3 sand = vec3(0.24, 0.15, 0.08);
      vec3 canyonFloor = mix(sand, vec3(0.46, 0.16, 0.075), smoothstep(11.0, 48.0, p.y));
      vec3 sandstone = mix(canyonFloor, vec3(0.84, 0.36, 0.14), smoothstep(46.0, 235.0, p.y));
      vec3 cliff = mix(vec3(0.16, 0.045, 0.025), vec3(0.28, 0.095, 0.052), strata);
      vec3 mesa = vec3(0.68, 0.42, 0.22);
      vec3 ash = vec3(0.11, 0.08, 0.075);

      albedo = mix(sandstone, cliff, smoothstep(0.18, 0.52, slope));
      albedo = mix(albedo, mesa, smoothstep(245.0, 395.0, p.y) * (1.0 - slope * 0.42) * 0.72);
      albedo = mix(albedo, ash, smoothstep(415.0, 545.0, p.y) * 0.62);
      albedo *= 0.85 + 0.32 * strata;
      roughness = mix(0.86, 0.72, slope);

      // Rising faint ember glow near volcano flanks at night
      if (isNight > 0.5 && length(p.xz) < 620.0) {
        float emberSpore = smoothstep(0.72, 0.96, vnoise(p.xz * 0.045 + vec2(0.0, -clock * 0.18)));
        emission += vec3(1.15, 0.28, 0.04) * emberSpore * (1.0 - smoothstep(180.0, 620.0, length(p.xz))) * 0.45;
      }
    } else if (map == 2) {
      // Verdant Vale: wet sand → mossy meadow → conifer duff → alpine basalt → granite crest
      float grove = smoothstep(0.18, 0.82, macroWarp * 0.6 + stone * 0.52 + grain * 0.28);
      vec3 pine = mix(vec3(0.018, 0.068, 0.032), vec3(0.105, 0.22, 0.055), grove);
      vec3 grass = mix(vec3(0.068, 0.165, 0.032), vec3(0.24, 0.36, 0.082), stone);
      vec3 soil = mix(pine, grass, smoothstep(0.42, 0.76, strata + grain * 0.14));
      float cliff = smoothstep(0.22, 0.54, slope + grain * 0.2);
      vec3 basalt = mix(vec3(0.055, 0.072, 0.068), vec3(0.24, 0.25, 0.20), stone);
      vec3 shoreSand = vec3(0.42, 0.33, 0.18);
      float shoreMask = 1.0 - smoothstep(11.0, 23.0, p.y + grain * 7.0);

      albedo = mix(soil, basalt, max(cliff, smoothstep(295.0, 455.0, p.y + grain * 80.0)));
      albedo = mix(shoreSand, albedo, 1.0 - shoreMask);
      roughness = mix(mix(0.84, 0.76, cliff), 0.24, shoreMask * (1.0 - smoothstep(10.0, 15.0, p.y)));

      // Subtle glowing moss spores along damp riverbanks at night/aurora
      if (isNight > 0.5 && p.y < 32.0) {
        float mossGlow = smoothstep(0.76, 0.96, vnoise(p.xz * 0.095 + vec2(clock * 0.06, -clock * 0.05)));
        emission += vec3(0.08, 0.85, 0.68) * mossGlow * (1.0 - smoothstep(12.0, 32.0, p.y)) * 0.42;
      }
    } else {
      // Frostline Reach: wet slate → dark granite → wind-swept snow with SSS translucency
      float snow = smoothstep(38.0, 132.0, p.y + (stone - 0.5) * 76.0) * (1.0 - smoothstep(0.15, 0.58, slope + grain * 0.22));
      vec3 granite = mix(vec3(0.036, 0.072, 0.115), vec3(0.095, 0.145, 0.21), stone);
      vec3 snowCol = vec3(0.88, 0.94, 1.0);
      albedo = mix(granite, snowCol, snow);
      roughness = mix(0.74, 0.52, snow);

      // Snow crest subsurface scattering
      float sss = pow(clamp(dot(V, -sunDir) * 0.5 + 0.5, 0.0, 1.0), 3.4) * snow * max(0.0, surfaceNormal.y);
      sssGlow = vec3(0.26, 0.54, 0.88) * sss * 0.28;
    }

    albedo = max(vec3(0.008), albedo * tileVar + (stone - 0.5) * 0.08 * detail + grain * grainContrast);

    // Verdant Vale asphalt road to Canopy Labs + projected H/REFUEL apron markings
    if (map == 2 && p.x >= 292.0 && p.x < 504.0 && p.z < -140.0 && p.z > -398.0) {
      vec2 delta = p.xz - vec2(292.0, -222.0);
      float offset = delta.y < 0.0 ? abs(length(delta) - 138.0) : abs(delta.x - 138.0);
      float stripe = (1.0 - smoothstep(0.35, 1.2, offset)) * 0.65 + (1.0 - smoothstep(0.25, 0.9, abs(offset - 11.5)));
      vec3 road = mix(vec3(0.068, 0.078, 0.092) + grain * 0.03, vec3(0.78, 0.66, 0.34), stripe);
      float rMask = 1.0 - smoothstep(14.0, 16.0, offset + grain);
      albedo = mix(albedo, road, rMask);
      roughness = mix(roughness, 0.66, rMask);
    }

    // Decal projection: blast scorch rings, ember craters, fractured dark ice
    if (scorch > 0.005) {
      float scorchBreakup = fbm2Fast(p.xz * 0.13) * 0.36 + fbm2Fast(p.xz * 0.37) * 0.18;
      float charMask = smoothstep(0.04, 0.56, scorch + (scorchBreakup - 0.22) * scorch);
      float coreMask = smoothstep(0.42, 0.94, scorch + (scorchBreakup - 0.24) * 0.45);
      if (map == 0) {
        vec3 soot = mix(vec3(0.015, 0.011, 0.01), vec3(0.04, 0.025, 0.02), scorchBreakup);
        albedo = mix(albedo, soot, charMask * 0.92);
        roughness = mix(roughness, 0.94, charMask);
        float hotCracks = pow(clamp(1.0 - abs(2.0 * fbm2Fast(p.xz * 0.26) - 1.0), 0.0, 1.0), 1.8);
        vec3 ember = mix(vec3(1.5, 0.24, 0.02), vec3(3.1, 1.15, 0.14), hotCracks);
        emission += ember * coreMask * (0.45 + hotCracks * 0.85) * (0.86 + 0.14 * sin(clock * 3.1 + p.x * 0.08));
      } else if (map == 2) {
        albedo = mix(albedo, vec3(0.022, 0.017, 0.012), charMask);
        roughness = mix(roughness, 0.95, charMask);
      } else {
        float fracture = pow(clamp(1.0 - abs(2.0 * fbm2Fast(p.xz * 0.24) - 1.0), 0.0, 1.0), 2.0);
        vec3 darkIce = mix(vec3(0.032, 0.072, 0.12), vec3(0.068, 0.14, 0.22), fracture);
        vec3 basalt = mix(vec3(0.018, 0.022, 0.032), vec3(0.04, 0.048, 0.065), scorchBreakup);
        albedo = mix(albedo, darkIce, charMask * 0.86);
        albedo = mix(albedo, basalt, coreMask * 0.88);
        roughness = mix(roughness, 0.34, charMask * (1.0 - coreMask));
      }
    }
  }

  // Lighting: PCSS directional shadow + terrain horizon shadow + drifting cloud gobo
  float visibility = 1.0;
  if (!isWater && landmark < 0.5 && dist < 2600.0) {
    for (int i = 0; i < 6; i++) {
      float d = 20.0 * exp2(float(i) * 0.92);
      float hill = textureLod(elevation, elevUv + d * sunDir.xz / elevationSpan, 0.0).r * ${TERRAIN_HEIGHT}.0;
      visibility = min(visibility, smoothstep(-0.14, 0.09, (p.y + sunDir.y * d + 4.0 - hill) / d));
    }
    visibility = mix(visibility, 1.0, smoothstep(1700.0, 2600.0, dist));
  }
  if (!isWater) {
    visibility *= pcssShadow(p, jitter);
    float cloudGobo = vnoise(p.xz * 0.0017 + vec2(clock * 0.005, clock * 0.001));
    visibility *= mix(0.72, 1.0, smoothstep(0.18, 0.68, cloudGobo));
  }

  vec3 sunRadiance = vec3(2.45, 2.15, 1.72);
  vec3 skyIbl = vec3(0.32, 0.48, 0.72);
  vec3 gndIbl = vec3(0.11, 0.10, 0.09);
  if (atmo == 1) {
    sunRadiance = vec3(2.85, 1.52, 0.78);
    skyIbl = vec3(0.42, 0.30, 0.38);
    gndIbl = vec3(0.18, 0.09, 0.06);
  } else if (atmo == 3) {
    sunRadiance = vec3(0.58, 0.68, 0.78);
    skyIbl = vec3(0.24, 0.30, 0.36);
    gndIbl = vec3(0.08, 0.09, 0.10);
  } else if (isNight > 0.5) {
    sunRadiance = vec3(0.36, 0.52, 0.82);
    skyIbl = vec3(0.055, 0.095, 0.165);
    gndIbl = vec3(0.018, 0.024, 0.036);
  }

  vec3 lit;
  if (isWater) {
    // Water already integrates reflection & body color with Fresnel
    lit = albedo * (skyIbl * 0.45 + sunRadiance * 0.28 + vec3(0.35)) + emission;
  } else {
    vec3 direct = evalPbrLight(surfaceNormal, V, sunDir, albedo, roughness, metallic, sunRadiance * visibility);
    vec3 ambient = evalHemiIbl(surfaceNormal, V, albedo, roughness, metallic, skyIbl, gndIbl);
    lit = direct + ambient + sssGlow * visibility + emission;
  }

  // Contact aircraft shadow on terrain below player jet
  vec2 jetSh = (p.xz - jet.xz + (jet.y - p.y) * vec2(0.18, -0.12)) / vec2(11.0, 15.0);
  float below = smoothstep(-1.0, 4.0, jet.y - p.y);
  lit *= 1.0 - (1.0 - smoothstep(0.5, 1.2, dot(jetSh, jetSh))) * 0.28 * below;

  // Aurora subtle sky tint bounce
  if (atmo == 4) {
    lit += albedo * vec3(0.06, 0.28, 0.24) * max(0.0, surfaceNormal.y);
  }

  // Height-stratified volumetric fog with Henyey-Greenstein sun forward-scattering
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

// Final ACES Filmic composite: AO * Scene + God Rays + Multi-level Bloom + Vignette -> sRGB
const compositeFragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D sceneColor, gtaoTex, bloomTight, bloomWide, godRayTex;
uniform float hdr, aoStrength, exposure, bloomStrength;
uniform vec3 godRayTint;
${SHADER_TONEMAP_GLSL}
void main() {
  vec3 scene = textureLod(sceneColor, uv, 0.0).rgb;
  float ao = textureLod(gtaoTex, uv, 0.0).r;
  vec3 b1 = textureLod(bloomTight, uv, 0.0).rgb;
  vec3 b2 = textureLod(bloomWide, uv, 0.0).rgb;
  float rays = textureLod(godRayTex, uv, 0.0).r;

  float lum = dot(scene, vec3(0.2126, 0.7152, 0.0722));
  // Protect bright emissives & sky from AO darkening
  float aoMask = aoStrength * (1.0 - smoothstep(0.75, 2.2, lum));
  scene *= mix(1.0, ao, aoMask);

  vec3 combined = scene + godRayTint * rays + (b1 * 0.56 + b2 * 0.44) * bloomStrength;
  vec3 outCol;
  if (hdr > 0.5) {
    outCol = linearToSrgb(acesFilm(combined * exposure));
  } else {
    outCol = clamp(combined, 0.0, 1.0);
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

function effectCategory(kind: string): { fxKind: number; additive: boolean } {
  if (kind === 'smoke') return { fxKind: 1, additive: false };
  if (kind === 'fire') return { fxKind: 2, additive: true };
  if (kind === 'tracer' || kind === 'enemyTracer' || kind === 'missile' || kind === 'enemyMissile' || kind === 'rocket' || kind === 'flare' || kind === 'spark') {
    return { fxKind: 3, additive: true };
  }
  if (kind === 'debris') return { fxKind: 4, additive: false };
  if (kind === 'beacon') return { fxKind: 5, additive: true };
  return { fxKind: 0, additive: false };
}

interface UniformMeta {
  loc: WebGLUniformLocation;
  type: number;
}

interface BufferHandle {
  vao: WebGLVertexArrayObject;
  count: number;
  plumeStart?: number;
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

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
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

    this.models = planes.map((_, index) => {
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

    this.reflRt = this.createTarget(hw, hh, this.isHdr, true);
    this.gtaoRt = this.createTarget(hw, hh, false, false);
    this.gtaoBlurRt = this.createTarget(hw, hh, false, false);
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
      this.uniform(pProg, 'reach', this.canvas.width <= 900 ? 1152 : 1728);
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
    const patches: Array<[number, number, number]> = [];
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

    // 1. GTAO half-res + separable depth-aware bilateral blur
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
      ? Math.min(devicePixelRatio, 2400 / viewW, 1800 / viewH)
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
    const transparentStructures: RenderObject[] = [];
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

      const model = this.models[spec.id];
      const plumeStart = model.plumeStart ?? model.count;
      const plumeCount = model.count - plumeStart;
      gl.bindVertexArray(model.vao);

      // Opaque airframe pass (airframe uses RH outward winding; clip space flips frontFace to CW)
      const opaqueBlend = Boolean(obj.cloaked) || (obj.opacity !== undefined && obj.opacity < 0.99);
      gl.enable(gl.CULL_FACE);
      gl.frontFace(gl.CW);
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
    const values: Record<string, number | Vec3> = {
      origin: object.pos,
      axisX: scale(rolledRight, modelScale),
      axisY: scale(rolledUp, modelScale),
      axisZ: scale(front, modelScale),
      size: pointSize,
      emissive: 1,
      softness: effect && (object.kind === 'smoke' || object.kind === 'debris') ? 1 : effect ? 2 : 0,
      fxKind: fxCat.fxKind,
      tintStrength: Number(Boolean(object.tint)),
      tint: object.tint ?? [0, 0, 0],
      gate: Number(triangles),
      opacity: object.opacity ?? (triangles && pointSize < 3 ? 0.87 : 1),
    };
    for (const [name, value] of Object.entries(values)) this.uniform(this.points, name, value);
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
