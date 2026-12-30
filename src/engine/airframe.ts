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
  Nacelle,
  Cowl,
  Spine,
  Shoulder,
}
type Station = [z: number, width: number, height: number, centerY: number];

// The shader and geometry share the centers and radii of the exhausts.
export const engineOffset = [1.01, 0, 2.22, 2.02, 3.75];
export const engineRadius = [.85, 1.18, 1.02, 1.02, 1.02];

export function airframe(type: number) {
  const vertices: number[] = [];
  const { span, leadingBase, leadingSlope, trailingBase, trailingSlope } = AIRCRAFT_WING_GEOMETRY[type];
  const delta = type === 1;
  const stealth = type === 3;
  const engines = engineOffset[type];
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
        // Share the tangent across curved skin and canopy sections, retaining sharp metal lips.
        const smooth = material === Finish.Skin || material === Finish.Glass || material === Finish.Nacelle;
        const index = station === row ? j - 1 : j;
        const a = smooth ? rows[Math.max(0, index - 1)] : row;
        const b = smooth ? rows[Math.min(rows.length - 1, index + 1)] : next;
        const nz = -(nx * u * (b[1] - a[1]) + ny * (v * (b[2] - a[2]) + b[3] - a[3])) /
          (b[0] - a[0]);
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
    Finish.Spine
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
      Finish.Shoulder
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
    const r = engineRadius[type];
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
      Finish.Cowl,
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
      Finish.Nacelle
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
uniform vec2 leading,trailing,engine;
uniform int atmo,map;
float noise(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
// Signed distances in local coordinates. Filter the seam before it gets
// smaller than a pixel so surface markings don't sparkle during a bank.
float joint(float d,float w){
  float pixel=max(.0001,fwidth(d));
  return (1.-smoothstep(w-.48*pixel,w+.58*pixel,abs(d)))*min(1.,2.5*w/pixel+.16);
}
float groove(float d,float pitch,float w){
  float pixel=max(.0001,fwidth(d));
  float r=abs(fract(d/pitch+.5)-.5)*pitch;
  return (1.-smoothstep(w-.45*pixel,w+.6*pixel,r))*
    min(1.,2.5*w/pixel+.11)*(1.-smoothstep(.24,.65,pixel/pitch));
}
float hatch(vec2 p,vec2 size){
  vec2 q=abs(p)-size+.07;
  return length(max(q,0.))+min(max(q.x,q.y),0.)-.07;
}
void main(){
  if(opacity<1. && noise(floor(gl_FragCoord.xy))>=opacity)discard;
  vec3 V=normalize(viewDir),N=normalize(normal);
  if(dot(V,N)<0.) N=-N;
  vec3 R=reflect(-V,N);
  vec3 P=local;
  float x=abs(P.x),y=P.y,z=P.z;
  int m=int(material+.5);
  vec3 dark=vec3(.058,.083,.127), albedo=paint;
  vec3 metal=vec3(.34,.375,.412);
  float gloss=.26, panel=0.,trim=0.,occlusion=1.;
  float pixel=length(fwidth(P));
  float closeUp=1.-smoothstep(.055,.32,pixel);
  vec2 uv=vec2(z,x+1.4*y);
  vec2 radial=vec2(x-engine.x,y+.37)/engine.y;
  if(m==0 || m==14 || m==15 || m==16){
    if(z>10.76 || (z>6.&& y>.81-(z-7.)*.17)) albedo=dark*1.55;
    panel=max(groove(z-.22,1.84,.016),joint(y+.54,.019));
    panel=max(panel,max(joint(z-10.76,.038),joint(z-8.95,.018)));
    float belt=y-.38+.022*z;
    panel=max(panel,joint(belt,.018));
    if(z>3.2 && z<8.9 && y>.54 && y<.67)albedo=accent;
    if(z>1.8 && z<5. && y>.04 && y<.34){
      float stripe=z-y*.7;
      if(stripe>2.65 && stripe<4.25) albedo=dark;
      if(stripe>2.31 && stripe<2.53) albedo=accent;
    }
    if(m==14){
      float vent=hatch(vec2(z+y*.42-.24,y+.22),vec2(.72,.245));
      albedo=mix(albedo,dark,(1.-smoothstep(-.03,.02,vent))*(.58+.36*groove(z+y*.42,.18,.057)));
      panel=max(panel,max(joint(vent,.031),joint(z-2.3,.049)));
    }
    if(m==15){
      float bay=hatch(vec2(x,z+.82),vec2(.41,1.39));
      panel=max(joint(bay,.032),max(joint(x-.51-.055*z,.034),groove(z-.65,2.26,.025)));
      albedo*=mix(.79,.94,smoothstep(-.01,.04,bay));
      trim=joint(x-.57-.055*z,.018);
    }
    if(m==16)panel=max(panel,joint(x+.33*z-2.21,.046));
    if(m==0){
      float access=hatch(vec2(z-7.3,y-.01),vec2(.62,.285));
      panel=max(panel,max(joint(access,.022),joint(x+.075*z-.91,.025)));
      trim=max(joint(access-.05,.013),joint(z-10.68,.015));
      panel=max(panel,closeUp*groove(z,.15,.019)*joint(belt-.073,.021));
      vec2 logo=vec2(z-5.19,y-.21);
      float warning=max(abs(logo.x)*.84-logo.y-.09,logo.y-.14);
      if(z>4.8 && z<5.6 && warning<0.)albedo=warning>-.042?vec3(.94,.48,.08):dark;
      occlusion*=1.-.39*smoothstep(1.,2.,x)*(1.-smoothstep(.1,.92,abs(y)));
    }
  } else if(m==6 || m==12){
    uv=vec2(x,z);
    float edge=x/span;
    float stripe=edge+.025*z;
    float stripeAA=max(.0001,.55*fwidth(stripe));
    float tipAA=max(.0001,.55*fwidth(edge));
    float front=leading.x+x*leading.y, rear=trailing.x+x*trailing.y;
    if(m==6){
      float band=1.-smoothstep(.02-stripeAA,.02+stripeAA,abs(stripe-.53));
      albedo=mix(albedo,dark,max(smoothstep(.89-tipAA,.89+tipAA,edge),band));
      float flash=1.-smoothstep(.0365-stripeAA,.0365+stripeAA,abs(stripe-.5965));
      albedo=mix(albedo,accent,max(smoothstep(.937-tipAA,.937+tipAA,edge),flash));
    }else{
      front=mix(-5.3,-8.67,(x-.6)/(span*.56-.6));
      rear=mix(-10.33,-10.75,(x-.6)/(span*.56-.6));
      if(edge>.465) albedo=accent;
    }
    float chord=max(.1,front-rear);
    float flap=z-rear-min(chord*.245,1.55);
    float slat=front-z-min(chord*.135,.75);
    float split=x-(m==6?span*.626:span*.37);
    float rib=groove(x-.6,2.15,.018);
    // Slats, flap hinges and aileron breaks follow each model's actual sweep.
    panel=max(joint(flap,.05),joint(slat,.031));
    panel=max(panel,joint(split,flap<.02?.05:.018));
    panel=max(panel,rib*.73);
    panel=max(panel,max(joint(front-z-.09,.022),joint(z-rear-.075,.026)));
    panel=max(panel,.67*joint(z-(rear+chord*.55),.016));
    trim=max(joint(flap-.083,.024),joint(slat-.068,.018));
    float hatchLine=length(vec2(x-span*.451,(z-rear-chord*.47)*.82))-.29;
    panel=max(panel,joint(hatchLine,.027));
    panel=max(panel,closeUp*groove(x,.167,.025)*joint(flap-.19,.023));
    if(flap<0.)albedo*=split<0.?.8:.9;
    if(slat<0.)albedo=mix(albedo,metal,.26);
    occlusion*=.52+.48*smoothstep(1.,engine.x+2.46,x);
  } else if(m==7){
    uv=vec2(z,y);
    albedo=dark*1.32;
    float cap=y-.16*(z+9.);
    if(cap>3.6)albedo=accent;
    if(cap>4.24)albedo=dark;
    float rudder=z+8.47+y*.177;
    if(rudder<0.)albedo*=.66;
    panel=max(joint(rudder,.043),max(joint(cap-3.55,.03),joint(y-.86,.049)));
    trim=max(joint(rudder-.066,.014),joint(y-.96,.025));
    float chevron=y-.44*abs(z+7.93);
    if(abs(z+7.93)<1.11 && (abs(chevron-2.52)<.15||abs(chevron-2.05)<.12))albedo=vec3(.91,.95,.99);
    occlusion*=.65+.35*smoothstep(.3,1.45,y);
  } else if(m==13){
    uv=vec2(z,radial.x);
    float side=radial.x;
    float hatchLine=hatch(vec2(side,z+6.25),vec2(.49,1.));
    panel=max(groove(z+.24,1.72,.019),max(joint(side-.62,.027),joint(side+.56,.035)));
    panel=max(panel,joint(hatchLine,.029));
    if(abs(side)<.36 && z< -5.81 && z> -6.96) {
      albedo*=.82;
      panel=max(panel,groove(z,.22,.064));
    }
    if(z< -7.67){
      albedo=mix(metal,vec3(.25,.21,.185),smoothstep(7.67,9.3,-z));
      gloss=.62;
      panel=max(panel,groove(z,.37,.024));
    }
    occlusion*=.55+.45*smoothstep(.34,1.,length(radial));
  } else if(m==1) albedo=dark;
  else if(m==3) albedo=vec3(.012,.018,.028);
  else if(m==4){albedo=metal;gloss=.68;}
  else if(m==10){
    float petal=atan(radial.y,radial.x)*2.865;
    albedo=mix(vec3(.105,.115,.15),vec3(.51,.46,.39),smoothstep(-10.9,-9.,z));
    albedo*=.82+.2*fract(petal);
    panel=max(groove(petal,1.,.068),joint(z+9.46,.059));
    trim=joint(z+10.77,.036);
    gloss=.69;
  }
  float grain=noise(floor(uv*84.))-.5;
  float patina=noise(floor(uv*vec2(.54,1.5)))-.5;
  albedo*=1.+.043*grain*closeUp+.052*patina*(1.-smoothstep(.25,1.,pixel));
  vec3 L=normalize(lightDir);
  float fres=pow(1.-clamp(dot(N,V),0.,1.),3.);
  float spec=clamp(dot(R,L),0.,1.);
  float day=1.-night*.61;
  vec3 sun=atmo==1||studio>.5?vec3(1.24,.94,.69):vec3(1.02,.995,.94);
  if(studio>.5) sun=mix(sun,vec3(.49,.81,1.3),night);
  if(atmo==3 && studio<.5) sun*=.58;
  vec3 ground=map==1?vec3(.42,.52,.61):map==2?vec3(.17,.24,.17):vec3(.42,.29,.22);
  vec3 sky=mix(vec3(.77,.86,.99),vec3(.14,.35,.59),smoothstep(.02,.9,R.y));
  vec3 env=mix(ground,sky,smoothstep(-.075,.05,R.y));
  vec3 ambient=mix(vec3(.21,.246,.32),vec3(.595,.68,.786),clamp(N.y*.61+.4,0.,1.));
  vec3 lit=albedo*(ambient+sun*max(0.,dot(N,L))*.58);
  lit+=gloss*(sun*(pow(spec,22.)*.56+pow(spec,126.)*2.1)+env*(.22+fres*.9));
  lit+=smoothstep(.94,1.,dot(-V,L))*fres*sun*.5;
  // Shoulder roll-off keeps the blue and white livery distinct in sunlight.
  vec3 high=max(lit-.71,0.);
  lit=min(lit,.71)+high/(1.+high*3.6);
  lit=(lit*(1.-.65*panel)+trim*vec3(.23,.25,.27))*occlusion;
  if(m==2){
    float bow=z-6.91+.31*(y-1.);
    float frame=min(abs(bow),abs(z-3.5));
    float band=exp(-abs(R.y-.06)*7.);
    lit=mix(vec3(.014,.038,.064),env*vec3(.47,.58,.74),.24+fres*.64);
    lit+=sun*(pow(spec,85.)*2.1+.21*pow(spec,5.)+.34*band);
    lit+=vec3(.058,.17,.24)*smoothstep(.25,1.,R.y);
    float rim=min(frame-.081,y-1.18);
    lit=mix(dark*.72+joint(rim+.055,.02)*.29,lit,smoothstep(-.012,.012,rim));
  }
  lit*=day;
  if(m==9)lit=P.x<0.?vec3(1.,.08,.02):vec3(.08,1.,.68);
  if(m==5){
    float r=length(radial)/.68;
    float rings=joint(r-.74,.046)+.5*joint(r-.44,.058);
    float spokes=.5+.5*cos(atan(radial.y,radial.x)*16.);
    float heat=.52+.48*boost+.04*sin(clock*48.);
    lit=vec3(1.,.29,.037)*heat*(.75+spokes*.26+rings*.61);
    lit+=vec3(.94,.57,.23)*heat*(1.-smoothstep(.08,.81,r));
    lit*=1.-.78*smoothstep(.85,1.,r);
  }
  if(m==11) {
    if(boost<.09)discard;
    float a=smoothstep(-16.,-10.7,z);
    float shock=.5+.5*cos(z*4.8+clock*3.);
    lit=mix(vec3(.16,.36,1.),vec3(1.,.42,.07),a)+a*(.21+shock*.52);
    if(noise(gl_FragCoord.xy+clock)>a*(.76+.21*sin(z*6.+clock*26.))*boost)discard;
  }
  if(boost>1.1 && (m==11 || m==5))lit=vec3(.12,.83,1.)+vec3(.68,.25,.14)*smoothstep(-16.,-10.7,z);
  if(cloaked>.5)lit=mix(lit,vec3(.74,.44,1.),.58);
  color=vec4(lit,1.);
}`;
