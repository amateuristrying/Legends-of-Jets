// One depth atlas for the active region. Project parallel to the sun onto
// the XZ plane and store height, so all meshes can share a single comparison.
export const shadowGLSL = `
uniform vec2 shadowOrigin;
vec2 shadeUV(vec3 p) {
  vec2 slope = atmo==1 ? vec2(-.75,.63)/.32 : vec2(-.59,.38)/.71;
  return .5+(p.xz-p.y*slope-shadowOrigin)/3584.;
}
`;
export const shadeGLSL =
  shadowGLSL +
  `
uniform highp sampler2DShadow shadeMap;
float siteLight(vec3 p) {
  vec2 uv=shadeUV(p);
  float edge=max(abs(uv.x-.5),abs(uv.y-.5));
  if(edge>=.5)return 1.;
  float light=texture(shadeMap,vec3(uv,1.-(p.y+3.)/640.));
  return mix(light,1.,smoothstep(.44,.5,edge));
}`;

export const sceneryVertex = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec3 position;
layout(location=1) in vec4 paint;
layout(location=2) in vec4 tree;
uniform vec3 eye, right, up, front;
uniform float aspect, fov, reach;
uniform int atmo;
uniform bool shadowPass, pine;
out vec3 world, albedo, local;
flat out int finish;
${shadowGLSL}
void main() {
  local=position;
  if(pine) {
    float distance=length(tree.xz-eye.xz);
    float size=tree.w*(1.-smoothstep(reach-340.,reach-185.,distance));
    // Shrink off-screen trees before rasterization, preserving a margin for their tops.
    vec3 offset=tree.xyz-eye;
    float depth=dot(offset,front);
    if(!shadowPass && (depth < -44. || abs(dot(offset,right))>depth*fov*aspect+70. ||
                        abs(dot(offset,up))>depth*fov+70.)) {
      gl_Position=vec4(2.,2.,2.,1.);
      return;
    }
    world=tree.xyz+position*size;
    float tint=fract(tree.w*3.413 + tree.z*.023);
    vec3 c=mix(vec3(.054,.178,.108),vec3(.365,.515,.184),tint);
    albedo=c*(.49+position.y*.9);
    finish=7;
  } else {
    world=position;
    albedo=paint.rgb;
    finish=int(round(paint.w*255.));
  }
  if(shadowPass) {
    gl_Position=vec4(2.*shadeUV(world)-1.,1.-2.*world.y/640.,1.);
  } else {
    vec3 direction=world-eye;
    float z=dot(direction,front);
    gl_Position=vec4(dot(direction,right)/(aspect*fov),dot(direction,up)/fov,(z-1.)*.999,z);
  }
}`;

export const sceneryFragment = `#version 300 es
precision highp float;
precision highp int;
in vec3 world, albedo, local;
flat in int finish;
uniform bool shadowPass;
out vec4 color;
uniform vec3 eye;
uniform float night, clock;
uniform sampler2D relief;
uniform int atmo;
${shadeGLSL}
float needle(vec2 p){
  vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
void main() {
  if(shadowPass) {color=vec4(1.);return;}
  vec3 ray=world-eye;
  float distance=length(ray);
  ray=normalize(ray);
  // Camera space looks along +Z. Face the normal toward the viewer.
  vec3 normal=normalize(cross(dFdy(world),dFdx(world)));
  vec3 sun=atmo==1 ? normalize(vec3(-.75,.32,.63)) : normalize(vec3(-.59,.71,.38));
  float light=mix(.16,1.,siteLight(world));
  float diff=max(dot(normal,sun),0.);
  vec3 c=albedo;
  if(finish==5) {
    vec2 brick=vec2((world.x+world.z)*.27, world.y*.43);
    brick.x+=.5*floor(mod(brick.y,2.));
    float grain=needle(floor(brick));
    c*=.77+.23*grain;
    c*=.86+.14*smoothstep(.01,.12,fract(brick.y));
  }
  if(finish==6 && abs(world.z-round(world.z/8.)*8.)<.4 && mod(world.x,17.)<9.) c=vec3(.97,.82,.46);
  float gloss=pow(max(0.,dot(reflect(ray,normal),sun)),48.);
  if(finish==2) {
    c=mix(c,vec3(.57,.82,.94),smoothstep(-.3,.45,reflect(ray,normal).y)*.73);
    c*=.53+.47*step(.11,fract((world.x+world.z)*.21));
  }
  if((finish==8 || finish==9 || finish==10) && abs(normal.y)<.5) {
    // Window bays in a battered concrete facade or a corrugated mill wall.
    vec2 panel=vec2(world.x+world.z,world.y)/(finish==9?vec2(10.,16.):vec2(8.,9.));
    vec2 uv=fract(panel);
    float wear=needle(floor(panel));
    vec2 wall=vec2(world.x+world.z,world.y);
    vec4 grime=texture(relief,wall*vec2(.017,.005));
    float streak=smoothstep(.43,.76,grime.b+.18*(1.-uv.y));
    c*=.97-.34*streak+.32*(grime.g-.5);
    if(finish==9)c=mix(c,vec3(.396,.168,.069),streak*.51);
    if(finish==8)c=mix(c,vec3(.81,.876,.94),.24*streak);
    c*=.68+.32*wear;
    c*=.72+.28*step(.09,uv.y);
    if(finish==9) c*=.85+.15*sin((world.x+world.z)*3.);
    if(uv.x>.16 && uv.x<.84 && uv.y>.23 && uv.y<.82 && wear>.13) {
      c=wear<.56?vec3(.065,.082,.092):vec3(.19,.28,.34);
      float skyReflection=smoothstep(-.2,.53,reflect(ray,normal).y);
      c+=vec3(.185,.247,.32)*skyReflection*step(.56,wear);
      c*=.6+.4*smoothstep(.02,.13,min(uv.x-.16,.82-uv.y));
      if(uv.y<.3 || abs(uv.x-.5)<.033) c*=1.7;
    }
    if(finish==10) {
      float growth=needle(floor(panel*vec2(.42,.19)))+.18*wear;
      float ivy=smoothstep(.76,.99,growth+.53*(grime.b-.36));
      c=mix(c,vec3(.12,.275,.068)*(.74+grime.r*.72),ivy);
    }
  }
  if(finish==7) {
    // Irregular shelves of foliage taper to ragged edges on nearby trees.
    float bough=local.y*10.+.29*sin(world.x*1.6+world.z*.67);
    float needleNoise=needle(floor(vec2(world.x+world.z,world.y)*2.1));
    float branch=fract(bough+needleNoise*.28);
    float closeUp=1.-smoothstep(160.,560.,distance);
    float edge=abs(dot(normalize(ray.xz+vec2(.0001)),normalize(local.xz+vec2(.0001))));
    if(closeUp>0. && edge < closeUp*(.09+.61*branch*branch+.19*needleNoise)) discard;
    c*=mix(.93,.59+.51*branch+.38*needleNoise,closeUp);
    c+=vec3(.025,.044,.015)*max(0.,local.y);
    diff=.27+diff*.73;
  }
  vec3 ambient=vec3(.37,.435,.52)*(.86+.14*normal.y);
  vec3 lit=c*(ambient+diff*vec3(.86,.764,.657)*light);
  if(finish==1 || finish==2)lit+=gloss*light*.66;
  if(atmo==1)lit*=vec3(1.22,.94,.79);
  if(atmo==3)lit*=vec3(.67,.74,.81);
  lit=mix(lit,lit*vec3(.38,.48,.68)+.028,night);
  if(finish==2)lit+=vec3(.35,.82,1.)*night*.5;
  if(finish==3)lit+=albedo*(.53+.92*night);
  if(finish==4)lit+=vec3(1.7,.11,.03)*smoothstep(.21,.86,sin(4.*clock));
  vec3 haze=mix(vec3(.54,.69,.83),vec3(.105,.17,.27),night);
  if(atmo==1)haze=vec3(.73,.525,.455);
  if(atmo==3)haze=vec3(.45,.53,.62);
  float fog=max(1.-exp(-distance*(atmo==3?.00062:.000166)),smoothstep(atmo==3?1750.:2830.,3850.,distance));
  color=vec4(mix(lit,haze,fog),1.);
}`;
