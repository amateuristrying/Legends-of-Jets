import { RELIEF_SIZE, reliefPixels } from './relief';
import { hangarDusk } from './lighting';
import { patchSize, terrainPatch } from './terrain-mesh';
import { sites } from '../../shared/regions.js';
import { buildSite } from './scenery';
import { PineForest, pineMesh, type ElevationView } from './forest';
import { sceneryFragment, sceneryVertex, shadeGLSL } from './scenery-shaders';
import { rescueMesh } from './rescue';
import { finishFor } from './livery';
import { airframe, engineOffset, engineRadius, jetFragment, jetVertex } from './airframe';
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
  TERRAIN_GRID,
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

function atmosphereIndex(preset: AtmospherePreset, night: boolean): number {
  if (preset === 'golden') return 1;
  if (preset === 'night') return 2;
  if (preset === 'storm') return 3;
  if (preset === 'aurora') return 4;
  return night ? 2 : 0;
}

const skyVertex = `#version 300 es
in vec2 a;
out vec2 uv;
void main() {
  uv = a;
  gl_Position = vec4(a, 1., 1.);
}`;

const atmosphereGLSL = `
uniform vec3 eye;
uniform float clock, night;
uniform int atmo, map;
uniform sampler2D relief;
float hash(vec2 p) {
  vec3 q = fract(p.xyx * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float broadNoise(vec2 p) {
  vec2 cell = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(cell), hash(cell + vec2(1.,0.)), f.x),
             mix(hash(cell + vec2(0.,1.)), hash(cell + vec2(1.,1.)), f.x), f.y);
}
float fbm(vec2 p) {
  float sum = 0., amp = .5;
  mat2 rot = mat2(.8, .6, -.6, .8);
  for (int i = 0; i < 3; i++) {
    sum += amp * broadNoise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    amp *= .5;
  }
  return sum;
}
// Beyond the playable terrain, two ranges share the same horizon in the
// sky and fog passes. Use a circular lookup so a full turn has no seam.
vec3 horizon(vec3 sky, vec3 ray) {
  if(ray.y>.24 || ray.y<-.36)return sky;
  vec2 heading=normalize(ray.xz);
  float seed=float(map)*.27;
  vec3 haze=map==0?vec3(.441,.42,.477):map==2?vec3(.192,.367,.401):vec3(.297,.423,.577);
  if(atmo==1)haze=vec3(.57,.395,.383);
  if(atmo==3) haze=vec3(.17,.235,.30);
  haze=mix(haze,vec3(.055,.09,.17),night);
  for(int i=0;i<2;i++){
    float layer=float(i);
    vec2 uv=heading*(1.55+layer*.8)+eye.xz*(.00008+.000086*layer)+seed;
    float mass=textureLod(relief,uv*.22,1.).b;
    float stone=textureLod(relief,uv,1.).b;
    float rock=textureLod(relief,uv*2.73,1.4).b;
    float ridge=(mass*.143+stone*.058+rock*.03-.043)*(map==1?1.32:1.);
    float altitude=ray.y+eye.y/(12300.-layer*6100.);
    float edge=min(.223,ridge-.014*layer)-altitude;
    // Haze collects at a common elevation. Using distance from the jagged
    // crest for the fade would stretch each peak into a vertical stripe.
    float veil=smoothstep(-.204,.033,altitude);
    // Move across the heading, including when the camera looks diagonal.
    vec2 slopeUV=uv*1.57+heading*(3.75*altitude+.08*stone);
    vec3 crag=textureLod(relief,slopeUV,1.).rgb;
    float face=clamp(.47+1.1*(crag.b-.5)+dot(crag.rg-.5,vec2(-.69,.39)),0.,1.);
    vec3 tint=haze+vec3(.28,.24,.21)*(face-.42)*(1.-night)*veil;
    if(map==0) tint+=vec3(.125,.056,.024)*smoothstep(.02,.065,altitude)*(1.-night);
    if(map==1) {
      float snow=smoothstep(.056,.156,altitude+(face-.5)*.15);
      tint=mix(tint,sky,snow*.71);
    }
    float mask=smoothstep(-.002,.002,edge)*veil*(1.-smoothstep(.212,.24,ray.y));
    sky=mix(sky,tint,mask*(.48+.26*layer));
  }
  return sky;
}
vec3 skyColor(vec3 ray) {
  float h = clamp(ray.y * 1.55, 0., 1.);
  vec3 sky;
  if (atmo == 1) {
    // Golden hour / sunset
    sky = mix(vec3(1.,.722,.484), vec3(.106,.24,.435), pow(h, .58));
    float sun = pow(max(0., dot(ray, normalize(vec3(-.37,.135,.93)))), 180.);
    sky += sun * vec3(1.1,.78,.42);
  } else if (atmo == 3) {
    // Storm / overcast
    sky = mix(vec3(.24,.30,.35), vec3(.10,.14,.19), h);
  } else if (atmo == 2 || atmo == 4 || night > .5) {
    sky = mix(vec3(.13,.21,.34), vec3(.02,.05,.12), h);
    float moon = pow(max(0., dot(ray, normalize(vec3(-.48,.325,.86)))), 360.);
    sky += moon * vec3(.52,.64,.75);
    if (ray.y > .08) {
      vec2 stars = ray.xz / max(ray.y,.1) * 280.;
      float mask = step(.997, hash(floor(stars))) * (1.-smoothstep(.10,.41,length(fract(stars)-.5)));
      sky += mask * smoothstep(.08,.24,ray.y) * .48;
    }
    if (atmo == 4 && ray.y > .05) {
      // Arctic Aurora ribbons
      vec2 ap = ray.xz / max(ray.y, .16) * 2.2;
      float wave = sin(ap.x * 2.3 + clock * .28 + sin(ap.y * 1.7 - clock * .18) * 1.4);
      float band = smoothstep(.18, .92, wave * .5 + .5) * smoothstep(.05, .28, ray.y) * (1. - smoothstep(.42, .88, ray.y));
      float shimmer = broadNoise(ap * 3.5 + vec2(clock * .15, -clock * .1));
      vec3 aurCol = mix(vec3(.12,.92,.62), vec3(.38,.45,.98), smoothstep(.2, .65, ray.y));
      sky += aurCol * band * (.35 + shimmer * .55) * .68;
    }
  } else {
    sky = mix(vec3(.895,.922,.94), vec3(.035,.253,.529), pow(h,.59));
    float sun = pow(max(0., dot(ray, normalize(vec3(-.48,.325,.86)))), 390.);
    sky += sun * vec3(.89,.62,.32);
  }
  return sky;
}
// Two distant layers above the flight ceiling. Parallax stays continuous
// through climbs, and the terrain fades into the same horizon radiance.
vec3 clouds(vec3 sky, vec3 ray) {
  if(ray.y<.002)return sky;
  vec3 lightDir=atmo==1? normalize(vec3(-.37,.135,.93)):normalize(vec3(-.48,.325,.86));
  float sun=max(dot(ray,lightDir),0.);
  float h=max(.065,ray.y+.053);
  vec2 p=(ray.xz/h*(1850.-eye.y*.62)+eye.xz)*.0014+vec2(clock*.009,.0);
  float wide=fbm(p*.56);
  vec2 q=p*2.6+wide*2.3;
  // Mipmapped detail prevents crawling along the horizon on mobile.
  float wisps=texture(relief,p*.19+vec2(clock*.002,.0)).b;
  float fluff=fbm(q)+.13*wisps;
  float density=wide*.78+fluff*.46;
  float mask=smoothstep(atmo==3?.32:.533,atmo==3?.56:.662,density);
  float rim=smoothstep(-.06,.19,fluff-fbm(q+lightDir.xz*.38));
  float fade=smoothstep(.025,.19,ray.y);
  vec3 shade=mix(vec3(.365,.48,.63),vec3(1.,.99,.966),clamp(rim*.6+(1.-density)*.84+wisps*.13,0.,1.));
  shade+=vec3(.21,.184,.145)*smoothstep(.35,.94,rim)*(1.-mask);
  if(atmo==1)shade=mix(vec3(.39,.39,.54),vec3(1.1,.795,.54),rim*.8+.26);
  if(atmo==3)shade*=.49;
  if(night>.5)shade*=vec3(.14,.216,.31);
  if(night<.5 && atmo!=3){
    shade+=vec3(1.,.74,.54)*pow(sun,12.)*(.64-.54*mask);
    sky+=vec3(1.,.79,.54)*fade*(.27*pow(sun,8.)+1.75*smoothstep(.99958,.9998,sun));
  }
  return mix(sky,shade,mask*fade*(night>.5?.44:.89));
}`;

const skyFragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform vec3 right, up, front;
uniform float aspect, fov;
${atmosphereGLSL}
void main() {
  vec3 ray = normalize(front + right * uv.x * aspect * fov + up * uv.y * fov);
  vec3 sky = clouds(skyColor(ray),ray);
  color = vec4(horizon(sky,ray), 1.);
}`;

const surfaceVertex = `#version 300 es
precision highp float;
in vec3 a, n;
in float aScorch;
in vec2 tileOrigin;
out vec3 world, direction, normal;
out float vScorch;
uniform vec3 eye, right, up, front;
uniform vec2 elevationOrigin;
uniform float aspect, fov, landmark, elevationSpan, elevationTexel;
uniform sampler2D elevation;
vec2 groundSample(vec2 p) {
  vec2 uv = clamp((p - elevationOrigin + 0.5 * elevationTexel) / elevationSpan, 0.0, 1.0);
  return textureLod(elevation, uv, 0.).rg;
}
float groundAt(vec2 p) {
  vec2 s = groundSample(p);
  float h = s.r * ${TERRAIN_HEIGHT}.0;
  float stepped = max(10., floor(h * .25 + .0001) * 4.);
  return mix(stepped, max(10., h), smoothstep(0.02, 0.25, s.g));
}
void main() {
  world = a + vec3(tileOrigin.x, 0., tileOrigin.y);
  if (landmark > .5) {
    normal = n;
    vScorch = aScorch;
  } else {
    vec2 p = world.xz;
    world.y = groundAt(p);
    float dx = groundAt(p + vec2(12.,0.)) - groundAt(p - vec2(12.,0.));
    float dz = groundAt(p + vec2(0.,12.)) - groundAt(p - vec2(0.,12.));
    normal = normalize(vec3(-dx,24.,-dz));
    vScorch = 0.;
  }
  direction = world - eye;
  float z = dot(direction, front);
  gl_Position = vec4(dot(direction,right)/(aspect*fov), dot(direction,up)/fov, (z-1.)*.999, z);
}`;

const surfaceFragment = `#version 300 es
precision highp float;
in vec3 world, direction, normal;
in float vScorch;
out vec4 color;
uniform vec3 jet;
uniform vec2 elevationOrigin;
uniform float landmark, elevationSpan, elevationTexel;
uniform sampler2D elevation;
${atmosphereGLSL}
${shadeGLSL}
void main() {
  float distance = length(direction);
  vec3 ray = direction / max(distance, 1.);
  vec3 sky = skyColor(ray);
  float fogRate = atmo == 3 ? .00062 : .000166;
  vec3 haze=mix(vec3(.455,.625,.82),sky,.31);
  if(atmo==1)haze=vec3(.68,.476,.441);
  if(atmo>=2) haze=sky;
  if(distance>2200.) sky=horizon(sky,ray);
  sky=mix(haze,sky,smoothstep(2200.,3730.,distance));
  float fog = max(1.-exp(-distance*fogRate), smoothstep(atmo == 3 ? 1750. : 2830., 3850., distance));
  if (fog > .999) { color = vec4(sky, 1.); return; }
  vec3 p = world;
  vec3 surfaceNormal = normalize(normal);
  float footprint = length(fwidth(p.xz));
  if (landmark < .5) {
    vec3 facet = cross(dFdx(p), dFdy(p));
    if (dot(facet,facet) > .00001) {
      facet = normalize(facet);
      if (facet.y < 0.) facet = -facet;
      surfaceNormal = normalize(mix(surfaceNormal,facet,.11*(1.-smoothstep(4.,23.,footprint))));
    }
  }
  float slope = 1. - max(0.,surfaceNormal.y);
  float detail = 1.-smoothstep(650.,2750.,distance);
  // Weathering in world units. Sample across the slope and at two scales.
  vec2 rockUV=p.xz+vec2(.49,-.78)*p.y;
  vec4 broad=texture(relief,rockUV*.0027);
  vec4 fine=texture(relief,rockUV*.0126+vec2(.42,.22));
  vec2 bump=(broad.rg-.5)*.54+(fine.rg-.5)*.69;
  if(landmark>.5 || p.y>10.015){
    float strength=map==1?.24:map==2?.31:.41;
    strength+=smoothstep(.11,.52,slope)*.59;
    vec3 rough=vec3(bump.x,dot(bump,vec2(.49,-.78)),bump.y);
    surfaceNormal=normalize(surfaceNormal-rough*detail*strength);
  }
  vec2 elevUv = clamp((p.xz - elevationOrigin + 0.5 * elevationTexel) / elevationSpan, 0.0, 1.0);
  vec2 elevSample = texture(elevation, elevUv).rg;
  float scorch = landmark > .5 ? vScorch : elevSample.g;
  vec3 c, emission = vec3(0.);
  if (landmark > .5 && map == 0) {
    // Active Volcano: Ashmouth Caldera at [0, 0] with glowing magma veins & molten lava floor
    vec2 q = p.xz - vec2(${VOLCANO.x}.0,${VOLCANO.z}.0);
    float warp = fbm(q * .018 + vec2(p.y * .009, -p.y * .007)) * 2.4;
    float crackA = 1. - abs(2. * fbm(q * .042 + vec2(warp, p.y * .034)) - 1.);
    float crackB = 1. - abs(2. * fbm(q * .071 - vec2(p.y * .028, warp)) - 1.);
    float veins = pow(clamp(crackA * crackB * 1.45, 0., 1.), 3.4);
    c = mix(vec3(.16,.13,.15), vec3(.35,.28,.27), smoothstep(20.,350.,p.y));
    c += (fbm(p.xz * .036 + p.y * .024) - .5) * .11 * detail;
    float inside = smoothstep(.04,.45, -surfaceNormal.y) + 1.-smoothstep(95.,158.,length(q));
    float pulse = .84 + .16 * sin(clock * 2.1 + p.y * .04 + warp);
    emission = mix(vec3(.96,.20,.03), vec3(1.,.55,.08), veins) * veins * (.36 + min(1.,inside)*.36) * pulse * detail;
    if (p.y < 63. && length(q) < 142.) {
      float crust = fbm(q * .038 + vec2(clock * .035, -clock * .025));
      float molten = smoothstep(.24, .68, crust);
      c = mix(vec3(.14,.09,.09), c, smoothstep(55., 63., p.y));
      emission += mix(vec3(.88,.16,.02), vec3(1.0,.62,.10), molten) * (.68 + molten * .45);
    }
    if (scorch > .02) {
      float blastCrack = 1. - abs(2. * fbm(p.xz * .18 + p.y * .11) - 1.);
      c = mix(c, vec3(.06,.045,.045), smoothstep(.04, .65, scorch) * .85);
      emission += mix(vec3(.95,.22,.03), vec3(1.,.65,.15), blastCrack) * smoothstep(.35, .95, scorch) * (.45 + blastCrack * .55);
    }
    vec2 axis = abs(q);
    if (min(axis.x,axis.y)>33. && min(axis.x,axis.y)<51. && abs(p.y-${VOLCANO.tunnelAltitude}.0)<12.) {
      float strip = 1.-smoothstep(2.,6.,abs(mod(max(axis.x,axis.y), 35.)-17.5));
      emission += vec3(1.,.43,.13) * strip * .62 * detail;
    }
  } else if (landmark > .5 && map == 1) {
    // Dormant Volcano: Snow-capped basalt/obsidian Glacier Vault at [0, 0] with interior ice shelves (no lava)
    vec2 q = p.xz - vec2(${GLACIER_VAULT.x}.0,${GLACIER_VAULT.z}.0);
    float rockNoise = fbm(p.xz * .032 + p.y * .018);
    float iceFacet = fbm(q * .048 - vec2(p.y * .022, -p.y * .019));
    vec3 obsidian = mix(vec3(.11,.13,.16), vec3(.24,.27,.32), rockNoise);
    float inside = clamp(smoothstep(.04,.45, -surfaceNormal.y) + (1.-smoothstep(95.,148.,length(q))), 0., 1.);
    float snowCap = smoothstep(135., 295., p.y + (rockNoise - .5) * 44.) * clamp(surfaceNormal.y * 1.15, 0., 1.);
    float floorFrost = (1.-smoothstep(44.,78.,p.y)) * (1. - smoothstep(80., 138., length(q)));
    float iceShelf = clamp(inside * (.45 + iceFacet * .45) + floorFrost * .85, 0., 1.);
    c = mix(obsidian, vec3(.84,.92,.96), snowCap * .88);
    c = mix(c, mix(vec3(.36,.68,.84), vec3(.78,.93,.98), iceFacet), iceShelf * .82);
    c += (iceFacet - .5) * .08 * detail;
    if (scorch > .02) {
      float fracture = pow(clamp(1. - abs(2. * fbm(p.xz * .21 + p.y * .14) - 1.), 0., 1.), 2.2);
      vec3 shattered = mix(vec3(.09,.12,.16), vec3(.19,.30,.39), fracture);
      c = mix(c, shattered, smoothstep(.04, .75, scorch) * .9);
    }
    float glint = pow(clamp(1. - abs(2. * iceFacet - 1.), 0., 1.), 4.) * iceShelf;
    emission = vec3(.16,.58,.78) * glint * .28 * detail;
    vec2 axis = abs(q);
    if (min(axis.x,axis.y)>34. && min(axis.x,axis.y)<54. && abs(p.y-${GLACIER_VAULT.tunnelAltitude}.0)<14.) {
      float strip = 1.-smoothstep(2.,6.,abs(mod(max(axis.x,axis.y), 32.)-16.));
      emission += vec3(.32,.96,1.) * strip * .68 * detail;
    }
  } else if (p.y <= 10.015) {
    float shelves = elevSample.r * ${TERRAIN_HEIGHT}.0;
    c = map == 0 ? vec3(.10,.34,.35) : vec3(.063,.26,.46);
    c = mix(c, map == 0 ? vec3(.22,.48,.42) : vec3(.16,.52,.63), smoothstep(4.,13.,shelves)*.67);
    if(map==2) c=mix(vec3(.026,.205,.208),vec3(.16,.60,.49),smoothstep(2.,12.,shelves));
    vec4 ripples=texture(relief,p.xz*vec2(.003,.016)+vec2(.008,-.038)*clock);
    vec4 current=texture(relief,p.zx*vec2(.011,.004)+vec2(-.019,.005)*clock);
    float swell=(current.b+ripples.b-1.)*.91;
    c += smoothstep(.22, .78, swell) * .036 * detail;
    vec2 wave=(ripples.rg+current.gr-1.)*vec2(.18,.34)+swell*vec2(.084,.11);
    surfaceNormal = normalize(vec3(wave.x,1.,wave.y));
    float shore=smoothstep(8.55,11.5,shelves+2.*swell);
    c+=vec3(.43,.46,.39)*shore*detail*(.35+ripples.b);
    c*=.83+.28*current.b;
    if(map==2) {
      float riffle=broadNoise(vec2(p.x*.063,p.z*.32-clock*.65))-.5;
      surfaceNormal.xz+=vec2(.045,.12)*riffle;
      surfaceNormal=normalize(surfaceNormal);
      c+=vec3(.37,.56,.50)*smoothstep(8.,12.,shelves)*(.45+riffle);
    }
    float sheen=pow(1.-abs(ray.y),3.);
    // Approximate reflections of the far bank from the existing elevation
    // texture. Five samples on visible river pixels, no second scene render.
    if (distance<1750.) {
      vec3 bounceRay=reflect(ray,surfaceNormal);
      float bank=0.;
      for(int i=0;i<5;i++){
        float travel=47.*exp2(float(i));
        float ridge=textureLod(elevation,elevUv+bounceRay.xz*travel/elevationSpan,0.).r*${TERRAIN_HEIGHT}.0;
        bank=max(bank,smoothstep(0.,22.,ridge-11.-max(.018,bounceRay.y)*travel));
      }
      float reflected=bank*(1.-smoothstep(1200.,1750.,distance));
      vec3 bankColor=map==2?vec3(.044,.162,.123):map==1?vec3(.275,.385,.52):vec3(.29,.168,.108);
      c=mix(c,bankColor,reflected*.72);
      sheen*=1.-reflected*.87;
    }
    c=mix(c,sky,.08+sheen*.67);
    emission+=vec3(.71,.85,.95)*smoothstep(.71,.895,ripples.b+current.g*.23)*sheen*.31*detail;
    c+=vec3(.92,.9,.81)*pow(max(0.,dot(reflect(ray,surfaceNormal),normalize(vec3(-.37,.45,.93)))),120.)*.57;
  } else {
    float macroWarp = fbm(p.xz * .0048);
    float strata = fbm(vec2(p.y * .042 + macroWarp * 3.1, (p.x * .61 - p.z * .79) * .0035));
    float stone = fbm(p.xz * .026 + macroWarp * 1.4);
    float grain = fine.b-.5+(fine.a-.5)*.39;
    float grainContrast = .072 * (1.-smoothstep(2.5,12.,footprint));
    if (map == 0) {
      vec3 canyonFloor = mix(vec3(.31,.235,.165), vec3(.64,.296,.175), smoothstep(11., 46., p.y));
      c = mix(canyonFloor, vec3(.96,.644,.382), smoothstep(46., 235., p.y));
      c = mix(c, vec3(.37,.147,.097), slope * .78);
      c = mix(c, vec3(.84,.67,.47), smoothstep(245., 395., p.y) * (1. - slope * .35) * .68);
      c = mix(c, vec3(.32,.26,.25), smoothstep(415., 545., p.y) * .55);
      // Sedimentary layers veer around outcrops and weather unevenly.
      float bed=p.y*.345+macroWarp*7.2+broad.b*2.6;
      float bedding=.5+.5*sin(bed+.57*sin(bed*2.67));
      float face=smoothstep(.055,.45,slope);
      float bands=(smoothstep(.26,.74,strata)-.5)*.245+(.5-bedding)*face*.186;
      float debris=dot(broad.rg-.5,vec2(.6,-.74))+(broad.a-.5)*.23;
      c*=1.+debris*(1.-smoothstep(2.,8.,footprint))*(.49+.56*face);
      c+=bands*(1.-smoothstep(8.,28.,footprint));
      c=mix(c,vec3(.384,.175,.104),smoothstep(.49,.81,broad.b+grain*.3)*.43);
      c=mix(c,vec3(.765,.557,.324),1.-smoothstep(11.,27.,p.y+grain*8.));
    } else if(map==2) {
      // Mixed conifer canopy, lighter meadows, exposed rock and a pale shoreline.
      float grove = smoothstep(.17,.83,macroWarp*.61+stone*.54+grain*.29);
      vec3 pine = mix(vec3(.046,.17,.102),vec3(.31,.49,.178),grove);
      vec3 grass = mix(vec3(.21,.354,.108),vec3(.49,.625,.253),stone);
      c=mix(pine,grass,smoothstep(.46,.76,strata+grain*.24));
      c*=.73+.48*smoothstep(.17,.78,broad.b+grain*.39);
      // Dappled canopy continues beyond the instanced pine draw distance.
      // Filter it as the crown scale falls below the pixel footprint.
      vec4 crowns=texture(relief,p.xz*.00096);
      float leaves=dot(crowns.rg-.5,vec2(.83,-.47))+.46*(crowns.a-.5);
      c*=1.+leaves*smoothstep(120.,510.,distance)*(1.-smoothstep(6.,17.,footprint));
      float cliff=smoothstep(.22,.52,slope+grain*.205);
      vec3 basalt=mix(vec3(.196,.237,.229),vec3(.49,.514,.432),stone);
      c=mix(c,basalt,max(cliff,smoothstep(295.,451.,p.y+grain*85.)));
      c=mix(vec3(.67,.59,.424),c,smoothstep(11.,23.,p.y+grain*7.));
    } else {
      float snow = smoothstep(40., 135., p.y + (stone - .5) * 76.) * (1.-smoothstep(.15,.58,slope+grain*.22));
      c = mix(vec3(.14,.238,.324), vec3(.97,.99,1.), snow);
      c = mix(c, vec3(.16,.24,.34), slope * .42);
      float crust=smoothstep(.43,.85,broad.b+grain*.52+slope*.61);
      c=mix(c,vec3(.155,.206,.269),crust*(1.-snow*.83)*.77);
      c+=vec3(-.095,-.022,.04)*snow*smoothstep(.16,.81,strata);
      emission+=vec3(.61,.83,1.)*pow(max(0.,dot(reflect(ray,surfaceNormal),normalize(vec3(-.59,.71,.38)))),32.)*.16*snow*detail;
    }
    c += (stone-.5) * .21 * detail + grain * grainContrast*1.8;
    c*=.84+.25*smoothstep(.19,.66,macroWarp+grain*.18);
    c*=1.+detail*((broad.b-.5)*.24+grain*.13);
    if(map==2 && p.x>=292. && p.x<504. && p.z< -140. && p.z> -398.) {
      vec2 delta=p.xz-vec2(292.,-222.);
      float offset=delta.y<0.?abs(length(delta)-138.):abs(delta.x-138.);
      float stripe=(1.-smoothstep(.35,1.2,offset))*.6+1.-smoothstep(.25,.9,abs(offset-11.5));
      vec3 road=mix(vec3(.215,.239,.26)+grain*.095,vec3(.92,.84,.59),stripe);
      c=mix(c,road,1.-smoothstep(14.,16.,offset+grain));
    }
    if (scorch > .005) {
      float scorchBreakup = fbm(p.xz * .13) * .36 + fbm(p.xz * .37) * .18;
      float charMask = smoothstep(.04, .56, scorch + (scorchBreakup - .22) * scorch);
      float coreMask = smoothstep(.42, .94, scorch + (scorchBreakup - .24) * .45);
      if (map == 0) {
        // Ember Canyon craters: blackened soot / charred stone + glowing hot crater centers
        vec3 soot = mix(vec3(.08,.06,.055), vec3(.15,.11,.09), scorchBreakup);
        c = mix(c, soot, charMask * .92);
        float hotCracks = pow(clamp(1. - abs(2. * fbm(p.xz * .26) - 1.), 0., 1.), 1.8);
        vec3 ember = mix(vec3(.92,.22,.04), vec3(1.,.64,.14), hotCracks);
        c = mix(c, ember * .7, coreMask * .42);
        emission += ember * coreMask * (.38 + hotCracks * .62) * (.86 + .14 * sin(clock * 3.1 + p.x * .08));
      } else if(map==2) {
        c=mix(c,vec3(.095,.078,.054),charMask);
      } else {
        // Frostline Reach craters: fractured dark ice & exposed basalt
        float fracture = pow(clamp(1. - abs(2. * fbm(p.xz * .24) - 1.), 0., 1.), 2.0);
        vec3 darkIce = mix(vec3(.13,.24,.34), vec3(.22,.36,.46), fracture);
        vec3 basalt = mix(vec3(.07,.08,.11), vec3(.13,.15,.19), scorchBreakup);
        c = mix(c, darkIce, charMask * .86);
        c = mix(c, basalt, coreMask * .88);
      }
    }
  }
  vec3 sunDir = atmo == 1 ? normalize(vec3(-.75,.32,.63)) : normalize(vec3(-.59,.71,.38));
  float light = max(0.,dot(surfaceNormal,sunDir));
  float visibility=1.;
  float cavity=0.;
  if (landmark<.5 && distance<2700.) {
    for(int i=0;i<7;i++){
      float d=16.*exp2(float(i)*.85);
      float hill=textureLod(elevation,elevUv+d*sunDir.xz/elevationSpan,0.).r*${TERRAIN_HEIGHT}.0;
      visibility=min(visibility,smoothstep(-.15,.085,(p.y+sunDir.y*d+4.-hill)/d));
      if(i==1||i==3){
        float opposite=textureLod(elevation,elevUv-d*sunDir.xz/elevationSpan,0.).r*${TERRAIN_HEIGHT}.0;
        cavity=max(cavity,smoothstep(.04,.74,(hill+opposite-2.*p.y)/d));
      }
    }
    visibility=mix(visibility,1.,smoothstep(1750.,2700.,distance));
  }
  visibility*=siteLight(p);
  // Sunlit patches between high clouds and small-scale shading on broken rock.
  float clouds=broadNoise(p.xz*.0017+vec2(clock*.005,clock*.001));
  visibility*=mix(.72,1.,smoothstep(.17,.67,clouds));
  float diffuse=visibility*light;
  vec3 bounce=vec3(.32,.374,.48)*(.81+.19*surfaceNormal.y);
  c=c*(bounce+diffuse*vec3(.89,.792,.68)) + (1.-visibility)*vec3(.026,.045,.092);
  c*=1.-cavity*.32*detail;

  if (atmo == 1) c *= vec3(1.18, .94, .86);
  else if (atmo == 3) c *= vec3(.72, .78, .84);
  vec2 shadow = (p.xz - jet.xz + (jet.y - p.y) * vec2(.18,-.12)) / vec2(11.,15.);
  float below = smoothstep(-1.,4.,jet.y-p.y);
  c *= 1. - (1.-smoothstep(.5,1.2,dot(shadow,shadow))) * .23 * below;
  float isNight = float(atmo == 2 || atmo == 4 || night > .5);
  c = mix(c,c*vec3(.51,.65,.86)+vec3(.035,.050,.079), isNight) + emission;
  if (atmo == 4) c += vec3(.02, .09, .08) * max(0., surfaceNormal.y);
  c = mix(c,sky,fog);
  color = vec4(c,1.);
}`;

const pointVertex = `#version 300 es
precision highp float;
in vec3 a;
in vec3 c;
out vec3 col;
uniform vec3 eye,right,up,front,origin;
uniform vec3 axisX,axisY,axisZ;
uniform float aspect,fov,size,screenHeight;
void main(){
  vec3 world=origin+axisX*a.x+axisY*a.y+axisZ*a.z;
  vec3 d=world-eye;
  float z=dot(d,front);
  gl_Position=vec4(dot(d,right)/(aspect*fov),dot(d,up)/fov,(z-1.)*.999,z);
  gl_PointSize=clamp(size*screenHeight/(max(z,1.)*2.*fov),1.,90.);
  if(z<1.)gl_Position=vec4(2,2,2,1);
  col=c;
}`;

const pointFragment = `#version 300 es
precision highp float;
in vec3 col;
out vec4 color;
uniform float night,tintStrength,emissive,opacity,softness,gate;
uniform vec3 tint;
void main(){
  if(gate>.5){
    color=vec4(mix(col,tint*mix(.74,1.,col.b),tintStrength)*opacity,1.);
    return;
  }
  float radius=length(gl_PointCoord*2.-1.);
  if(radius>1.) discard;
  if(opacity<1. && fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))))>=opacity) discard;
  vec3 base=mix(col,tint*(.48+col.r*.52),tintStrength);
  float glow=1.-smoothstep(.05,1.,radius);
  color=vec4(base+max(0.,softness-1.)*glow*.52,mix(1.,glow,clamp(softness,0.,1.)));
}`;

const trailVertex = `#version 300 es
precision highp float;
in vec3 a;
in float alpha;
out float vAlpha;
uniform vec3 eye,right,up,front;
uniform float aspect,fov;
void main(){
  vec3 d=a-eye;
  float z=dot(d,front);
  gl_Position=vec4(dot(d,right)/(aspect*fov),dot(d,up)/fov,(z-1.)*.999,z);
  vAlpha=alpha;
}`;

const trailFragment = `#version 300 es
precision highp float;
in float vAlpha;
out vec4 color;
uniform float night;
void main(){
  vec3 base=mix(vec3(.88,.96,1.),vec3(.56,.70,.88),night);
  color=vec4(base,clamp(vAlpha,0.,1.));
}`;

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
    // Central Volcano Refuel & Rearm Depot: glowing teal horizontal ring + vertical diamond core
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
    // A continuous gate with a light strip, beveled rim and twelve outward tabs.
    const sector = (i:number, inner:number, outer:number, z:number, shade:Vec3) => {
      const a=i*Math.PI/60, b=(i+1)*Math.PI/60;
      for(const [angle,r] of [[a,inner],[a,outer],[b,outer],[b,outer],[b,inner],[a,inner]]) {
        pts.push(Math.cos(angle)*r,Math.sin(angle)*r,z,...shade);
      }
    };
    for(let i=0;i<120;i++){
      sector(i,27.3,28.25,0,col);
      sector(i,28.25,28.57,0,[1,1,.95]);
      if(i%10<3) sector(i,28.91,29.5,0,col);
      const a=i*Math.PI/60,b=(i+1)*Math.PI/60;
      for(const [angle,z] of [[a,-.39],[a,.39],[b,.39],[b,.39],[b,-.39],[a,-.39]]){
        pts.push(Math.cos(angle)*27.3,Math.sin(angle)*27.3,z,...scale(col,.8));
      }
    }
    return new Float32Array(pts);
  }
  if (kind === 'radar') {
    // Concrete base + geodesic dome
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
    // Relay tower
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

interface BufferHandle {
  vao: WebGLVertexArrayObject;
  count: number;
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

export class Renderer {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  sky: WebGLProgram;
  terrain: WebGLProgram;
  points: WebGLProgram;
  trailProgram: WebGLProgram;
  skyPosition: number;
  terrainPosition: number;
  terrainNormal: number;
  terrainScorch: number;
  terrainOffset: number;
  pointPosition: number;
  pointColor: number;
  trailPosition: number;
  trailAlpha: number;
  skyVao: WebGLVertexArrayObject;
  trailVao: WebGLVertexArrayObject;
  patches: SurfaceHandle[];
  instances: WebGLBuffer;
  origins: Float32Array;
  models: BufferHandle[];
  jet: WebGLProgram;
  private scenery: WebGLProgram;
  private depthProgram: WebGLProgram;
  private shadowFrame: WebGLFramebuffer;
  private shadowMap: WebGLTexture;
  private relief: WebGLTexture;
  private shadowSize = 1024;
  private shadowOrigin: [number,number] = [0,0];
  private shadowKey = '';
  private regions = new Map<number, (BufferHandle & {center: Vec3; radius:number})[]>();
  private pines?: BufferHandle & {buffer:WebGLBuffer;forest:PineForest};
  structures: Map<string, BufferHandle>;
  effects: Map<string, BufferHandle>;
  locations: Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>;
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
    this.sky = createProgram(gl, skyVertex, skyFragment);
    this.terrain = createProgram(gl, surfaceVertex, surfaceFragment);
    this.points = createProgram(gl, pointVertex, pointFragment);
    this.trailProgram = createProgram(gl, trailVertex, trailFragment);

    this.scenery=createProgram(gl,sceneryVertex,sceneryFragment);
    this.depthProgram=createProgram(gl,sceneryVertex,'#version 300 es\nprecision highp float; void main() {}');
    this.shadowMap=gl.createTexture()!;
    this.shadowFrame=gl.createFramebuffer()!;
    gl.bindTexture(gl.TEXTURE_2D,this.shadowMap);
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.DEPTH_COMPONENT16,this.shadowSize,this.shadowSize);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_COMPARE_MODE,gl.COMPARE_REF_TO_TEXTURE);
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.shadowFrame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,this.shadowMap,0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.bindTexture(gl.TEXTURE_2D,null);

    // Texture units 0 and 1 are reserved for the streamed elevation and shadow maps.
    this.relief = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.relief);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, RELIEF_SIZE, RELIEF_SIZE, 0,
      gl.RGBA, gl.UNSIGNED_BYTE, reliefPixels());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);

    this.skyPosition = gl.getAttribLocation(this.sky, 'a');
    this.terrainPosition = gl.getAttribLocation(this.terrain, 'a');
    this.terrainNormal = gl.getAttribLocation(this.terrain, 'n');
    this.terrainScorch = gl.getAttribLocation(this.terrain, 'aScorch');
    this.terrainOffset = gl.getAttribLocation(this.terrain, 'tileOrigin');
    this.pointPosition = gl.getAttribLocation(this.points, 'a');
    this.pointColor = gl.getAttribLocation(this.points, 'c');
    this.trailPosition = gl.getAttribLocation(this.trailProgram, 'a');
    this.trailAlpha = gl.getAttribLocation(this.trailProgram, 'alpha');
    if (this.terrainScorch >= 0) {
      gl.vertexAttrib1f(this.terrainScorch, 0);
    }

    const quad = gl.createBuffer()!;
    this.skyVao = gl.createVertexArray()!;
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

    this.instances = gl.createBuffer()!;
    this.patches = ([1, 2, 4] as const).map(step => {
      const mesh = this.surfaceBuffer(terrainPatch(step));
      gl.bindVertexArray(mesh.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
      gl.enableVertexAttribArray(this.terrainOffset);
      gl.vertexAttribPointer(this.terrainOffset, 2, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(this.terrainOffset, 1);
      gl.bindVertexArray(null);
      return mesh;
    });

    this.origins = new Float32Array((Math.ceil(mapRadius / patchSize) * 2 + 3) ** 2 * 2);
    this.jet = createProgram(gl, jetVertex, jetFragment);
    this.models = planes.map((_, index) => {
      const data = airframe(index);
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      for (const [slot, width, offset] of [[0, 3, 0], [1, 3, 12], [2, 1, 24]]) {
        gl.enableVertexAttribArray(slot);
        gl.vertexAttribPointer(slot, width, gl.FLOAT, false, 28, offset);
      }
      gl.bindVertexArray(null);
      return { vao, count: data.length / 7 };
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

    this.locations = new Map();
    this.elevations = new Map();
    this.landmarkGpuChunks = new Map();
    this.trailBuffer = gl.createBuffer()!;
    this.trailData = new Float32Array(64 * 2 * 4);
    this.trailVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.trailVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trailBuffer);
    gl.enableVertexAttribArray(this.trailPosition);
    gl.vertexAttribPointer(this.trailPosition, 3, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(this.trailAlpha);
    gl.vertexAttribPointer(this.trailAlpha, 1, gl.FLOAT, false, 16, 12);
    gl.bindVertexArray(null);
  }

  buffer(data: Float32Array): BufferHandle {
    const gl = this.gl;
    const buffer = gl.createBuffer()!;
    const vao = gl.createVertexArray()!;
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
    let map = this.locations.get(prog);
    if (!map) {
      map = new Map();
      this.locations.set(prog, map);
    }
    if (!map.has(name)) map.set(name, gl.getUniformLocation(prog, name));
    const location = map.get(name);
    if (!location) return;
    if (Array.isArray(value)) {
      if (value.length === 2) gl.uniform2fv(location, value);
      else gl.uniform3fv(location, value);
    } else if (name === 'relief' || name === 'map' || name === 'atmo' || name === 'shadeMap' || name === 'pine' || name === 'shadowPass') gl.uniform1i(location, value);
    else gl.uniform1f(location, value);
  }

  setup(prog: WebGLProgram, camera: CameraState, state: RenderState, time: number): void {
    this.gl.useProgram(prog);
    const { eye, right, up, front, fov } = camera;
    const atmo = atmosphereIndex(state.atmosphere, state.night);
    const isNight = atmo === 2 || atmo === 4 || state.night ? 1 : 0;
    const values: Record<string, number | Vec3> = {
      eye,
      right,
      up,
      front,
      fov,
      aspect: this.canvas.width / this.canvas.height,
      night: isNight,
      atmo,
      clock: time,
      map: state.map,
      screenHeight: this.canvas.height,
      relief: 2,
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
    const m = map;
    const chunks = getLandmarkChunks(m);
    const cached = this.landmarkGpuChunks.get(m);
    if (cached?.source === chunks) return cached.handles;
    const gpuMap = cached?.handles ?? new Map<string, LandmarkChunkGpu>();
    this.landmarkGpuChunks.set(m, { source: chunks, handles: gpuMap });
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

  private sceneryBuffers(map:number) {
    const gl=this.gl;
    let batches=this.regions.get(map);
    if(batches)return batches;
    batches=[];
    for(const site of sites[map]) {
      const vertices=buildSite(site);
      if(!vertices.length) continue;
      const vao=gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0,3,gl.FLOAT,false,16,0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1,4,gl.UNSIGNED_BYTE,true,16,12);
      const center:Vec3=[site.x,site.y+site.rise*.3,site.z];
      const radius=site.kind==='bridge'?site.span/2+90:site.kind==='ruin'?285:225;
      batches.push({vao,count:vertices.length/4,center,radius});
    }
    gl.bindVertexArray(null);
    this.regions.set(map,batches);
    return batches;
  }

  private drawArchitecture(camera:CameraState,state:RenderState,time:number,depth:boolean) {
    const gl=this.gl;
    const program=depth ? this.depthProgram:this.scenery;
    this.setup(program,camera,state,time);
    this.uniform(program,'shadowOrigin',this.shadowOrigin);
    this.uniform(program,'shadowPass',Number(depth));
    this.uniform(program,'pine',0);
    if(!depth)this.uniform(program,'shadeMap',1);
    for(const batch of this.sceneryBuffers(state.map)) {
      if(!depth&&!visibleBounds(batch.center,batch.radius,camera,this.canvas.width/this.canvas.height,mapRadius))continue;
      gl.bindVertexArray(batch.vao);
      gl.drawArrays(gl.TRIANGLES,0,batch.count);
    }
    if(state.map===2 && this.pines) {
      this.uniform(program,'pine',1);
      this.uniform(program,'reach',this.canvas.width<=900 ? 1152 : 1728);
      gl.bindVertexArray(this.pines.vao);
      gl.drawElementsInstanced(gl.TRIANGLES,this.pines.count,gl.UNSIGNED_SHORT,0,this.pines.forest.count);
    }
    gl.bindVertexArray(null);
  }

  // A depth-only pass runs when changing regions, sun angle or forest tiles,
  // never for individual moving aircraft.
  private updateShadows(camera:CameraState,state:RenderState,time:number,elev:ElevationView) {
    const gl=this.gl;
    const x=state.map===2?Math.round(camera.eye[0]/256)*256:0;
    const z=state.map===2?Math.round(camera.eye[2]/256)*256:0;
    const key=[state.map,state.atmosphere==='golden',x,z].join('/');
    let dirty=this.shadowKey!==key;
    if(state.map===2) {
      if(!this.pines) {
        const vao=gl.createVertexArray()!,buffer=gl.createBuffer()!,{vertices,indices}=pineMesh();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0,3,gl.FLOAT,false,12,0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2,4,gl.FLOAT,false,16,0);
        gl.vertexAttribDivisor(2,1);
        gl.bindVertexArray(null);
        this.pines={vao,buffer,count:indices.length,forest:new PineForest()};
      }
      const {forest,buffer}=this.pines;
      if(forest.update(x,z,this.canvas.width<=900,elev)) {
        gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        gl.bufferData(gl.ARRAY_BUFFER,forest.instances.subarray(0,forest.count*4),gl.DYNAMIC_DRAW);
        dirty=true;
      }
    }
    if(dirty) {
      this.shadowKey=key;
      this.shadowOrigin=[x,z];
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.shadowFrame);
      gl.viewport(0,0,this.shadowSize,this.shadowSize);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      this.drawArchitecture(camera,state,time,true);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.viewport(0,0,this.canvas.width,this.canvas.height);
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D,this.shadowMap);
    gl.activeTexture(gl.TEXTURE0);
  }

  prepare(map: number, eyeX = 0, eyeZ = 0): void {
    this.elevationTexture(map, eyeX, eyeZ);
    if (map !== 2) this.syncLandmarkChunks(map);
    this.sceneryBuffers(map);
  }

  drawSurfaces(
    camera: CameraState,
    state: RenderState,
    time: number,
    objects: RenderObject[],
    aspect: number
  ): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    const elev = this.elevationTexture(state.map, camera.eye[0], camera.eye[2]);
    this.updateShadows(camera,state,time,elev);
    this.setup(this.terrain,camera,state,time);
    this.uniform(this.terrain,'shadowOrigin',this.shadowOrigin);
    this.uniform(this.terrain,'shadeMap',1);
    gl.bindTexture(gl.TEXTURE_2D, elev.texture);
    this.uniform(this.terrain, 'elevationOrigin', [elev.originX, elev.originZ]);
    this.uniform(this.terrain, 'elevationSpan', ELEVATION_SPAN);
    this.uniform(this.terrain, 'elevationTexel', ELEVATION_STEP);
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
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, this.origins.subarray(0, patches.length * 2), gl.STREAM_DRAW);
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
    const pixelScale = state.showroom
      ? Math.min(devicePixelRatio, 2400 / innerWidth, 1800 / innerHeight)
      : Math.min(devicePixelRatio, target / innerWidth, (target * 0.85) / innerHeight);
    const width = Math.max(1, Math.round(innerWidth * pixelScale));
    const height = Math.max(1, Math.round(innerHeight * pixelScale));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (state.showroom) {
      this.drawJets(camera, state, time, objects);
      return;
    }
    this.drawSurfaces(camera, state, time, objects, width / height);
    this.drawArchitecture(camera,state,time,false);
    this.drawJets(camera, state, time, objects);
    // Draw the sky at the far depth after opaque geometry so early depth
    // testing can skip cloud and ridgeline shading on covered pixels.
    gl.depthMask(false);
    this.setup(this.sky, camera, state, time);
    gl.bindVertexArray(this.skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.depthMask(true);
    this.setup(this.points, camera, state, time);
    for (const object of objects) if (object.kind && this.structures.has(object.kind)) this.draw(object);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    for (const object of objects) if (object.kind && this.effects.has(object.kind)) this.draw(object);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    if (trails.length > 0) {
      this.setup(this.trailProgram, camera, state, time);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.bindVertexArray(this.trailVao);
      for (const trail of trails) this.drawTrail(trail.samples, time, trail.opacity ?? 1);
      gl.bindVertexArray(null);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
  }

  drawTrail(trail: TrailSample[], time: number, opacity: number): void {
    if (trail.length < 2) return;
    const gl = this.gl;
    const maxSamples = Math.floor(this.trailData.length / 8);
    const start = Math.max(0, trail.length - maxSamples);
    const count = trail.length - start;
    let offset = 0;
    for (const wing of ['left', 'right'] as const) {
      for (let i = start; i < trail.length; i++) {
        const point = trail[i];
        const age = Math.max(0, time - point.time);
        const fade = clamp(1 - age / TRAIL_MAX_AGE, 0, 1);
        const alpha = fade * fade * 0.72 * opacity;
        const w = point[wing];
        this.trailData[offset++] = w[0];
        this.trailData[offset++] = w[1];
        this.trailData[offset++] = w[2];
        this.trailData[offset++] = alpha;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trailBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.trailData.subarray(0, offset), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.LINE_STRIP, 0, count);
    gl.drawArrays(gl.LINE_STRIP, count, count);
  }

  private drawJets(camera: CameraState, state: RenderState, time: number, objects: RenderObject[]) {
    const { gl, jet } = this;
    this.setup(jet, camera, state, time);
    const studio = Boolean(state.showroom);
    const portrait = innerWidth < 720 && innerHeight > innerWidth;
    this.uniform(jet, 'studio', Number(studio));
    if (studio) this.uniform(jet, 'night', hangarDusk(time) * .78);
    // Shift the pivot slightly as the long nose swings across the frame.
    const drift = Math.min(0, camera.front[0]) * .105;
    this.uniform(jet, 'offset', !studio ? [0, 0] : portrait ? [.055 + drift, .15] : [.335 + drift, .135]);
    this.uniform(jet, 'lightDir', studio ? [-.41,.65,-.79] :
      state.atmosphere === 'golden' ? [-.75,.32,.63] : [-.59,.71,.38]);
    for (const obj of objects) {
      if (obj.kind) continue;
      const spec = planes[obj.type ?? 0] ?? planes[0];
      const {front,rolledRight,rolledUp} = aircraftBasis(obj.yaw ?? 0, obj.pitch ?? 0, obj.roll ?? 0);
      const size = spec.size * (obj.scale ?? 1);
      this.uniform(jet, 'origin', obj.pos);
      this.uniform(jet, 'axisX', scale(rolledRight, size));
      this.uniform(jet, 'axisY', scale(rolledUp, size));
      this.uniform(jet, 'axisZ', scale(front, size));
      const finish = obj.livery ? finishFor(spec,obj.livery) : spec;
      this.uniform(jet, 'paint', finish.color);
      this.uniform(jet, 'accent', obj.tint ?? finish.accent);
      const wing = AIRCRAFT_WING_GEOMETRY[spec.id];
      this.uniform(jet, 'span', wing.span);
      this.uniform(jet, 'leading', [wing.leadingBase, wing.leadingSlope]);
      this.uniform(jet, 'trailing', [wing.trailingBase, wing.trailingSlope]);
      this.uniform(jet, 'engine', [engineOffset[spec.id], engineRadius[spec.id]]);
      this.uniform(jet, 'boost', obj.boost ?? 0);
      this.uniform(jet, 'opacity', obj.opacity ?? 1);
      this.uniform(jet, 'cloaked', Number(Boolean(obj.cloaked)));
      const model = this.models[spec.id];
      gl.bindVertexArray(model.vao);
      gl.drawArrays(gl.TRIANGLES, 0, model.count);
    }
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

    const triangles = object.kind === 'ring' || object.kind === 'rearm' ||
      object.kind === 'pilot' || object.kind === 'parachute';
    const pointSize = object.size ?? (structure ? 3.4 : 3);
    const values: Record<string, number | Vec3> = {
      origin: object.pos,
      axisX: scale(rolledRight, modelScale),
      axisY: scale(rolledUp, modelScale),
      axisZ: scale(front, modelScale),
      size: pointSize,
      emissive: 1,
      softness: effect && (object.kind === 'smoke' || object.kind === 'debris') ? 1 : effect ? 2 : 0,
      tintStrength: Number(Boolean(object.tint)),
      tint: object.tint ?? [0, 0, 0],
      gate: Number(triangles),
      opacity: object.opacity ?? (triangles && pointSize < 3 ? .87 : 1),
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
