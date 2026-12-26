// Shared shadow atlas projection and PBR / procedural shading for architecture and fractal pine forests.
// GLSL ES 3.00 core only (no extensions).

export const shadowGLSL = `
uniform vec2 shadowOrigin;
uniform float shadowTexel;
vec2 shadeUV(vec3 p) {
  vec2 slope = atmo==1 ? vec2(-.75,.63)/.32 : vec2(-.59,.38)/.71;
  return .5+(p.xz-p.y*slope-shadowOrigin)/3584.;
}
`;

// PCSS-inspired depth-aware penumbra estimation + golden-angle rotated 12-tap Poisson PCF
// compatible with WebGL2 sampler2DShadow (COMPARE_REF_TO_TEXTURE).
export const shadeGLSL =
  shadowGLSL +
  `
uniform highp sampler2DShadow shadeMap;
float shadowHash(vec2 p) {
  vec3 q = fract(p.xyx * vec3(.1031, .1030, .0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float siteLight(vec3 p) {
  vec2 uv = shadeUV(p);
  float edge = max(abs(uv.x - .5), abs(uv.y - .5));
  if (edge >= .5) return 1.;
  float texel = shadowTexel > 0. ? shadowTexel : (1. / 1024.);
  float refBase = 1. - (p.y + 3.) / 640.;
  float angle = shadowHash(floor(p.xz * 2.)) * 6.2831853;
  float cs = cos(angle), sn = sin(angle);
  mat2 rot = mat2(cs, -sn, sn, cs);

  // Coarse blocker-height estimate using dual receiver elevation probes.
  // Distinguishes sharp nearby casters from softer high/tall casters.
  float occNear = 0., occTall = 0.;
  const vec2 search[6] = vec2[6](
    vec2(.92, .18), vec2(-.54, .81), vec2(-.78, -.55),
    vec2(.32, -.94), vec2(.05, .48), vec2(-.41, -.12)
  );
  float searchR = texel * 5.2;
  for (int i = 0; i < 6; i++) {
    vec2 suv = uv + (rot * search[i]) * searchR;
    occNear += 1. - texture(shadeMap, vec3(suv, refBase));
    occTall += 1. - texture(shadeMap, vec3(suv, clamp(refBase - 28. / 640., 0., 1.)));
  }
  occNear /= 6.;
  occTall /= 6.;
  // Early out in wide open sun or deep continuous shadow center.
  if (occNear < .01) return 1.;
  float penumbra = mix(1.05, 4.6, clamp(occTall * 1.15 + occNear * .35, 0., 1.));
  float filterR = texel * penumbra;

  // 12-tap Vogel / Poisson-disc PCF rotated per world cell to eliminate banding.
  const vec2 disk[12] = vec2[12](
    vec2(-.326, -.406), vec2(-.840, -.074), vec2(-.696, .457),
    vec2(-.203, .621),  vec2(.962, -.195),  vec2(.473, -.480),
    vec2(.519, .767),   vec2(.185, -.893),  vec2(.507, .064),
    vec2(.896, .412),   vec2(-.322, -.933), vec2(-.792, -.598)
  );
  float sum = 0.;
  for (int i = 0; i < 12; i++) {
    sum += texture(shadeMap, vec3(uv + (rot * disk[i]) * filterR, refBase));
  }
  float shadow = sum / 12.;
  return mix(shadow, 1., smoothstep(.44, .5, edge));
}`;

const commonGLSL = `
const float PI = 3.14159265;
float hash21(vec2 p) {
  vec3 q = fract(p.xyx * vec3(.1031, .1030, .0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float hash31(vec3 p) {
  p = fract(p * vec3(.1031, .1030, .0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1., 0.)), f.x),
    mix(hash21(i + vec2(0., 1.)), hash21(i + vec2(1., 1.)), f.x),
    f.y
  );
}
float fbm2(vec2 p) {
  float s = 0., a = .5;
  mat2 r = mat2(.8, .6, -.6, .8);
  for (int i = 0; i < 3; i++) {
    s += a * vnoise(p);
    p = r * p * 2.07 + vec2(11.3, 27.1);
    a *= .5;
  }
  return s;
}
vec3 safeNorm(vec3 v, vec3 fallback) {
  float l2 = dot(v, v);
  return l2 > 1e-8 ? v * inversesqrt(l2) : fallback;
}
vec3 srgbToLin(vec3 c) { return pow(max(c, vec3(0.)), vec3(2.2)); }
vec3 linToSrgb(vec3 c) { return pow(max(c, vec3(0.)), vec3(1. / 2.2)); }
// Narkowicz ACES filmic approximation.
vec3 acesFilm(vec3 x) {
  return clamp((x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14), 0., 1.);
}
vec3 resolveSunDir(vec3 ld, int a) {
  if (dot(ld, ld) > .01) return normalize(ld);
  return a == 1 ? normalize(vec3(-.75, .32, .63)) : normalize(vec3(-.59, .71, .38));
}
// Matches renderer.ts atmosphereGLSL sky & fog parity across all presets including aurora (atmo==4).
vec3 evalSky(vec3 ray, float clockVal, float nightVal, int a) {
  float h = clamp(ray.y * 1.55, 0., 1.);
  if (a == 1) {
    vec3 s = mix(vec3(1., .722, .484), vec3(.106, .24, .435), pow(h, .58));
    float sun = pow(max(0., dot(ray, normalize(vec3(-.37, .135, .93)))), 180.);
    return s + sun * vec3(1.1, .78, .42);
  }
  if (a == 3) {
    return mix(vec3(.24, .30, .35), vec3(.10, .14, .19), h);
  }
  if (a == 2 || a == 4 || nightVal > .5) {
    vec3 s = mix(vec3(.13, .21, .34), vec3(.02, .05, .12), h);
    float moon = pow(max(0., dot(ray, normalize(vec3(-.48, .325, .86)))), 360.);
    s += moon * vec3(.52, .64, .75);
    if (a == 4 && ray.y > .05) {
      vec2 ap = ray.xz / max(ray.y, .16) * 2.2;
      float wave = sin(ap.x * 2.3 + clockVal * .28 + sin(ap.y * 1.7 - clockVal * .18) * 1.4);
      float band = smoothstep(.18, .92, wave * .5 + .5)
                 * smoothstep(.05, .28, ray.y)
                 * (1. - smoothstep(.42, .88, ray.y));
      float shimmer = vnoise(ap * 3.5 + vec2(clockVal * .15, -clockVal * .1));
      vec3 aurCol = mix(vec3(.12, .92, .62), vec3(.38, .45, .98), smoothstep(.2, .65, ray.y));
      s += aurCol * band * (.35 + shimmer * .55) * .68;
    }
    return s;
  }
  vec3 s = mix(vec3(.84, .92, .982), vec3(.066, .318, .604), pow(h, .65));
  float sun = pow(max(0., dot(ray, normalize(vec3(-.48, .325, .86)))), 390.);
  return s + sun * vec3(.89, .62, .32);
}
void evalFog(vec3 ray, float dist, float clockVal, float nightVal, int a, out vec3 skyOut, out float fogOut) {
  vec3 sky = evalSky(ray, clockVal, nightVal, a);
  float fogRate = a == 3 ? .00034 : .000082;
  vec3 haze = mix(vec3(.32, .50, .74), sky, .42);
  if (a == 1) haze = mix(vec3(.68, .32, .24), sky, .38);
  if (a == 3) haze = mix(vec3(.14, .19, .24), sky, .48);
  if (a == 2 || a == 4 || nightVal > .5) haze = mix(vec3(.024, .056, .115), sky, .58);
  skyOut = mix(haze, sky, smoothstep(1850., 3850., dist));
  float distFog = (1. - exp(-dist * fogRate)) * smoothstep(260., 1250., dist);
  float farFade = smoothstep(a == 3 ? 1900. : 2900., 4150., dist);
  fogOut = clamp(max(distFog, farFade), 0., 1.);
}
// Cook-Torrance GGX PBR direct BRDF + hemisphere sky/ground IBL.
float D_GGX(float ndh, float r) {
  float a = r * r;
  float a2 = a * a;
  float d = ndh * ndh * (a2 - 1.) + 1.;
  return a2 / max(PI * d * d, 1e-5);
}
float G_Smith(float ndv, float ndl, float r) {
  float k = (r + 1.);
  k = (k * k) * .125;
  return (ndv / (ndv * (1. - k) + k)) * (ndl / (ndl * (1. - k) + k));
}
vec3 F_Schlick(float cosT, vec3 f0) {
  return f0 + (1. - f0) * pow(clamp(1. - cosT, 0., 1.), 5.);
}
vec3 pbrLighting(
  vec3 albedoLin, float metallic, float roughness,
  vec3 N, vec3 V, vec3 L, float shadow, int a, float nightVal, float clockVal
) {
  roughness = clamp(roughness, .045, .98);
  vec3 H = safeNorm(V + L, N);
  float ndl = max(dot(N, L), 0.);
  float ndv = max(dot(N, V), .001);
  float ndh = max(dot(N, H), 0.);
  float vdh = max(dot(V, H), 0.);

  vec3 f0 = mix(vec3(.04), albedoLin, metallic);
  vec3 F = F_Schlick(vdh, f0);
  float D = D_GGX(ndh, roughness);
  float G = G_Smith(ndv, ndl, roughness);
  vec3 spec = (D * G * F) / max(4. * ndv * ndl, .001);
  vec3 kD = (1. - F) * (1. - metallic);

  vec3 sunCol = vec3(1.55, 1.38, 1.18);
  if (a == 1) sunCol = vec3(1.92, 1.24, .82);
  else if (a == 3) sunCol = vec3(.72, .80, .92);
  float isNight = float(a == 2 || a == 4 || nightVal > .5);
  sunCol = mix(sunCol, vec3(.30, .40, .62), isNight);

  vec3 direct = (kD * albedoLin / PI + spec) * sunCol * ndl * shadow;

  // Hemisphere IBL (sky dome + warm terrain bounce)
  vec3 skyAmb = mix(vec3(.24, .34, .48), vec3(.035, .062, .12), isNight);
  vec3 groundAmb = mix(vec3(.13, .12, .10), vec3(.02, .028, .042), isNight);
  if (a == 1) { skyAmb = vec3(.30, .24, .26); groundAmb = vec3(.18, .12, .09); }
  else if (a == 3) { skyAmb = vec3(.18, .22, .27); groundAmb = vec3(.09, .10, .12); }
  float hemi = N.y * .5 + .5;
  vec3 irr = mix(groundAmb, skyAmb, hemi);
  vec3 envRefl = evalSky(reflect(-V, N), clockVal, nightVal, a);
  envRefl = srgbToLin(envRefl);
  vec3 fAmb = F_Schlick(ndv, f0) * (1. - roughness * .68);
  vec3 ambient = kD * albedoLin * irr * 1.18 + envRefl * fAmb * mix(.45, 1., hemi);

  vec3 lit = ambient + direct;
  if (a == 4) lit += vec3(.008, .048, .042) * max(0., N.y);
  return lit;
}
vec3 finishOutput(vec3 litLin, vec3 skySrgb, float fog, float hdrFlag) {
  if (hdrFlag > .5) {
    return mix(litLin, srgbToLin(skySrgb), fog);
  }
  vec3 mapped = linToSrgb(acesFilm(litLin));
  return mix(mapped, skySrgb, fog);
}
`;

// Dedicated vertex shader for procedural fractal pine trees.
// Vertex layout: loc 0 vec3 pos, loc 1 vec2 uv, loc 2 float kind, loc 3 vec4 inst (wx, wy, wz, scale).
export const pineVertex = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec3 position;
layout(location=1) in vec2 uv;
layout(location=2) in float kind;
layout(location=3) in vec4 tree;
uniform vec3 eye, right, up, front;
uniform float aspect, fov, reach, clock;
uniform int atmo;
uniform bool shadowPass;
out vec3 world, local;
out vec2 vUv;
out vec4 vTree;
flat out float vKind;
${shadowGLSL}
void main() {
  local = position;
  vUv = uv;
  vKind = kind;
  vTree = tree;

  float dist = length(tree.xz - eye.xz);
  float maxReach = reach > 10. ? reach : 1728.;
  float size = tree.w * (1. - smoothstep(maxReach - 340., maxReach - 185., dist));
  vec3 offset = tree.xyz - eye;
  float depth = dot(offset, front);
  if (!shadowPass && (size <= .01 || depth < -44. || abs(dot(offset, right)) > depth * fov * aspect + 70. ||
                      abs(dot(offset, up)) > depth * fov + 70.)) {
    gl_Position = vec4(2., 2., 2., 1.);
    world = tree.xyz;
    return;
  }

  // World-locked random azimuth rotation & gentle lean per tree instance.
  float hRot = fract(sin(dot(tree.xz, vec2(.0317, .0493))) * 43758.5453);
  float rotA = hRot * 6.2831853;
  float cs = cos(rotA), sn = sin(rotA);
  vec3 p = vec3(position.x * cs - position.z * sn, position.y, position.x * sn + position.z * cs);

  // Subtle procedural wind sway weighted by height^2 and foliage kind (zero at trunk base).
  float swayAmt = atmo == 3 ? 2.15 : 1.0;
  float swayWeight = clamp(position.y, 0., 1.);
  swayWeight = swayWeight * swayWeight * (kind > .5 ? 1.0 : .32);
  float phase = clock * (atmo == 3 ? 2.8 : 1.45) + dot(tree.xz, vec2(.021, .017)) + position.y * 2.1;
  float flutter = kind > .5 ? sin(clock * 4.7 + tree.x * .3 + uv.x * 5.2 + uv.y * 3.1) * .009 : 0.;
  p.x += (sin(phase) * .032 + sin(phase * 1.9 + 1.1) * .011 + flutter) * swayWeight * swayAmt;
  p.z += (cos(phase * .83 + .7) * .024 + flutter * .7) * swayWeight * swayAmt;

  world = tree.xyz + p * size;
  if (shadowPass) {
    gl_Position = vec4(2. * shadeUV(world) - 1., 1. - 2. * world.y / 640., 1.);
  } else {
    vec3 dir = world - eye;
    float z = dot(dir, front);
    gl_Position = vec4(dot(dir, right) / (aspect * fov), dot(dir, up) / fov, (z - 1.) * .999, z);
  }
}`;

export const pineFragment = `#version 300 es
precision highp float;
precision highp int;
in vec3 world, local;
in vec2 vUv;
in vec4 vTree;
flat in float vKind;
out vec4 color;
uniform vec3 eye, lightDir;
uniform float night, clock, hdr;
uniform int atmo, map;
${shadeGLSL}
${commonGLSL}
void main() {
  // Compute ALL screen-space derivatives unconditionally before any discard/branch!
  vec3 dwx = dFdx(world);
  vec3 dwy = dFdy(world);

  vec3 toFrag = world - eye;
  float dist = length(toFrag);
  vec3 ray = dist > 1e-4 ? toFrag / dist : vec3(0., 0., 1.);
  vec3 V = -ray;
  vec3 sunDir = resolveSunDir(lightDir, atmo);

  vec3 skySrgb;
  float fog;
  evalFog(ray, dist, clock, night, atmo, skySrgb, fog);
  if (fog > .999) {
    color = vec4(hdr > .5 ? srgbToLin(skySrgb) : skySrgb, 1.);
    return;
  }

  vec3 geomN = safeNorm(cross(dwy, dwx), vec3(0., 1., 0.));
  if (dot(geomN, V) < 0.) geomN = -geomN;

  // Per-instance stochastic color, warmth, frost, and autumn accent variation.
  float instHash = hash21(floor(vTree.xz * .25));
  float instSeason = hash21(floor(vTree.xz * .07) + vec2(3.7, 9.1));

  vec3 albedoLin;
  float roughness;
  float metallic = 0.;
  vec3 N = geomN;
  float emissionBoost = 0.;
  vec3 emissionCol = vec3(0.);

  if (vKind < .5) {
    // Pine bark with vertical procedural furrows & bump-to-normal mapping.
    float furrow = fbm2(vec2(vUv.x * 18. + instHash * 7., vUv.y * 5.2));
    float crack = smoothstep(.22, .78, furrow);
    vec3 barkDark = srgbToLin(vec3(.13, .085, .062));
    vec3 barkLight = srgbToLin(vec3(.28, .195, .145));
    albedoLin = mix(barkDark, barkLight, crack) * (.82 + .34 * instHash);
    // Subtle moss/lichen at trunk base in damp Verdant Vale.
    float moss = smoothstep(.35, .0, local.y) * smoothstep(.42, .76, fbm2(world.xz * .35 + local.y * 2.));
    albedoLin = mix(albedoLin, srgbToLin(vec3(.14, .28, .12)), moss * .55);
    roughness = mix(.92, .72, moss);

    // Analytical bark furrow normal perturbation.
    float df = (fbm2(vec2(vUv.x * 18. + instHash * 7. + .08, vUv.y * 5.2)) - furrow);
    vec3 t = safeNorm(dwx, vec3(1., 0., 0.));
    N = safeNorm(geomN + t * df * 1.45, geomN);
  } else {
    // Lush feathery pine-needle bough alpha mask (dense evergreen silhouettes at all distances).
    float uAbs = abs(vUv.x - .5) * 2.; // 0 = center twig spine, 1 = outer needle tip
    float v = clamp(vUv.y, 0., 1.);
    // Swept-forward chevron needle shoots along the bough axis.
    float frondFreq = 10.5;
    float chevron = fract(v * frondFreq - uAbs * 1.45);
    float fineNeedle = hash21(floor(vec2(vUv.x * 38., vUv.y * 32. + instHash * 17.)));
    float twigSpine = 1. - smoothstep(.05, .14, uAbs);
    float widthEnvelope = pow(max(0., sin(pow(max(v, 0.001), .58) * PI)), .72) * (1.06 + .28 * smoothstep(.18, .85, chevron));
    float tipTaper = 1. - smoothstep(.90, 1.02, v + uAbs * .12);
    float serration = widthEnvelope * tipTaper + (fineNeedle - .28) * .22 * (1. - v * .3);
    float needleMask = max(twigSpine * (1. - smoothstep(.92, 1.0, v)), serration - uAbs * .88);
    // Keep foliage rich and full at mid/far distance (never thin out to bare trunks!).
    float closeFade = 1. - smoothstep(120., 420., dist);
    float thresh = mix(-.22, .05, closeFade);
    if (needleMask < thresh) discard;

    // Color tiers: lower shadow boughs (1) -> mid (2) -> sunlit alpine crown (3).
    vec3 spruce = srgbToLin(vec3(.048, .178, .105));
    vec3 fir = srgbToLin(vec3(.135, .315, .132));
    vec3 sunlit = srgbToLin(vec3(.305, .485, .185));
    vec3 baseCol = mix(spruce, fir, instHash * .82 + (vKind - 1.) * .25);
    baseCol = mix(baseCol, sunlit, clamp((vKind - 1.5) * .48 + v * .28, 0., 1.));
    // Occasional subtle russet-gold autumn / frost-tipped alpine variation.
    if (instSeason > .86) {
      baseCol = mix(baseCol, srgbToLin(vec3(.48, .36, .13)), .28 * v);
    }
    if (atmo == 4 || (map == 1 && vKind > 2.5)) {
      baseCol = mix(baseCol, srgbToLin(vec3(.68, .80, .86)), smoothstep(.55, .95, v) * .22);
    }
    // Woody twig spine darkening near u=0.5.
    baseCol = mix(baseCol, srgbToLin(vec3(.18, .12, .08)), twigSpine * .68 * (1. - v * .45));
    // Micro-AO near trunk attachment & chevron valleys.
    float ao = mix(.48, 1.08, smoothstep(.0, .62, v)) * (.72 + .34 * smoothstep(.1, .85, chevron));
    albedoLin = baseCol * ao;
    roughness = mix(.78, .58, smoothstep(.2, .9, needleMask));

    // Perturb foliage normal slightly across needle chevron ribs for lively sheen.
    vec3 sideT = safeNorm(dwx, vec3(1., 0., 0.));
    vec3 upT = safeNorm(dwy, vec3(0., 1., 0.));
    N = safeNorm(mix(geomN, vec3(0., 1., 0.), .42) + sideT * (vUv.x - .5) * .35 + upT * (chevron - .5) * .28, vec3(0., 1., 0.));
  }

  float shadow = mix(.18, 1., siteLight(world));
  vec3 lit = pbrLighting(albedoLin, metallic, roughness, N, V, sunDir, shadow, atmo, night, clock);

  // Subsurface scattering: warm backlit emerald/golden translucency through pine needles.
  if (vKind > .5) {
    float backLit = pow(clamp(dot(ray, sunDir), 0., 1.), 3.4);
    float edgeThin = smoothstep(.15, .9, vUv.y) * (.55 + .45 * (1. - abs(vUv.x - .5) * 1.4));
    vec3 sssTint = atmo == 1 ? vec3(.95, .64, .18) : vec3(.34, .78, .22);
    lit += sssTint * backLit * edgeThin * shadow * (1. - float(night > .5) * .78) * .68;
    // Grazing Fresnel rim highlight on sunlit crowns.
    float rim = pow(1. - max(dot(N, V), 0.), 3.5) * clamp(vKind * .34, 0., 1.);
    lit += mix(vec3(.28, .44, .32), vec3(.85, .62, .38), float(atmo == 1)) * rim * shadow * .16;
  }

  // Bioluminescence: subtle night/aurora glowing emerald-cyan spores & lichen veins in Verdant Vale.
  if (map == 2 && (atmo == 2 || atmo == 4 || night > .35)) {
    float bioMask = smoothstep(.52, .08, local.y) * smoothstep(.58, .88, fbm2(world.xz * .28 + world.y * .4));
    float spore = pow(clamp(hash21(floor(world.xz * 1.8 + clock * .12)), 0., 1.), 18.) * smoothstep(.85, .05, local.y);
    float pulse = .65 + .35 * sin(clock * 1.8 + instHash * 12.);
    emissionCol = mix(vec3(.08, .92, .62), vec3(.14, .76, 1.0), instHash);
    emissionBoost = (bioMask * .26 + spore * 1.15) * pulse * (1. - smoothstep(140., 680., dist));
  }

  lit += emissionCol * emissionBoost;
  color = vec4(finishOutput(lit, skySrgb, fog, hdr), 1.);
}`;

// Architecture & backward-compatible scenery vertex shader.
// Architecture: loc 0 vec3 pos, loc 1 vec4 paint (r,g,b,matId/255).
// Legacy pine path (if pine uniform is true): loc 2 vec4 tree.
export const sceneryVertex = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec3 position;
layout(location=1) in vec4 paint;
layout(location=2) in vec4 tree;
uniform vec3 eye, right, up, front;
uniform float aspect, fov, reach, clock;
uniform int atmo;
uniform bool shadowPass, pine;
out vec3 world, albedo, local;
flat out int finish;
${shadowGLSL}
void main() {
  local = position;
  if (pine) {
    float dist = length(tree.xz - eye.xz);
    float maxReach = reach > 10. ? reach : 1728.;
    float size = tree.w * (1. - smoothstep(maxReach - 340., maxReach - 185., dist));
    vec3 offset = tree.xyz - eye;
    float depth = dot(offset, front);
    if (!shadowPass && (size <= .01 || depth < -44. || abs(dot(offset, right)) > depth * fov * aspect + 70. ||
                        abs(dot(offset, up)) > depth * fov + 70.)) {
      gl_Position = vec4(2., 2., 2., 1.);
      world = tree.xyz;
      albedo = vec3(.1);
      finish = 7;
      return;
    }
    vec3 p = position;
    float w = clamp(p.y, 0., 1.);
    p.x += sin(clock * 1.5 + dot(tree.xz, vec2(.021, .017)) + p.y * 2.) * .028 * w * w;
    world = tree.xyz + p * size;
    float tint = fract(tree.w * 3.413 + tree.z * .023);
    vec3 c = mix(vec3(.054, .178, .108), vec3(.365, .515, .184), tint);
    albedo = c * (.49 + position.y * .9);
    finish = 7;
  } else {
    world = position;
    albedo = paint.rgb;
    finish = int(round(paint.w * 255.));
  }
  if (shadowPass) {
    gl_Position = vec4(2. * shadeUV(world) - 1., 1. - 2. * world.y / 640., 1.);
  } else {
    vec3 dir = world - eye;
    float z = dot(dir, front);
    gl_Position = vec4(dot(dir, right) / (aspect * fov), dot(dir, up) / fov, (z - 1.) * .999, z);
  }
}`;

export const sceneryFragment = `#version 300 es
precision highp float;
precision highp int;
in vec3 world, albedo, local;
flat in int finish;
out vec4 color;
uniform vec3 eye, lightDir;
uniform float night, clock, hdr;
uniform int atmo, map;
${shadeGLSL}
${commonGLSL}

// Ray-boxed 3D parallax interior mapping for building/castle/lab/station windows.
vec3 interiorRoom(vec3 p, vec3 N, vec3 rayDir, float nightVal, int a, vec3 tintLin) {
  // Build robust tangent frame oriented along world Y for vertical facades.
  vec3 upAxis = abs(N.y) < .85 ? vec3(0., 1., 0.) : vec3(0., 0., 1.);
  vec3 T = safeNorm(cross(upAxis, N), vec3(1., 0., 0.));
  vec3 B = safeNorm(cross(N, T), vec3(0., 1., 0.));

  // Cell size ~4.6 m wide x 3.8 m tall, depth 4.2 m.
  float u = dot(p, T) / 4.6;
  float v = dot(p, B) / 3.8;
  vec2 cell = floor(vec2(u, v));
  vec2 f = fract(vec2(u, v));

  // Window mullion exterior frame.
  float frameMask = step(.065, f.x) * step(.085, f.y) * step(f.x, .935) * step(f.y, .915);
  float midMullion = step(.032, abs(f.x - .5));
  float bar = frameMask * midMullion;

  vec3 rd = vec3(dot(rayDir, T) / 4.6, dot(rayDir, B) / 3.8, dot(rayDir, -N) / 4.2);
  // Safe reciprocal avoiding division by zero.
  vec3 inv = 1. / vec3(
    abs(rd.x) > 1e-4 ? rd.x : (rd.x >= 0. ? 1e-4 : -1e-4),
    abs(rd.y) > 1e-4 ? rd.y : (rd.y >= 0. ? 1e-4 : -1e-4),
    max(rd.z, 1e-4)
  );
  vec3 ro = vec3(f.x, f.y, 0.);
  float tx = (step(0., rd.x) - ro.x) * inv.x;
  float ty = (step(0., rd.y) - ro.y) * inv.y;
  float tBack = (1. - ro.z) * inv.z;
  float tMin = min(min(tx, ty), tBack);
  vec3 hit = clamp(ro + rd * tMin, vec3(0.), vec3(1.));

  float roomSeed = hash21(cell + vec2(dot(floor(p.xz * .02), vec2(1., 7.1)), float(a) * .13));
  float isLit = step(mix(.52, .22, nightVal), roomSeed);
  vec3 warmCol = vec3(1.18, .78, .38);
  vec3 coolCol = vec3(.42, .82, 1.15);
  vec3 lampCol = mix(warmCol, coolCol, step(.68, fract(roomSeed * 13.7)));

  // Shade back wall, ceiling, floor, and side walls differently for authentic 3D depth.
  vec3 wallCol = mix(vec3(.08, .10, .14), lampCol * .62, isLit);
  if (tMin == ty && rd.y > 0.) {
    // Ceiling with recessed fluorescent/pendant fixture.
    float strip = (1. - smoothstep(.18, .28, abs(hit.x - .5))) * (1. - smoothstep(.18, .32, abs(hit.z - .5)));
    wallCol = mix(wallCol * .55, lampCol * 2.2, strip * isLit);
  } else if (tMin == ty) {
    // Floor slightly darker with soft bounce.
    wallCol *= .42;
  } else if (tMin == tBack) {
    // Back wall subtle gradient & sill/desk silhouette.
    float desk = smoothstep(.24, .21, hit.y) * step(.15, hit.x) * step(hit.x, .85);
    wallCol *= mix(.82, .28, desk);
  } else {
    wallCol *= .65;
  }
  float cornerAO = smoothstep(.0, .22, min(min(hit.x, 1. - hit.x), min(hit.y, 1. - hit.y)));
  vec3 room = wallCol * (.45 + .55 * cornerAO);
  vec3 mullionCol = srgbToLin(vec3(.12, .16, .20)) * .45;
  return mix(mullionCol, mix(tintLin * .12, room, .88), bar);
}

void main() {
  // Compute derivatives unconditionally before any discard or branch.
  vec3 dpx = dFdx(world);
  vec3 dpy = dFdy(world);
  float worldFoot = max(length(dpx), length(dpy));

  vec3 toFrag = world - eye;
  float dist = length(toFrag);
  vec3 ray = dist > 1e-4 ? toFrag / dist : vec3(0., 0., 1.);
  vec3 V = -ray;
  vec3 sunDir = resolveSunDir(lightDir, atmo);

  vec3 skySrgb;
  float fog;
  evalFog(ray, dist, clock, night, atmo, skySrgb, fog);
  if (fog > .999) {
    color = vec4(hdr > .5 ? srgbToLin(skySrgb) : skySrgb, 1.);
    return;
  }

  // Zero-length guarded geometric face normal oriented toward camera.
  vec3 geomN = safeNorm(cross(dpy, dpx), vec3(0., 1., 0.));
  if (dot(geomN, V) < 0.) geomN = -geomN;

  // Alpha-masked perforated steel lattice / open truss bracing (MATERIAL.LATTICE == 8).
  if (finish == 8) {
    float spanU = abs(geomN.x) > abs(geomN.z) ? world.z : world.x;
    vec2 g = vec2(spanU, world.y) * .16;
    vec2 f = fract(g);
    float d1 = abs(f.x - f.y);
    float d2 = abs(f.x - (1. - f.y));
    float border = min(min(f.x, 1. - f.x), min(f.y, 1. - f.y));
    float barW = clamp(.085 + worldFoot * .018, .085, .22);
    float strut = 1. - smoothstep(barW, barW + .035, min(min(d1, d2), border * 1.15));
    if (strut < .32) discard;
  }

  vec3 baseLin = srgbToLin(albedo);
  vec3 N = geomN;
  float metallic = 0.;
  float roughness = .84;
  vec3 emission = vec3(0.);

  // Build world-aligned surface coords for procedural textures & analytical bumps.
  vec2 uvSurf = abs(geomN.y) > .72
    ? world.xz
    : vec2(abs(geomN.x) > abs(geomN.z) ? world.z : world.x, world.y);
  vec3 tanU = safeNorm(abs(geomN.y) > .72 ? vec3(1., 0., 0.) : (abs(geomN.x) > abs(geomN.z) ? vec3(0., 0., 1.) : vec3(1., 0., 0.)), vec3(1., 0., 0.));
  vec3 tanV = safeNorm(cross(geomN, tanU), vec3(0., 1., 0.));

  if (finish == 0) {
    // Concrete panels with formwork seams, subtle stain streaks & tile color variation.
    vec2 panel = uvSurf * .14;
    vec2 pid = floor(panel);
    vec2 pf = fract(panel);
    float pv = hash21(pid);
    float seam = smoothstep(.0, .04, min(min(pf.x, 1. - pf.x), min(pf.y, 1. - pf.y)));
    float stain = fbm2(uvSurf * .19 + vec2(0., uvSurf.y * .06));
    baseLin *= (.82 + .24 * pv) * (.86 + .18 * stain) * (.76 + .24 * seam);
    roughness = mix(.92, .74, smoothstep(.4, .85, stain));
    float b = (1. - seam) * -.35 + (stain - .5) * .12;
    N = safeNorm(geomN + tanU * (hash21(pid + vec2(.1, 0.)) - .5) * .06 + tanV * b * .32, geomN);
  } else if (finish == 1 || finish == 8) {
    // Weathered riveted steel + flaking/peeling paint revealing primer & oxidized rust!
    vec2 plate = uvSurf * .18;
    vec2 pid = floor(plate);
    vec2 pf = fract(plate);
    float pv = hash21(pid);
    float edgeDist = min(min(pf.x, 1. - pf.x), min(pf.y, 1. - pf.y));
    float seam = smoothstep(.0, .032, edgeDist);
    // Rivet bumps around plate perimeter.
    vec2 rv = abs(fract(plate * 6.) - .5);
    float rivet = (1. - smoothstep(.16, .28, length(rv))) * step(edgeDist, .12) * step(.03, edgeDist);
    // Peeling paint mask concentrated near panel edges & moisture streaks.
    float flake = fbm2(uvSurf * .42 + vec2(pv * 9., 0.));
    float rustMask = smoothstep(.56, .74, flake + (1. - seam) * .28 + (1. - smoothstep(0., 35., world.y)) * .16);
    vec3 rustLin = srgbToLin(mix(vec3(.29, .12, .06), vec3(.52, .24, .09), flake));
    vec3 bareMetal = mix(baseLin * 1.15, vec3(.55, .58, .62), .35);
    float bareEdge = smoothstep(.46, .58, flake) * (1. - rustMask);
    baseLin = baseLin * (.88 + .2 * pv) * (.82 + .18 * seam);
    baseLin = mix(baseLin, bareMetal, bareEdge * .65);
    baseLin = mix(baseLin, rustLin, rustMask * .86);
    metallic = mix(mix(.62, .92, bareEdge), .08, rustMask);
    roughness = mix(mix(.44, .28, bareEdge), .88, rustMask);
    float bump = rivet * .42 - (1. - seam) * .35 - rustMask * .2;
    N = safeNorm(geomN + (tanU + tanV) * bump * .26, geomN);
  } else if (finish == 2) {
    // Interior-mapped 3D parallax glass windows + Fresnel exterior sky reflection.
    vec3 room = interiorRoom(world, geomN, ray, night, atmo, baseLin);
    float isNight = float(atmo == 2 || atmo == 4 || night > .5);
    float fres = .08 + .92 * pow(1. - max(dot(geomN, V), 0.), 4.5);
    vec3 refl = srgbToLin(evalSky(reflect(ray, geomN), clock, night, atmo));
    baseLin = mix(room * .35, refl, fres * .52);
    emission = room * mix(.55, 1.35, isNight) * (1. - fres * .45);
    metallic = .15;
    roughness = .065;
  } else if (finish == 3) {
    // Emissive warm lantern / brazier / deck lamp / lab bollard.
    float glowAmt = mix(1.85, 3.6, float(night > .5 || atmo == 2 || atmo == 4));
    emission = baseLin * glowAmt;
    roughness = .12;
  } else if (finish == 4) {
    // Blinking red/cyan aviation warning strobe (crisp double-pulse!).
    float cyc = fract(clock * .65 + dot(floor(world.xz * .05), vec2(.17, .31)));
    float p1 = smoothstep(.0, .06, cyc) * (1. - smoothstep(.06, .14, cyc));
    float p2 = smoothstep(.20, .26, cyc) * (1. - smoothstep(.26, .34, cyc));
    float strobe = max(p1, p2 * .85);
    emission = baseLin * (0.35 + strobe * 6.5);
    roughness = .14;
  } else if (finish == 5) {
    // Ashlar masonry stone blocks with mortar bump normals & wet roughness variation.
    vec2 brick = vec2(uvSurf.x * .27, uvSurf.y * .43);
    brick.x += .5 * floor(mod(brick.y, 2.));
    vec2 bid = floor(brick);
    vec2 bf = fract(brick);
    float bv = hash21(bid);
    float mortar = smoothstep(.02, .11, bf.x) * smoothstep(.02, .12, bf.y) * step(bf.x, .97) * step(bf.y, .97);
    float grain = fbm2(uvSurf * .85 + bid * 1.7);
    baseLin *= (.74 + .32 * bv) * (.82 + .24 * grain);
    baseLin = mix(srgbToLin(vec3(.22, .23, .25)), baseLin, mortar);
    float damp = smoothstep(.58, .85, fbm2(world.xz * .09 + world.y * .06));
    roughness = mix(mix(.92, .72, grain), .42, damp * .65);
    vec2 dB = vec2((step(.5, bf.x) * 2. - 1.) * (1. - mortar), (step(.5, bf.y) * 2. - 1.) * (1. - mortar));
    N = safeNorm(geomN + tanU * (dB.x * .34 + (grain - .5) * .12) + tanV * (dB.y * .34 + (grain - .5) * .12), geomN);
  } else if (finish == 6) {
    // Asphalt bridge deck with dashed/solid lane stripes & tire wear roughness.
    float agg = fbm2(world.xz * 1.6);
    float tireTrack = smoothstep(.9, .2, abs(abs(world.z - round(world.z / 7.) * 7.) - 1.5));
    baseLin *= .80 + .28 * agg;
    float centerDash = (1. - smoothstep(.28, .48, abs(world.z - round(world.z / 8.) * 8.))) * step(mod(world.x, 17.), 9.);
    baseLin = mix(baseLin, srgbToLin(vec3(.96, .80, .40)), centerDash);
    roughness = mix(.88, .54, tireTrack * .7 + (1. - agg) * .15);
    N = safeNorm(geomN + tanU * (agg - .5) * .08, geomN);
  } else if (finish == 7) {
    // Legacy pine fallback (keeps existing renderer.ts pine draw working smoothly).
    float bough = local.y * 10. + .29 * sin(world.x * 1.6 + world.z * .67);
    float nNoise = hash21(floor(vec2(world.x + world.z, world.y) * 2.1));
    float branch = fract(bough + nNoise * .28);
    float closeUp = 1. - smoothstep(160., 560., dist);
    vec2 rXZ = ray.xz;
    vec2 lXZ = local.xz;
    vec2 rn = dot(rXZ, rXZ) > 1e-6 ? normalize(rXZ) : vec2(1., 0.);
    vec2 ln = dot(lXZ, lXZ) > 1e-6 ? normalize(lXZ) : vec2(0., 1.);
    if (closeUp > 0. && abs(dot(rn, ln)) < closeUp * (.09 + .61 * branch * branch + .19 * nNoise)) discard;
    baseLin *= mix(.93, .58 + .52 * branch + .32 * nNoise, closeUp);
    roughness = .76;
  } else if (finish == 9) {
    // Corrugated ribbed metal cladding with peeling paint streaks.
    float rib = sin(uvSurf.x * 4.2);
    float seam = smoothstep(.0, .05, abs(fract(uvSurf.y * .14) - .5));
    float rust = smoothstep(.62, .80, fbm2(uvSurf * .32) + (1. - seam) * .25);
    baseLin = mix(baseLin * (.86 + .16 * rib), srgbToLin(vec3(.42, .20, .09)), rust * .72);
    metallic = mix(.58, .12, rust);
    roughness = mix(.38, .86, rust);
    N = safeNorm(geomN + tanU * cos(uvSurf.x * 4.2) * .38, geomN);
  } else if (finish == 10) {
    // Weathered timber planks / doors / banners.
    float plank = floor(uvSurf.y * 1.4);
    float grain = fbm2(vec2(uvSurf.x * .65 + plank * 3.1, uvSurf.y * 5.2));
    float gap = smoothstep(.0, .08, min(fract(uvSurf.y * 1.4), 1. - fract(uvSurf.y * 1.4)));
    baseLin *= (.76 + .32 * grain) * (.68 + .32 * gap);
    roughness = mix(.88, .66, grain);
    N = safeNorm(geomN + tanV * ((grain - .5) * .22 + (1. - gap) * -.35), geomN);
  } else if (finish == 11) {
    // Snow-dusted parapets & winter ledges with sparkle micro-normal & frost scatter.
    float sparkle = pow(hash21(floor(world.xz * 7.5 + world.y * 3.)), 16.);
    baseLin = mix(baseLin, srgbToLin(vec3(.92, .96, 1.0)), .65);
    roughness = mix(.82, .22, sparkle);
    N = safeNorm(geomN + vec3(0., .25, 0.), vec3(0., 1., 0.));
  } else if (finish == 12) {
    // Rotating lighthouse Fresnel beam core!
    vec2 dirXZ = safeNorm(vec3(world.x - eye.x, 0., world.z - eye.z), vec3(1., 0., 0.)).xz;
    vec2 beamA = vec2(cos(clock * .85), sin(clock * .85));
    float sweep = pow(max(0., abs(dot(dirXZ, beamA))), 6.);
    emission = vec3(1.0, .92, .62) * (2.8 + sweep * 7.5);
    roughness = .06;
  }

  float shadow = mix(.18, 1., siteLight(world));
  vec3 lit = pbrLighting(baseLin, metallic, roughness, N, V, sunDir, shadow, atmo, night, clock);

  // Subsurface scattering on snow caps & sunlit frost edges.
  if (finish == 11) {
    float frostSSS = pow(clamp(dot(ray, sunDir), 0., 1.), 2.8) * shadow * .38;
    lit += mix(vec3(.55, .78, .98), vec3(1.0, .74, .52), float(atmo == 1)) * frostSSS;
  }

  // Fresnel rim highlight on architectural edges & metallic towers.
  float rim = pow(1. - max(dot(N, V), 0.), 4.0) * (finish == 1 || finish == 2 || finish == 9 ? .24 : .10);
  lit += srgbToLin(evalSky(reflect(ray, N), clock, night, atmo)) * rim * shadow;

  // Bioluminescent moss/lichen veins along Verdant Vale foundations at night/aurora.
  if (map == 2 && (atmo == 2 || atmo == 4 || night > .35) && world.y < 190. && finish != 2 && finish != 3 && finish != 4) {
    float bio = smoothstep(.62, .9, fbm2(world.xz * .18 + world.y * .15)) * smoothstep(200., 115., world.y);
    emission += vec3(.06, .78, .58) * bio * (.35 + .2 * sin(clock * 1.4 + world.x * .08));
  }

  lit += emission;
  color = vec4(finishOutput(lit, skySrgb, fog, hdr), 1.);
}`;
