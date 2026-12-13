#version 300 es
precision highp float;
precision highp int;
uniform vec3 eye, right, up, front;
uniform float fov, aspect, clock;
uniform int kind;
uniform bool ice, studio, activeGate;
uniform sampler2D backdrop;
in vec2 uv;
in vec3 world;
in float depth;
out vec4 color;
float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx)*.1031);
    q += dot(q,q.yzx+33.33);
    return fract((q.x+q.y)*q.z);
}
float noise(vec2 p) {
    vec2 a = floor(p), t = fract(p);
    t=t*t*(3.-2.*t);
    return mix(mix(hash(a),hash(a+vec2(1.,0.)),t.x),
               mix(hash(a+vec2(0.,1.)),hash(a+vec2(1.)),t.x),t.y);
}
void main() {
    vec3 sun=normalize(vec3(-.54,.24,1.));
    vec3 horizon=ice?vec3(.81,.91,1.):vec3(1.,.716,.49);
    vec3 c;
    if (kind==0) {
        if (studio) {
            vec2 q=uv-.5;
            q*=min(vec2(1.),vec2(aspect/1.778,1.778/aspect));
            c=texture(backdrop,vec2(.5+q.x,.5-q.y)).rgb;
            c*=.97-.36*dot(q,q);
        } else {
            vec2 xy=uv*2.-1.;
            vec3 d=normalize(front+right*(xy.x*aspect*fov)+up*(xy.y*fov));
            float s=max(0.,dot(d,sun));
            vec3 top=ice?vec3(.075,.22,.45):vec3(.095,.25,.48);
            float h=clamp(d.y,0.,1.);
            c=mix(horizon,top,smoothstep(-.08,.62,h));
            vec2 q=(d.xz/(.08+h))*vec2(3.7,5.)+clock*.013;
            float n=noise(q)*.55+noise(q*2.2)*.27+noise(q*5.)*.13+noise(q*13.)*.05;
            vec3 cloud=mix(vec3(.59,.59,.69),ice?vec3(1.):vec3(1.,.85,.68),smoothstep(.48,.66,n));
            c=mix(c,cloud,smoothstep(.45,.69,n)*smoothstep(.01,.28,h)*.95);
            c+=vec3(1.,.79,.45)*(.38*pow(s,16.)+.65*pow(s,230.)+2.*smoothstep(.9993,.9996,s));
            c=mix(c,horizon,1.-smoothstep(-.08,.015,d.y));
        }
    } else if (kind==1) {
        vec3 normal=normalize(cross(dFdx(world),dFdy(world)));
        if(normal.y<0.) normal=-normal;
        float diffuse=max(0.,dot(normal,sun));
        float grain=noise(uv*3.)+.35*noise(uv*12.);
        float bands=sin(world.y*.33+.95*grain)+.36*sin(world.y*1.37);
        float snow=smoothstep(.37,.78,normal.y + world.y*.00083 + grain*.16);
        vec3 rock=ice?mix(vec3(.085,.16,.25),vec3(.84,.93,.99),snow):
                      mix(vec3(.48,.195,.126),vec3(.976,.557,.285),.17+.51*normal.y+.11*bands);
        c=rock*(vec3(.43,.47,.62)+vec3(1.,.89,.71)*diffuse*.98)*(.9+.17*grain);
        if (world.y<47.) {
            vec3 water=ice?vec3(.36,.66,.84):vec3(.12,.31,.35);
            c=mix(water+.08*grain,c,smoothstep(40.,47.,world.y));
        }
        float fog=1.-exp(-.00051*depth);
        c=mix(c,horizon,clamp(fog*.84+smoothstep(1580.,2640.,depth)*.5,0.,1.));
    } else {
        vec3 tint=activeGate?vec3(1.,.59,.035):vec3(.46,.84,.94);
        float dash=step(.83,fract(uv.x*1.91-clock*.35));
        c=mix(tint,vec3(1.),.31*dash+.64*smoothstep(.3,.5,abs(uv.y-.5)));
        if(!activeGate)c=mix(c,horizon,.29);
    }
    color=vec4(c,1.);
}
