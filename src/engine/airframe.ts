import { AIRCRAFT_WING_GEOMETRY, WING_Y_OFFSET, cross, norm, sub } from './world';
import type { Vec3 } from './types';

// Local coordinates are shared with the contrail anchors. Each vertex has a
// position, a smooth or face normal, and a material index for the paint shader.
enum Finish {
  Skin,
  Graphite,
  Glass,
  Intake,
  Flange,
  Hot,
  Wing,
  Fin,
  Trim,
  Light,
  Exhaust,
  Plume,
  Tail,
}
type Station = [z: number, width: number, height: number, centerY: number];

export function airframe(type: number) {
  const vertices: number[] = [];
  const { span, leadingBase, leadingSlope, trailingBase, trailingSlope } = AIRCRAFT_WING_GEOMETRY[type];
  const delta = type === 1;
  const stealth = type === 3;
  const engines = [1.01, 0, 2.22, 2.02, 3.75][type];
  const bodyWidth = [1.21, 1.64, 1.6, 1.96, 1.46][type];
  const put = (v: Vec3, n: Vec3, m: Finish) => vertices.push(...v, ...n, m);
  function quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, m: Finish) {
    const n = norm(cross(sub(b, a), sub(c, a)));
    for (const v of [a, b, c, a, c, d]) put(v, n, m);
  }

  // Loft elliptical cross sections with smooth normals along the circumference.
  function loft(x: number, rows: Station[], material: Finish, segments = 36) {
    for (let j = 1; j < rows.length; j++) {
      const row = rows[j - 1],
        next = rows[j];
      function ring(k: number, station: Station) {
        const [z, w, h, y] = station;
        const angle = (k * Math.PI * 2) / segments;
        const u = Math.cos(angle),
          v = Math.sin(angle);
        const nx = u / w,
          ny = v / h;
        const nz =
          -(nx * u * (next[1] - row[1]) + ny * (v * (next[2] - row[2]) + next[3] - row[3])) /
          (next[0] - row[0]);
        put([x + u * w, y + h * v, z], norm([nx, ny, nz]), material);
      }
      for (let i = 0; i < segments; i++) {
        ring(i, row);
        ring(i + 1, row);
        ring(i, next);
        ring(i + 1, row);
        ring(i + 1, next);
        ring(i, next);
      }
    }
  }
  // Tapered airfoil with a bevel along the leading and trailing edges.
  function foil(
    root: number,
    tip: number,
    top: number,
    bottom: number,
    front: number,
    back: number,
    thick: number,
    map: (s: number, t: number, z: number) => Vec3,
    m: Finish
  ) {
    function rib(x: number, a: number, b: number, w: number) {
      const chord = a - b;
      return [
        [0, 0],
        [0.06, 0.72],
        [0.28, 1],
        [0.75, 0.56],
        [1, 0.06],
        [1, -0.08],
        [0.62, -0.55],
        [0.22, -0.75],
        [0.04, -0.49],
      ].map(([f, h]) => map(x, w * h, a - f * chord));
    }
    const r = rib(root, top, bottom, thick),
      t = rib(tip, front, back, thick * 0.28);
    for (let i = 0; i < r.length; i++) {
      const k = (i + 1) % r.length;
      quad(r[i], t[i], t[k], r[k], m);
      quad(t[i], t[k], map(tip, 0, back + 0.35 * (front - back)), t[i], m);
    }
  }
  const w = bodyWidth;
  loft(
    0,
    [
      [-10, 0.34, 0.37, 0.08],
      [-8, 0.89 * w, 0.74, 0.08],
      [-4, 1.08 * w, 1.09, 0.06],
      [0, 1.17 * w, 1.24, 0],
      [3, 1.04 * w, 1.21, 0],
      [5, 1.15, 1.12, 0.04],
      [7, 1.02, 0.98, 0.02],
      [9, 0.88, 0.83, -0.04],
      [10.8, 0.71, 0.7, -0.15],
      [12.4, 0.44, 0.44, -0.27],
      [14.15, 0.026, 0.028, -0.44],
    ],
    Finish.Skin,
    52
  );
  loft(
    0,
    [
      [13.96, 0.055, 0.053, -0.425],
      [15, 0.012, 0.013, -0.48],
    ],
    Finish.Flange,
    12
  );
  loft(
    0,
    [
      [-7, 0.14, 0.09, 0.81],
      [-3, 0.48, 0.35, 1.08],
      [1, 0.74, 0.39, 1.16],
      [4.4, 0.96, 0.52, 1],
    ],
    Finish.Skin
  );
  loft(
    0,
    [
      [1.7, 0.44, 0.29, 1.16],
      [3.2, 0.88, 0.78, 1.1],
      [4.8, 0.97, 1.12, 1.04],
      [6.2, 0.9, 1.15, 0.95],
      [7.1, 0.8, 0.96, 0.91],
      [8.5, 0.56, 0.38, 0.82],
      [9, 0.17, 0.05, 0.77],
    ],
    Finish.Glass,
    48
  );

  for (const side of [-1, 1]) {
    const x = side * engines;
    const wing = (s: number, t: number, z: number): Vec3 => [s * side, WING_Y_OFFSET + t, z];
    foil(
      0.64,
      span,
      leadingBase + leadingSlope * 0.64,
      trailingBase + trailingSlope * 0.64,
      leadingBase + leadingSlope * span,
      trailingBase + trailingSlope * span,
      0.38,
      wing,
      Finish.Wing
    );
    foil(
      0.77,
      delta ? 3.8 : Math.max(2.65, engines + 1.1),
      6.25,
      -5.4,
      delta ? 1.2 : 0.1,
      -4.95,
      0.24,
      (s, t, z) => [s * side, 0.18 + t, z],
      Finish.Skin
    );
    if (!delta && !stealth) {
      foil(
        0.6,
        span * 0.56,
        -5.3,
        -10.33,
        -8.67,
        -10.75,
        0.22,
        (s, t, z) => [s * side, -0.17 + t - 0.063 * s, z],
        Finish.Tail
      );
    }
    const cant = [0, 0, 0.16, 0.85, 0.32][type];
    if (side === 1 || type >= 2) {
      foil(
        0.29,
        type < 2 ? 5.1 : 4.38,
        -2.1,
        -9.94,
        -7.42,
        -9.67,
        0.21,
        (s, t, z) => [(s * cant + t + (type >= 2 ? engines : 0)) * side, s, z],
        Finish.Fin
      );
    }
    const tx = span * side,
      tz = trailingBase + trailingSlope * span;
    loft(
      tx,
      [
        [tz - 0.29, 0.06, 0.06, -0.26],
        [tz, 0.15, 0.15, -0.26],
        [tz + 2.37, 0.146, 0.15, -0.26],
        [tz + 3.32, 0.018, 0.02, -0.26],
      ],
      Finish.Graphite,
      12
    );
    loft(
      tx,
      [
        [tz + 0.29, 0.156, 0.16, -0.26],
        [tz + 0.59, 0.156, 0.16, -0.26],
      ],
      Finish.Light,
      12
    );
    // Shoulder inlets and engine housings
    const r = delta ? 1.18 : type === 0 ? 0.85 : 1.02;
    const y = -0.37;
    const intakeX = side * Math.max(engines, delta ? 1.32 : 1.14);
    loft(
      intakeX,
      [
        [-7, 0.71, 0.66, y],
        [-3, r + 0.13, 0.97, y],
        [0.82, r + 0.14, 0.96, y],
        [2.5, r, 0.78, y],
      ],
      Finish.Skin,
      24
    );
    loft(
      intakeX,
      [
        [2.48, r + 0.01, 0.79, y],
        [2.66, r - 0.05, 0.74, y],
        [2.7, r - 0.15, 0.65, y],
      ],
      Finish.Flange,
      24
    );
    loft(
      intakeX,
      [
        [2.695, r - 0.15, 0.65, y],
        [2.61, 0.001, 0.001, y],
      ],
      Finish.Intake,
      24
    );
    if (delta && side < 0) continue;
    loft(
      x,
      [
        [-9.35, r, r, y],
        [-7.35, r + 0.1, r + 0.1, y],
        [-3, r + 0.12, r + 0.19, y],
        [0.8, r, r * 0.95, y],
      ],
      Finish.Skin
    );
    loft(
      x,
      [
        [-10.85, r * 0.83, r * 0.83, y],
        [-9.57, r * 1.03, r * 1.03, y],
        [-9.42, r, r, y],
        [-8.6, r * 1.06, r * 1.06, y],
      ],
      Finish.Exhaust
    );
    loft(
      x,
      [
        [-10.86, r * 0.83, r * 0.83, y],
        [-10.8, r * 0.71, r * 0.71, y],
        [-10.27, r * 0.64, r * 0.64, y],
      ],
      Finish.Graphite
    );
    loft(
      x,
      [
        [-10.56, r * 0.68, r * 0.68, y],
        [-10.39, 0.001, 0.001, y],
      ],
      Finish.Hot
    );
    loft(
      x,
      [
        [-16, 0.004, 0.004, y],
        [-12.1, r * 0.62, r * 0.62, y],
        [-10.8, r * 0.72, r * 0.72, y],
      ],
      Finish.Plume
    );
  }
  return new Float32Array(vertices);
}

export const jetVertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 a;
layout(location=1) in vec3 n;
layout(location=2) in float finish;
out vec3 normal, local, viewDir;
flat out float material;
uniform vec3 eye,right,up,front,origin,axisX,axisY,axisZ;
uniform float aspect,fov,boost;
uniform vec2 offset;
void main(){
  mat3 basis=mat3(axisX,axisY,axisZ);
  local=a;
  vec3 p=a;
  if(finish==11.) p.z=-10.8+(p.z+10.8)*boost;
  vec3 d=origin+basis*p-eye;
  float z=dot(d,front);
  gl_Position=vec4(dot(d,right)/(aspect*fov),dot(d,up)/fov,(z-1.)*.999,z);
  gl_Position.xy+=offset*z;
  viewDir=-d;
  normal=basis*n;
  material=finish;
}`;

export const jetFragment = `#version 300 es
precision highp float;
in vec3 normal,local,viewDir;
flat in float material;
out vec4 color;
uniform vec3 paint,accent,lightDir;
uniform float span,night,boost,clock,opacity,studio,cloaked;
uniform int atmo;
float noise(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
float seam(float x,float w) {
  float aa=max(.0001,fwidth(x));
  return 1.-smoothstep(w-aa*.4,w+aa*.85,abs(x));
}
void main(){
  if(opacity<1. && noise(floor(gl_FragCoord.xy))>=opacity)discard;
  vec3 V=normalize(viewDir),N=normalize(normal);
  if(dot(V,N)<0.) N=-N;
  vec3 R=reflect(-V,N);
  vec3 P=local;
  float x=abs(P.x),y=P.y,z=P.z;
  int m=int(material+.5);
  vec3 dark=vec3(.075,.104,.15), albedo=paint;
  float gloss=.27;
  vec2 uv=vec2(z,x+1.4*y);
  float panel=0.;
  if(m==0){
    if(z>10.76 || (z>6.&& y>.81-(z-7.)*.17)) albedo=dark*1.5;
    panel=max(seam(fract(z*.54+.21)-.5,.006),seam(y+.54,.014));
    if(z>3.2 && z<8.9 && y>.54 && y<.67)albedo=accent;
    if(z>1.8 && z<5. && y>.04 && y<.34){
      float stripe=z-y*.7;
      if(stripe>2.65 && stripe<4.25) albedo=dark;
      if(stripe>2.31 && stripe<2.53) albedo=accent;
    }
    if(z>-.7 && z<1.12 && x>1.45 && y>-.21 && y<.11)
      panel+=.92*step(.42,fract((z+y*.55)*7.));
  }
  if(m==6||m==12){
    uv=vec2(x,z);
    float edge=x/span;
    float stripe=edge+.025*z;
    if(m==6){
      if(edge>.89 || (stripe>.51 && stripe<.55)) albedo=dark;
      if(edge>.937 || (stripe>.56 && stripe<.633)) albedo=accent;
      if(edge<.38)albedo*=.8;
    }else if(x>span*.465) albedo=accent;
    panel=max(seam(fract(x*.43)-.5,.008),seam(fract((z+x*.22)*.58)-.5,.009));
  }
  if(m==7){
    uv=vec2(z,y);
    albedo=dark*1.14;
    if(y>3.6+.16*(z+9.))albedo=accent;
    if(y>4.24+.16*(z+9.))albedo=dark;
    float chevron=y-.44*abs(z+7.93);
    if(abs(z+7.93)<1.11 && (abs(chevron-2.52)<.15||abs(chevron-2.05)<.12))albedo=vec3(.95);
    panel=seam(z+9.,.018);
  }
  if(m==1) albedo=dark;
  if(m==3)albedo=vec3(.013,.019,.028);
  if(m==4)albedo=vec3(.33,.4,.46);
  if(m==10){
    albedo=mix(vec3(.13,.17,.21),vec3(.41,.43,.46),smoothstep(-10.9,-9.,z));
    albedo*=.62+.36*smoothstep(.05,.21,fract(P.x*4.2+y*3.));
    gloss=.68;
  }
  float grain=noise(floor(uv*90.))-.5;
  float patina=noise(floor(uv*vec2(.54,1.5)))-.5;
  albedo*=1.+.055*grain+.08*patina-.43*panel;
  vec3 L=normalize(lightDir);
  float fres=pow(1.-max(0.,dot(N,V)),3.);
  float spec=max(0.,dot(R,L));
  float day=1.-night*.63;
  vec3 sun=atmo==1||studio>.5?vec3(1.26,.91,.62):vec3(1.01,.99,.94);
  if(studio>.5) sun=mix(sun,vec3(.49,.81,1.3),night);
  vec3 ambient=mix(vec3(.23,.285,.375),vec3(.77,.89,1.04),clamp(N.y*.65+.4,0.,1.));
  vec3 lit=albedo*(ambient+sun*max(0.,dot(N,L))*.78);
  lit+=gloss*(sun*(pow(spec,22.)*.62+pow(spec,126.)*2.3)+fres*vec3(.6,.81,1.));
  lit+=smoothstep(.91,1.,dot(-V,L))*fres*sun;
  if(m==2){
    float reflection=smoothstep(-.07,.32,R.y);
    lit=mix(vec3(.02,.05,.083),mix(vec3(.79,.61,.39),vec3(.048,.14,.27),smoothstep(.2,.94,R.y)),reflection);
    lit+=sun*(pow(spec,85.)*2.1+.1*pow(spec,5.))+fres*.35;
    if(abs(z-6.91+.31*(y-1.))<.076 || abs(z-3.5)<.095 || y<1.19)lit=dark;
  }
  // Contact shade at the wing roots, spine, and tail.
  if(m==6||m==12)lit*=.62+.38*smoothstep(1.65,4.3,x);
  if(m==0)lit*=1.-.29*smoothstep(1.,2.,x)*(1.-smoothstep(.15,.86,abs(y)));
  if(m==0||m==6||m==12)lit*=.89;
  lit*=day;
  if(m==9)lit=P.x<0.?vec3(1.,.08,.02):vec3(.08,1.,.68);
  if(m==5)lit=vec3(1.,.37,.07)*(.65+boost*1.6+.08*sin(clock*48.));
  if(m==11) {
    if(boost<.09)discard;
    float a=smoothstep(-16.,-10.7,z);
    lit=mix(vec3(.22,.39,1.),vec3(1.,.49,.09),a)+pow(a,4.)*.72;
    if(noise(gl_FragCoord.xy+clock)>a*(.76+.21*sin(z*6.+clock*26.))*boost)discard;
  }
  if (boost>1.1 && (m==11 || m==5)) lit=vec3(.12,.83,1.) + vec3(.68,.25,.14)*smoothstep(-16.,-10.7,z);
  if (cloaked>.5) lit=mix(lit, vec3(.74,.44,1.),.58);
  color=vec4(lit,1.);
}`;
