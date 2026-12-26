// Pure GLSL ES 3.00 Core modular shader library (zero extensions required).
// Shared across sky, terrain, landmarks, water, post-processing, and particles.

export const SHADER_NOISE_GLSL = `
float hash21(vec2 p) {
  vec3 q = fract(p.xyx * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

vec2 hash22(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy);
}

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

float vnoise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(cell), hash21(cell + vec2(1.0, 0.0)), f.x),
    mix(hash21(cell + vec2(0.0, 1.0)), hash21(cell + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float vnoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}

float fbm2(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    sum += amp * vnoise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    amp *= 0.5;
  }
  return sum;
}

float fbm2Fast(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 3; i++) {
    sum += amp * vnoise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    amp *= 0.5;
  }
  return sum;
}

float fbm3(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    sum += amp * vnoise3(p);
    p = p * 2.05 + vec3(11.3, 23.7, 7.1);
    amp *= 0.5;
  }
  return sum;
}

float ridgedFbm2(vec2 p) {
  float sum = 0.0;
  float amp = 0.55;
  float weight = 1.0;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 3; i++) {
    float n = 1.0 - abs(vnoise(p) * 2.0 - 1.0);
    n *= n * weight;
    weight = clamp(n * 1.6, 0.25, 1.0);
    sum += n * amp;
    p = rot * p * 2.09 + vec2(13.7, 29.1);
    amp *= 0.48;
  }
  return sum;
}

// Voronoi cellular noise returning (F1 distance, F2 - F1 edge distance).
vec2 worley2(vec2 p) {
  vec2 n = floor(p);
  vec2 f = fract(p);
  float f1 = 8.0;
  float f2 = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = hash22(n + g);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < f1) {
        f2 = f1;
        f1 = d;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  float d1 = sqrt(f1);
  return vec2(d1, sqrt(f2) - d1);
}
`;

export const SHADER_PBR_GLSL = `
const float PI = 3.14159265359;

float ggxDistribution(float NdotH, float roughness) {
  float a = roughness * roughness;
  float a2 = a * a;
  float d = NdotH * NdotH * (a2 - 1.0) + 1.0;
  return a2 / max(PI * d * d, 0.0001);
}

float smithGgx(float NdotV, float NdotL, float roughness) {
  float r = roughness + 1.0;
  float k = (r * r) / 8.0;
  float g1 = NdotV / (NdotV * (1.0 - k) + k);
  float g2 = NdotL / (NdotL * (1.0 - k) + k);
  return g1 * g2;
}

vec3 fresnelSchlick(float cosTheta, vec3 F0) {
  float x = clamp(1.0 - cosTheta, 0.0, 1.0);
  float x2 = x * x;
  return F0 + (1.0 - F0) * (x2 * x2 * x);
}

vec3 fresnelSchlickRoughness(float cosTheta, vec3 F0, float roughness) {
  float x = clamp(1.0 - cosTheta, 0.0, 1.0);
  float x2 = x * x;
  return F0 + (max(vec3(1.0 - roughness), F0) - F0) * (x2 * x2 * x);
}

vec3 evalPbrLight(vec3 N, vec3 V, vec3 L, vec3 albedo, float roughness, float metallic, vec3 radiance) {
  vec3 H = normalize(V + L);
  float NdotL = max(dot(N, L), 0.0);
  float NdotV = max(dot(N, V), 0.001);
  float NdotH = max(dot(N, H), 0.0);
  float HdotV = max(dot(H, V), 0.0);
  if (NdotL <= 0.0) return vec3(0.0);
  vec3 F0 = mix(vec3(0.04), albedo, metallic);
  float D = ggxDistribution(NdotH, roughness);
  float G = smithGgx(NdotV, NdotL, roughness);
  vec3 F = fresnelSchlick(HdotV, F0);
  vec3 spec = (D * G * F) / max(4.0 * NdotV * NdotL, 0.001);
  vec3 kD = (vec3(1.0) - F) * (1.0 - metallic);
  return (kD * albedo / PI + spec) * radiance * NdotL;
}

vec3 evalHemiIbl(vec3 N, vec3 V, vec3 albedo, float roughness, float metallic, vec3 skyCol, vec3 groundCol) {
  float up = N.y * 0.5 + 0.5;
  vec3 irrad = mix(groundCol, skyCol, smoothstep(0.0, 1.0, up));
  vec3 F0 = mix(vec3(0.04), albedo, metallic);
  float NdotV = max(dot(N, V), 0.001);
  vec3 F = fresnelSchlickRoughness(NdotV, F0, roughness);
  vec3 kD = (vec3(1.0) - F) * (1.0 - metallic);
  vec3 R = reflect(-V, N);
  vec3 envSpec = mix(groundCol * 0.55, skyCol * 1.15, smoothstep(-0.15, 0.72, R.y));
  return kD * albedo * irrad + F * envSpec * (1.0 - roughness * 0.72);
}
`;

export const SHADER_TONEMAP_GLSL = `
vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linearToSrgb(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

// ACES Filmic approximation (Narkowicz 2015)
vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
`;

export const SHADER_WATER_GLSL = `
// Soft, organic, domain-warped sunlight caustics for shallow waterbeds.
// Avoids harsh white Voronoi grid rings by blending lens-warped interference ripples.
float waterCaustics(vec2 p, float t) {
  vec2 q = p * 0.13;
  // Smooth organic refraction warp so light patterns undulate naturally
  vec2 warp = vec2(
    sin(q.y * 0.72 + t * 0.85) + 0.55 * sin(q.x * 0.43 - t * 0.62),
    cos(q.x * 0.68 - t * 0.78) + 0.55 * cos(q.y * 0.47 + t * 0.58)
  ) * 0.62;
  vec2 uv1 = q + warp * 0.45 + vec2(t * 0.24, -t * 0.18);
  vec2 uv2 = mat2(0.766, 0.643, -0.643, 0.766) * q * 1.37 - warp * 0.35 + vec2(-t * 0.19, t * 0.22);

  // Softly focused wave-crest interference bands
  float a1 = abs(sin(uv1.x * 1.65 + sin(uv1.y * 1.42) * 0.85));
  float a2 = abs(sin(uv2.x * 1.72 + cos(uv2.y * 1.35) * 0.85));
  float band1 = pow(clamp(1.0 - a1, 0.0, 1.0), 4.0);
  float band2 = pow(clamp(1.0 - a2, 0.0, 1.0), 4.0);

  // Subtle dappled Voronoi breakup to keep patterns non-periodic
  vec2 w = worley2(p * 0.075 + warp * 0.35 + vec2(t * 0.12, -t * 0.10));
  float web = pow(clamp(1.0 - w.y * 1.65, 0.0, 1.0), 2.8) * 0.45;
  float lens = smoothstep(0.08, 0.95, band1 * band2 * 3.1 + web * 0.62 + (band1 + band2) * 0.16);
  // Modulate with macro cloud/wave dapple so caustics breathe organically
  float dapple = 0.55 + 0.45 * vnoise(p * 0.042 + vec2(t * 0.11, t * 0.07));
  return clamp(lens * dapple, 0.0, 1.15);
}

// Crystalline Voronoi glacial refraction caustics inside Glacier Vault.
float iceCaustics(vec2 p, float t) {
  vec2 w1 = worley2(p * 0.065 + vec2(t * 0.03, -t * 0.02));
  vec2 w2 = worley2(p * 0.115 - vec2(t * 0.025, t * 0.035));
  float cell = pow(clamp(1.0 - w1.y * 2.5, 0.0, 1.0), 2.4);
  float prism = pow(clamp(w2.x * 1.15, 0.0, 1.0), 2.2);
  return clamp(cell * 0.85 + prism * 0.35, 0.0, 1.5);
}

// Magma convection cell caustics for Ashmouth Caldera.
float magmaCaustics(vec2 p, float t) {
  vec2 w = worley2(p * 0.045 + vec2(t * 0.06, -t * 0.045));
  return pow(clamp(1.0 - w.y * 2.1, 0.0, 1.0), 2.1);
}

// Dual-phase flow-map advection avoiding periodic stretching seams.
vec2 sampleFlowDual(vec2 uv, vec2 flow, float t, float speed, out float phaseBlend) {
  float p0 = fract(t * speed);
  float p1 = fract(t * speed + 0.5);
  phaseBlend = abs(p0 * 2.0 - 1.0);
  vec2 uv0 = uv - flow * (p0 - 0.5);
  vec2 uv1 = uv - flow * (p1 - 0.5);
  return mix(
    vec2(fbm2Fast(uv0), fbm2Fast(uv0 + vec2(11.3, 7.1))),
    vec2(fbm2Fast(uv1), fbm2Fast(uv1 + vec2(11.3, 7.1))),
    phaseBlend
  );
}

// Single trochoidal-sharpened directional wave slope contribution.
vec2 waveOctaveSlope(vec2 p, vec2 dir, float freq, float speed, float amp, float t) {
  float ph = dot(p, dir) * freq - t * speed;
  float s = sin(ph);
  float c = cos(ph);
  // Slight crest sharpening reminiscent of capillary/gravity Gerstner ripples
  float slope = (c + 0.32 * cos(2.0 * ph - 0.35)) * amp * freq;
  return dir * slope + vec2(-dir.y, dir.x) * (s * amp * freq * 0.14);
}

// 5-octave rotated directional wave & micro-ripple normal perturbation with flow-map advection.
vec3 evalWaterNormal(vec2 p, vec2 flow, float t, float detail, float choppiness) {
  float p0 = fract(t * 0.14);
  float p1 = fract(t * 0.14 + 0.5);
  float blend = abs(p0 * 2.0 - 1.0);
  vec2 uv0 = p - flow * (p0 - 0.5) * 44.0;
  vec2 uv1 = p - flow * (p1 - 0.5) * 44.0;

  vec2 slope0 = vec2(0.0);
  slope0 += waveOctaveSlope(uv0, normalize(vec2( 0.86,  0.51)), 0.092, 1.35, 0.48, t);
  slope0 += waveOctaveSlope(uv0, normalize(vec2(-0.42,  0.91)), 0.165, 1.82, 0.30, t);
  slope0 += waveOctaveSlope(uv0, normalize(vec2( 0.24, -0.97)), 0.295, 2.38, 0.16, t);
  slope0 += waveOctaveSlope(uv0, normalize(vec2(-0.92, -0.39)), 0.540, 3.05, 0.085, t) * (0.25 + 0.75 * detail);
  slope0 += waveOctaveSlope(uv0, normalize(vec2( 0.61, -0.79)), 0.960, 3.85, 0.042, t) * detail;

  vec2 slope1 = vec2(0.0);
  slope1 += waveOctaveSlope(uv1, normalize(vec2( 0.86,  0.51)), 0.092, 1.35, 0.48, t);
  slope1 += waveOctaveSlope(uv1, normalize(vec2(-0.42,  0.91)), 0.165, 1.82, 0.30, t);
  slope1 += waveOctaveSlope(uv1, normalize(vec2( 0.24, -0.97)), 0.295, 2.38, 0.16, t);
  slope1 += waveOctaveSlope(uv1, normalize(vec2(-0.92, -0.39)), 0.540, 3.05, 0.085, t) * (0.25 + 0.75 * detail);
  slope1 += waveOctaveSlope(uv1, normalize(vec2( 0.61, -0.79)), 0.960, 3.85, 0.042, t) * detail;

  vec2 slope = mix(slope0, slope1, blend);

  // Subtle organic noise micro-ripples to prevent visible parallel wave combs
  float microPhase = 0.0;
  vec2 nFlow = sampleFlowDual(p * 0.082, flow * 1.65, t, 0.20, microPhase);
  vec2 nFine = sampleFlowDual(p * 0.21 + vec2(5.3, -8.1), flow * 2.1, t, 0.28, microPhase);
  slope += ((nFlow - 0.5) * 0.58 + (nFine - 0.5) * 0.34 * detail);

  float atten = choppiness * (0.28 + 0.72 * detail);
  return normalize(vec3(-slope.x * atten, 1.0, -slope.y * atten));
}
`;

// True PCSS soft directional shadow using raw DEPTH_COMPONENT sampler2D.
// Matches the orthographic shadow atlas projection in scenery-shaders.ts.
export const SHADER_PCSS_GLSL = `
uniform vec2 shadowOrigin;
uniform highp sampler2D shadeMapRaw;
uniform float shadowTexel;

vec2 shadeUV(vec3 p) {
  vec2 slope = atmo == 1 ? vec2(-0.75, 0.63) / 0.32 : vec2(-0.59, 0.38) / 0.71;
  return 0.5 + (p.xz - p.y * slope - shadowOrigin) / 3584.0;
}

const vec2 POISSON_12[12] = vec2[12](
  vec2(-0.326, -0.406), vec2(-0.840, -0.074), vec2(-0.696,  0.457),
  vec2(-0.203,  0.621), vec2( 0.962, -0.195), vec2( 0.473, -0.480),
  vec2( 0.519,  0.767), vec2( 0.185, -0.893), vec2( 0.507,  0.064),
  vec2( 0.896,  0.412), vec2(-0.322, -0.933), vec2(-0.792, -0.598)
);

float pcssShadow(vec3 worldPos, float screenJitter) {
  vec2 uv = shadeUV(worldPos);
  float edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5));
  if (edge >= 0.495) return 1.0;

  float receiver = clamp(1.0 - (worldPos.y + 3.0) / 640.0, 0.0, 1.0);
  float angle = screenJitter * 6.2831853;
  float ca = cos(angle);
  float sa = sin(angle);
  mat2 rot = mat2(ca, -sa, sa, ca);

  // Step 1: Blocker search (6 taps)
  float searchRadius = shadowTexel * 10.0;
  float blockerSum = 0.0;
  float blockerCount = 0.0;
  for (int i = 0; i < 6; i++) {
    vec2 suv = uv + rot * POISSON_12[i * 2] * searchRadius;
    float d = textureLod(shadeMapRaw, suv, 0.0).r;
    if (d < receiver - 0.0025) {
      blockerSum += d;
      blockerCount += 1.0;
    }
  }
  if (blockerCount < 0.5) return 1.0;

  // Step 2: Penumbra estimation proportional to blocker-receiver height delta
  float avgBlocker = blockerSum / blockerCount;
  float penumbra = clamp((receiver - avgBlocker) * 48.0, 0.9, 6.5) * shadowTexel;

  // Step 3: Rotated 12-tap Poisson PCF
  float lit = 0.0;
  for (int i = 0; i < 12; i++) {
    vec2 suv = uv + rot * POISSON_12[i] * penumbra;
    float d = textureLod(shadeMapRaw, suv, 0.0).r;
    lit += smoothstep(-0.003, 0.001, d - receiver);
  }
  float result = lit / 12.0;
  return mix(result, 1.0, smoothstep(0.43, 0.495, edge));
}
`;

export const SHADER_ATMOSPHERE_GLSL = `
uniform vec3 eye;
uniform float clock, night;
uniform int atmo;

vec3 computeSunDir() {
  if (atmo == 1) return normalize(vec3(-0.75, 0.21, 0.63));
  if (atmo == 2 || atmo == 4 || night > 0.5) return normalize(vec3(-0.48, 0.34, 0.81));
  return normalize(vec3(-0.59, 0.66, 0.47));
}

// Sky-dome visual sun/moon direction matching horizon alignment.
vec3 computeSkySunDir() {
  if (atmo == 1) return normalize(vec3(-0.37, 0.135, 0.92));
  return normalize(vec3(-0.48, 0.325, 0.82));
}

float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(1.0 + g2 - 2.0 * g * cosTheta, 0.001), 1.5));
}

// Physical Rayleigh + Mie atmospheric scattering with terminator warmth,
// night starfield, animated multi-ribbon aurora borealis, and crisp sun/moon disc.
vec3 computeSkyRadiance(vec3 ray, bool includeDisc) {
  vec3 sunDir = computeSkySunDir();
  float mu = max(dot(ray, sunDir), 0.0);
  float elev = clamp(ray.y, -0.08, 1.0);
  float opticalDepth = exp(-max(elev, 0.0) * 3.1);
  float rayleighPhase = 0.75 * (1.0 + mu * mu);

  vec3 col;
  if (atmo == 1) {
    // Golden hour: rich amber-rose horizon fading into deep cobalt zenith
    vec3 zenith = vec3(0.055, 0.145, 0.38);
    vec3 mid = vec3(0.38, 0.26, 0.44);
    vec3 horizon = vec3(1.28, 0.54, 0.21);
    float t1 = pow(clamp(elev * 1.15, 0.0, 1.0), 0.52);
    float t2 = smoothstep(0.02, 0.34, elev);
    col = mix(horizon, mid, t2 * 0.65);
    col = mix(col, zenith, t1);
    col *= 0.88 + 0.14 * rayleighPhase;
    // Mie golden aureole
    float mie = hgPhase(dot(ray, sunDir), 0.76);
    col += vec3(1.35, 0.68, 0.26) * (mie * 0.38 + pow(mu, 18.0) * 0.45 * (0.4 + 0.6 * opticalDepth));
    if (includeDisc) {
      float disc = smoothstep(0.99935, 0.99978, mu);
      col += vec3(6.5, 4.2, 2.0) * disc;
    }
  } else if (atmo == 3) {
    // Storm / overcast: bruised slate zenith with cool pale breaks near horizon
    vec3 zenith = vec3(0.055, 0.085, 0.125);
    vec3 horizon = vec3(0.24, 0.31, 0.37);
    col = mix(horizon, zenith, pow(clamp(elev * 1.35, 0.0, 1.0), 0.75));
    col += vec3(0.06, 0.08, 0.11) * pow(mu, 6.0);
  } else if (atmo == 2 || atmo == 4 || night > 0.5) {
    // Clear night / Aurora
    vec3 zenith = vec3(0.008, 0.022, 0.068);
    vec3 horizon = vec3(0.068, 0.135, 0.245);
    col = mix(horizon, zenith, pow(clamp(elev * 1.45, 0.0, 1.0), 0.65));
    // Moon aureole
    float mie = hgPhase(dot(ray, sunDir), 0.82);
    col += vec3(0.28, 0.40, 0.62) * (mie * 0.08 + pow(mu, 48.0) * 0.24);
    if (includeDisc) {
      float moon = smoothstep(0.9995, 0.99982, mu);
      col += vec3(1.85, 2.15, 2.65) * moon;
    }
    if (ray.y > 0.03) {
      // Crisp multi-tier starfield with subtle color temperature variation
      vec2 sp = ray.xz / max(ray.y, 0.08) * 260.0;
      vec2 sid = floor(sp);
      vec2 sf = fract(sp) - 0.5;
      float sr = hash21(sid);
      float mask = step(0.9945, sr) * (1.0 - smoothstep(0.06, 0.36, length(sf)));
      float twinkle = 0.78 + 0.22 * sin(clock * (1.8 + sr * 4.5) + sr * 90.0);
      vec3 starCol = mix(vec3(0.76, 0.86, 1.0), vec3(1.0, 0.89, 0.74), fract(sr * 37.3));
      col += starCol * mask * twinkle * smoothstep(0.03, 0.22, ray.y) * 1.15;
    }
    if (atmo == 4 && ray.y > 0.04) {
      // Multi-ribbon animated aurora borealis curtains
      vec2 ap = ray.xz / max(ray.y, 0.14) * 1.9;
      float curtainFade = smoothstep(0.04, 0.24, ray.y) * (1.0 - smoothstep(0.46, 0.92, ray.y));
      for (int i = 0; i < 2; i++) {
        float fi = float(i);
        float flow = sin(ap.x * (2.1 + fi * 0.9) + clock * (0.24 - fi * 0.08) + sin(ap.y * 1.5 - clock * 0.16 + fi * 2.1) * 1.35);
        float band = pow(clamp(flow * 0.5 + 0.5, 0.0, 1.0), 3.6);
        float rays = 0.45 + 0.55 * vnoise(vec2(ap.x * 9.5 + fi * 7.0, clock * 0.22 + ap.y * 2.4));
        float vertical = smoothstep(0.08 + fi * 0.06, 0.36 + fi * 0.08, ray.y) * (1.0 - smoothstep(0.32 + fi * 0.12, 0.72 + fi * 0.1, ray.y));
        vec3 aurCol = mix(
          vec3(0.08, 1.35, 0.72),
          mix(vec3(0.18, 0.82, 1.45), vec3(0.75, 0.28, 1.35), smoothstep(0.34, 0.68, ray.y)),
          smoothstep(0.20, 0.52, ray.y)
        );
        col += aurCol * band * rays * (curtainFade * 0.55 + vertical * 0.45) * (0.72 - fi * 0.22);
      }
    }
  } else {
    // Crisp clear daylight Rayleigh + Mie
    vec3 zenith = vec3(0.042, 0.205, 0.58);
    vec3 mid = vec3(0.16, 0.44, 0.82);
    vec3 horizon = vec3(0.66, 0.82, 0.98);
    float t1 = pow(clamp(elev * 1.2, 0.0, 1.0), 0.62);
    col = mix(horizon, mid, smoothstep(0.0, 0.28, elev));
    col = mix(col, zenith, t1);
    col *= 0.86 + 0.18 * rayleighPhase;
    // Warm horizon scatter toward sun
    float mie = hgPhase(dot(ray, sunDir), 0.72);
    col += vec3(1.18, 0.88, 0.56) * (mie * 0.22 + pow(mu, 10.0) * 0.22 * (0.35 + 0.65 * opticalDepth));
    if (includeDisc) {
      float disc = smoothstep(0.99945, 0.99982, mu);
      col += vec3(5.8, 4.7, 3.1) * disc;
    }
  }
  return max(col, vec3(0.0));
}

// Layered procedural FBM drifting clouds with backlit silver-lining subsurface scattering.
vec3 computeClouds(vec3 sky, vec3 ray) {
  if (ray.y < 0.002) return sky;
  vec3 lightDir = computeSkySunDir();
  float sun = max(dot(ray, lightDir), 0.0);
  float h = max(0.065, ray.y + 0.055);
  vec2 p = (ray.xz / h * (1850.0 - eye.y * 0.62) + eye.xz) * 0.00135 + vec2(clock * 0.011, clock * 0.002);
  float wide = fbm2Fast(p * 0.58);
  vec2 q = p * 2.45 + wide * 2.2;
  float fluff = fbm2Fast(q) + 0.14 * fbm2Fast(q * 4.8);
  float density = wide * 0.76 + fluff * 0.48;
  float mask = smoothstep(atmo == 3 ? 0.30 : 0.52, atmo == 3 ? 0.54 : 0.68, density);
  float rim = smoothstep(-0.08, 0.22, fluff - fbm2Fast(q + lightDir.xz * 0.42));
  float fade = smoothstep(0.002, 0.125, ray.y);

  // Subsurface silver-lining forward scattering through thin cloud edges
  float sss = pow(sun, 6.0) * (1.0 - mask * 0.62) * (0.4 + 0.6 * rim);
  vec3 darkBase = vec3(0.28, 0.40, 0.56);
  vec3 litTop = vec3(1.06, 1.03, 0.98);
  vec3 sssTint = vec3(1.25, 0.96, 0.72);
  if (atmo == 1) {
    darkBase = vec3(0.24, 0.19, 0.36);
    litTop = vec3(1.38, 0.72, 0.36);
    sssTint = vec3(1.85, 0.88, 0.32);
  } else if (atmo == 3) {
    darkBase = vec3(0.09, 0.12, 0.16);
    litTop = vec3(0.28, 0.34, 0.41);
    sssTint = vec3(0.35, 0.42, 0.50);
  } else if (atmo == 2 || atmo == 4 || night > 0.5) {
    darkBase = vec3(0.025, 0.042, 0.08);
    litTop = vec3(0.11, 0.17, 0.27);
    sssTint = vec3(0.22, 0.34, 0.52);
  }
  vec3 cloudCol = mix(darkBase, litTop, clamp(rim * 0.65 + (1.0 - density) * 0.88, 0.0, 1.0));
  cloudCol += sssTint * sss * (atmo == 3 ? 0.25 : 0.78);
  return mix(sky, cloudCol, mask * fade * (atmo == 2 || atmo == 4 || night > 0.5 ? 0.48 : 0.88));
}

// Height-stratified volumetric canyon/valley/riverbed exponential fog with
// drifting FBM density bands and Henyey-Greenstein sun forward-scattering.
// Keeps foreground/midground ridges crisp while tucking soft mist into deep valleys.
vec3 computeVolumetricFog(vec3 surfaceCol, vec3 worldPos, vec3 ray, float dist, vec3 skyCol) {
  float fogRate = atmo == 3 ? 0.00034 : 0.000082;
  float distFog = (1.0 - exp(-dist * fogRate)) * smoothstep(260.0, 1250.0, dist);
  float farFade = smoothstep(atmo == 3 ? 1900.0 : 2900.0, 4150.0, dist);

  // Height-stratified valley mist tucked below y = ~68m (leaves peaks crystal clear!)
  float hSample = min(worldPos.y, 0.35 * eye.y + 0.65 * worldPos.y);
  float heightWeight = exp(-max(0.0, hSample - 10.0) * 0.028);
  float mistDrift = 0.58 + 0.42 * vnoise(worldPos.xz * 0.0019 + vec2(clock * 0.032, -clock * 0.021));
  float valleyFog = (1.0 - exp(-max(0.0, dist - 180.0) * 0.00024 * heightWeight * mistDrift)) * 0.36;

  float totalFog = clamp(max(max(distFog, farFade), valleyFog * (atmo == 3 ? 1.15 : 0.78)), 0.0, 1.0);
  vec3 sunDir = computeSkySunDir();
  float scatter = hgPhase(dot(ray, sunDir), 0.68);

  vec3 fogTint = mix(vec3(0.32, 0.50, 0.74), skyCol, 0.42);
  vec3 sunGlow = vec3(0.95, 0.72, 0.44) * min(scatter * 0.38, 0.48);
  if (atmo == 1) {
    fogTint = mix(vec3(0.68, 0.32, 0.24), skyCol, 0.38);
    sunGlow = vec3(1.22, 0.58, 0.22) * min(scatter * 0.58, 0.75);
  } else if (atmo == 3) {
    fogTint = mix(vec3(0.14, 0.19, 0.24), skyCol, 0.48);
    sunGlow = vec3(0.07, 0.10, 0.13);
  } else if (atmo == 2 || atmo == 4 || night > 0.5) {
    fogTint = mix(vec3(0.024, 0.056, 0.115), skyCol, 0.58);
    sunGlow = vec3(0.06, 0.12, 0.24) * min(scatter * 0.30, 0.22);
  }
  vec3 finalFog = mix(fogTint + sunGlow * (1.0 - farFade * 0.65), skyCol, smoothstep(1850.0, 3850.0, dist));
  return mix(surfaceCol, finalFog, totalFog);
}
`;
