#version 300 es
precision highp float;
uniform vec3 eye, right, up, front, origin;
uniform float fov, aspect, radius, angle, cell;
uniform int kind;
uniform highp sampler2D heights;
out vec3 world;
out vec2 uv;
out float depth;
float elevation(ivec2 p) {
    return texelFetch(heights, p & ivec2(255), 0).r * 765.;
}
void main() {
    if (kind == 0) {
        uv = vec2((gl_VertexID<<1)&2, gl_VertexID&2);
        gl_Position = vec4(uv*2.-1.,1.,1.);
        world = vec3(0.);
        depth = 0.;
        return;
    }
    if (kind == 1) {
        ivec2 g = ivec2(gl_VertexID % 241, gl_VertexID/241) - 120 + ivec2(floor(eye.xz/cell));
        world = vec3(float(g.x)*cell,elevation(g),float(g.y)*cell);
        uv = world.xz*.018;
    } else {
        float a = float(gl_VertexID/2) * 6.2831853/128.;
        float v = float(gl_VertexID & 1);
        uv = vec2(a,v);
        vec3 axis = vec3(cos(angle),0.,-sin(angle));
        world = origin + (axis*cos(a)+vec3(0.,sin(a),0.))*(radius+v*max(3.,radius*.067));
    }
    vec3 d = world-eye;
    depth = dot(d,front);
    gl_Position=vec4(dot(d,right)/(aspect*fov),dot(d,up)/fov,depth*1.0002-1.,depth);
}
