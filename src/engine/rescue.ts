import type { RenderObject } from './renderer';
import type { FlightState, Vec3 } from './types';
import { add, clamp, forward, mix, planes, respawnPosition, scale } from './world';
import { sampleFlightCamera } from './flight-camera';

// Pilots and canopies share the renderer's interleaved position/color buffer.
export function rescueMesh(kind: 'pilot' | 'parachute') {
  const data: number[] = [];
  const orange: Vec3 = [1, 0.29, 0.045],
    suit: Vec3 = [0.12, 0.2, 0.25],
    black: Vec3 = [0.04, 0.07, 0.12];
  const white: Vec3 = [0.97, 0.96, 0.87];
  function face(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Vec3) {
    for (const point of [a, b, c, a, c, d]) data.push(...point, ...color);
  }
  function section(y: number, r: number, i: number, n: number): Vec3 {
    const t = (Math.PI * 2 * i) / n;
    return [Math.cos(t) * r, y, Math.sin(t) * r];
  }
  function oval(center: Vec3, rx: number, ry: number, rz: number, color: Vec3) {
    function pt(i: number, j: number): Vec3 {
      const t = Math.PI * (j / 8 - 0.5);
      const [x, , z] = section(0, Math.cos(t), i, 14);
      return add(center, [rx * x, ry * Math.sin(t), rz * z]);
    }
    for (let i = 0; i < 14; i++)
      for (let j = 0; j < 8; j++) {
        face(
          pt(i, j),
          pt(i + 1, j),
          pt(i + 1, j + 1),
          pt(i, j + 1),
          scale(color, 0.63 + j * 0.05 + 0.07 * Math.sin(i * 0.45))
        );
      }
  }
  if (kind === 'pilot') {
    oval([0, 0.01, 0], 0.29, 0.43, 0.19, suit);
    oval([0, 0.1, -0.16], 0.24, 0.32, 0.13, orange);
    oval([0, 0.575, 0], 0.2, 0.215, 0.21, white);
    oval([0, 0.575, 0.107], 0.2, 0.132, 0.15, black);
    oval([0, 0.62, 0.205], 0.137, 0.03, 0.061, [0.33, 0.75, 0.96]);
    oval([0, -0.19, 0], 0.3, 0.08, 0.21, black);
    for (const s of [-1, 1]) {
      oval([s * 0.145, 0.06, 0.155], 0.044, 0.32, 0.05, orange);
      oval([s * 0.31, 0.26, 0], 0.087, 0.24, 0.095, suit);
      oval([s * 0.32, 0.5, 0.04], 0.073, 0.19, 0.083, suit);
      oval([s * 0.32, 0.69, 0.04], 0.082, 0.095, 0.085, black);
      oval([s * 0.15, -0.4, 0.12], 0.121, 0.227, 0.2, suit);
      oval([s * 0.18, -0.67, 0.25], 0.094, 0.27, 0.105, suit);
      oval([s * 0.18, -0.926, 0.318], 0.1, 0.09, 0.19, black);
    }
  } else {
    for (let i = 0; i < 64; i++) {
      function gore(k: number, j: number): Vec3 {
        const t = (j / 9) * Math.PI * 0.5;
        const rib = Math.sin((Math.PI * (k % 4)) / 4);
        return section(
          4.2 + 2.05 * Math.sin(t) + 0.1 * rib,
          (0.24 + 2.98 * Math.cos(t)) * (1 + 0.026 * rib),
          k,
          64
        );
      }
      for (let j = 0; j < 9; j++) {
        const fabric = Math.floor(i / 4) % 4 === 0 ? white : orange;
        face(
          gore(i, j),
          gore(i + 1, j),
          gore(i + 1, j + 1),
          gore(i, j + 1),
          scale(fabric, 0.62 + 0.034 * j + 0.14 * Math.sin((Math.PI * (i % 4)) / 4) + 0.1 * Math.cos(i * 0.1))
        );
      }
      if (i % 4 === 0) {
        const top = gore(i, 0);
        const bottom: Vec3 = [Math.sign(top[0]) * 0.32, 0.68, 0.04];
        for (const delta of [
          [0.018, 0, 0],
          [0, 0, 0.018],
        ] as Vec3[]) {
          face(top, bottom, add(bottom, delta), add(top, delta), white);
        }
      }
    }
  }
  return new Float32Array(data);
}

function ease(t: number) {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
}

// Keep the canopy on the pilot's harness as it inflates and releases.
// All offsets are in aircraft space so the incoming cockpit meets the pilot.
export function rescueShot(
  flight: FlightState,
  map: number,
  aspect: number,
  progress: number,
  livery: number,
  reduced: boolean
) {
  const t = clamp(progress, 0, 1),
    yaw = flight.yaw;
  const size = (planes[flight.type] ?? planes[0]).size;
  const end = respawnPosition(flight.pos, map);
  const origin: Vec3 = [end[0], mix(flight.pos[1], end[1], ease(t / 0.28)), end[2]];
  const world = (x: number, y: number, z: number): Vec3 =>
    add(origin, add(scale(forward(yaw), z), [x * Math.cos(yaw), y, -x * Math.sin(yaw)]));
  const pilotLift = 16 * (1 - (1 - clamp(t / 0.31, 0, 1)) ** 2) * (1 - ease((t - 0.31) / 0.5));
  const pickup = ease((t - 0.69) / 0.135);
  const pilot = world(0, 1.6 * size + pilotLift, 5.25 * size);
  const items: RenderObject[] = [];
  if (t < 0.38) {
    const debris = world(0, -t * 14, 43 * t);
    items.push({ pos: debris, type: flight.type, livery, yaw, roll: flight.roll + t * 5, pitch: -t * 2 });
    for (let i = 0; i < 14; i++)
      items.push({
        kind: i % 2 ? 'fire' : 'smoke',
        size: 3 + i * 0.28,
        pos: add(debris, [Math.sin(i * 1.7) * 2, 0.35 * i, -0.7 * i]),
      });
  }
  if (t < 0.8)
    items.push({ kind: 'pilot', pos: pilot, yaw, roll: 0.09 * Math.sin(14 * t), scale: 1 - 0.6 * pickup });
  const open = ease((t - 0.13) / 0.14);
  if (open > 0 && t < 0.92) {
    const released = ease((t - 0.715) / 0.205);
    items.push({
      kind: 'parachute',
      pos: add(pilot, [-released * 9, 1 - open + released * 16, 0]),
      yaw,
      scale: open * (1 - released * 0.5),
      roll: 0.065 * Math.sin(t * 14) + released * 0.65,
    });
  }
  const approach = clamp((t - 0.43) / 0.37, 0, 1);
  if (approach > 0)
    items.push({
      type: flight.type,
      pos: world(0, -3 * (1 - approach), -126 * (1 - approach) ** 2.3),
      yaw,
      roll: 0.36 * (1 - approach),
      boost: ease((t - 0.76) / 0.2),
      livery,
    });
  const follow = sampleFlightCamera(
    { ...flight, pos: end, bank: 0, pitch: 0, boost: 0 },
    0,
    map,
    aspect,
    [0, 0, 0]
  );
  const pull = ease((t - 0.79) / 0.21);
  const blend = (a: Vec3, b: Vec3) => add(scale(a, 1 - pull), scale(b, pull));
  // Look forward of the wing as the rescue jet closes, then arc behind it.
  const orbit = reduced ? 1.1 : 1.28 - 0.67 * ease(t / 0.52) + 1.15 * ease((t - 0.56) / 0.27);
  const distance = 11 + 13 * ease((t - 0.46) / 0.25);
  const eye = add(pilot, add(scale(forward(yaw + orbit), distance), [0, 3.1 + pickup * 3, 0]));
  return {
    items,
    eye: blend(eye, follow.eye),
    target: blend(add(pilot, [0, open * 2.5 * (1 - pickup), 0]), follow.target),
    fov: mix(0.47, follow.fov, pull),
  };
}
