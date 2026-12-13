#version 300 es
precision highp float;
in vec3 normal,local,viewDir;
flat in float material;
out vec4 color;
uniform vec3 paint,accent,lightDir;
uniform float span,night,boost,clock,opacity,studio;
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
  color=vec4(lit,1.);
}