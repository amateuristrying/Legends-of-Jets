import type { PlaneSpec, Vec3 } from './types';

type Finish = { name: string; color: Vec3; accent: Vec3 };
const paints: Finish[] = [
  { name: 'Polar', color: [0.82, 0.87, 0.92], accent: [0.16, 0.54, 1] },
  { name: 'Carbon', color: [0.19, 0.235, 0.32], accent: [1, 0.72, 0.16] },
  { name: 'Crimson', color: [0.66, 0.075, 0.08], accent: [0.98, 0.92, 0.84] },
  { name: 'Lagoon', color: [0.085, 0.34, 0.43], accent: [0.24, 0.98, 0.81] },
];
export function finishFor(aircraft: PlaneSpec, index: number): Finish {
  return paints[index - 1] ?? { name: 'Factory', color: aircraft.color, accent: aircraft.accent };
}
export const finishCount = paints.length + 1;
