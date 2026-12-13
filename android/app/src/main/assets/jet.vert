#version 300 es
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
  gl_Position=vec4(dot(d,right)/(aspect*fov),dot(d,up)/fov,z*1.0002-1.,z);
  gl_Position.xy+=offset*z;
  viewDir=-d;
  normal=basis*n;
  material=finish;
}