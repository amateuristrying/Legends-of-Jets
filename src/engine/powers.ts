import type { FlightState, Vec3 } from './types';
import { add, dist3, forward, height, scale } from './world';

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
export const POWER_DURATION = 7;
export const POWER_NAMES = Object.keys(POWERS) as Power[];
export interface PowerGate {
  power: Power;
  pos: Vec3;
  yaw: number;
  radius: number;
  readyAt: number;
}

export function powerGates(flight: FlightState, map: number): PowerGate[] {
  const gates: PowerGate[] = [];
  // The first three form a choice directly ahead. Other clusters cover the turn back.
  for (const [range, angle, centerPower] of [
    [420, 0, 0],
    [1280, 0, 1],
    [860, 1.24, 2],
    [860, -1.24, 1],
    [600, Math.PI, 2],
  ]) {
    const yaw = flight.yaw + angle;
    const center = add(flight.pos, scale(forward(yaw), range));
    for (let i = 0; i < POWER_NAMES.length; i++) {
      const power = POWER_NAMES[(i + centerPower) % POWER_NAMES.length];
      const pos = add(center, scale(forward(yaw + Math.PI / 2), [0, -180, 180][i]));
      pos[1] = Math.max(height(pos[0], pos[2], map) + 115, Math.min(790, Math.max(350, pos[1])));
      gates.push({ power, pos, yaw, radius: 68, readyAt: 0 });
    }
  }
  return gates;
}

export function outOfRange(gates: PowerGate[], flight: FlightState) {
  return gates.every((g) => dist3(g.pos, flight.pos) > 1650);
}
