import type { FlightState, RingCheckpoint, Vec3 } from './types';
import { add, dist3, forward, height, scale, solidAt } from './world';

export const POWERS = {
  turbo: { name: 'Turbo', color: '#42e6ff', tint: [0.12, 0.92, 1], hint: 'Accelerate past afterburner speed.' },
  cloak: {
    name: 'Invisibility',
    color: '#ce94ff',
    tint: [0.81, 0.35, 1],
    hint: 'Break missile locks and vanish from bot radar.',
  },
  shield: {
    name: 'Immortality',
    color: '#ffcd54',
    tint: [1, 0.76, 0.08],
    hint: 'Block incoming fire and bounce off terrain.',
  },
} satisfies Record<string, { name: string; color: string; tint: Vec3; hint: string }>;

export type Power = keyof typeof POWERS;
export { POWER_DURATION } from '../../shared/power-rules.js';
export const POWER_NAMES = Object.keys(POWERS) as Power[];
export interface PowerGate {
  power: Power;
  pos: Vec3;
  yaw: number;
  radius: number;
  readyAt: number;
}

// Lateral, forward and vertical offsets in metres, relative to the starting jet.
// Stagger both bearing and range so one pickup never hides a row behind it.
const sites: Array<[number, number, number]> = [
  [0, 420, 0],
  [-540, 765, 62],
  [800, 460, -95],
  [-925, -205, -60],
  [285, -628, 108],
  [-1100, -890, -128],
  [1290, 155, 80],
  [455, 1300, -115],
  [-345, 1490, 15],
  [-1540, 235, 105],
  [1220, -850, -48],
  [-1290, 995, -110],
  [1050, 1155, 37],
  [74, -1320, -75],
  [-337, -618, 42],
];
const MIN_SPACING = 480;
const MIN_BEARING = 0.1; // radians as seen from the jet when the layout is generated
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export function powerGates(
  flight: FlightState,
  map: number,
  course: RingCheckpoint[] = [],
  ceiling?: number
): PowerGate[] {
  const gates: PowerGate[] = [];
  const route = course.filter((ring) => !ring.isRearm);
  const bearing = (pos: Vec3) => Math.atan2(pos[0] - flight.pos[0], pos[2] - flight.pos[2]);
  const clear = (pos: Vec3) => {
    const angle = bearing(pos);
    return gates.every((gate) => {
      const delta = Math.abs(bearing(gate.pos) - angle);
      return (
        Math.min(delta, 2 * Math.PI - delta) > MIN_BEARING &&
        Math.hypot(gate.pos[0] - pos[0], gate.pos[2] - pos[2]) >= MIN_SPACING
      );
    });
  };

  // Keep precision checkpoints distinct. Put optional smaller hoops in the gaps
  // between gates, including inside the two mountain tunnels.
  for (let i = 1; i < route.length && gates.length < 3; i++) {
    const a = route[i - 1].pos,
      b = route[i].pos;
    const pos = scale(add(a, b), 0.5);
    const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
    const radius = Math.min(42, route[i].radius * 0.58);
    if (!clear(pos) || route.some((r) => dist3(pos, r.pos) < r.radius + radius + 6)) continue;
    if (solidAt(...pos, map, radius)) continue;
    gates.push({ power: POWER_NAMES[gates.length], pos, yaw, radius, readyAt: 0 });
  }

  // The remaining hoops cover the surrounding airspace. Rotate the pattern
  // when a candidate would overlap a course checkpoint or another pickup.
  const front = forward(flight.yaw),
    right = forward(flight.yaw + Math.PI / 2);
  for (const [x, z, dy] of sites) {
    if (gates.length === sites.length) break;
    const range = Math.hypot(x, z);
    for (let attempt = 0; attempt < 24; attempt++) {
      const yaw = flight.yaw + Math.atan2(x, z) + attempt * GOLDEN_ANGLE;
      const pos =
        attempt === 0
          ? add(add(flight.pos, scale(right, x)), scale(front, z))
          : add(flight.pos, scale(forward(yaw), range + attempt * 50));
      if (!clear(pos)) continue;
      const floor = height(pos[0], pos[2], map);
      pos[1] = ceiling
        ? floor + Math.min(ceiling - 36, 125 + dy * 0.28)
        : Math.max(floor + 115, Math.min(800, Math.max(230, flight.pos[1] + dy)));
      if (course.some((r) => dist3(pos, r.pos) < r.radius + 130)) continue;
      gates.push({ power: POWER_NAMES[gates.length % 3], pos, yaw, radius: 68, readyAt: 0 });
      break;
    }
  }
  return gates;
}

export function outOfRange(gates: PowerGate[], flight: FlightState) {
  return gates.every((g) => dist3(g.pos, flight.pos) > 1650);
}
