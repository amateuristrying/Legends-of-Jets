import type { FlightState, Vec3 } from '../src/engine/types';
import type { Power, PowerGate } from '../src/engine/powers';

export const POWER_DURATION: number;
export const POWER_COOLDOWN: number;
export function crossesGate(
  gate: Pick<PowerGate, 'pos' | 'radius'>,
  yaw: number,
  before: Vec3,
  after: Vec3
): boolean;
export function collectPower(
  gates: PowerGate[],
  flight: FlightState,
  previous: Vec3,
  time: number
): Power | undefined;
export function tickPowers(flight: FlightState, dt: number): void;
export function crewPowerGates(map: number, height: (x: number, z: number, map: number) => number): PowerGate[];
