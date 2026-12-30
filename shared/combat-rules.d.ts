import type { ControlInput, BotDifficulty, FlightState, Vec3, WeaponsState } from '../src/engine/types';

export const STARTING_AMMO: Readonly<{ missiles: number; rockets: number }>;
export function weaponState(
  spec: { missiles: number; rockets: number; flares: number },
  loadout: 'start' | 'full'
): WeaponsState;
export const BOT_HULL: Record<BotDifficulty, number>;
export const DIFFICULTY_LABELS: Record<BotDifficulty, string>;
export const CREW_RESCUE_SECONDS: number;
export const SIGHT_DISTANCE: number;
export const GUN_BURN_SECONDS: number;
export const GUN_COOL_SECONDS: number;
export function stepCannon(arms: WeaponsState, held: boolean, interval: number, dt: number): boolean;
export const CANNON_DAMAGE: number;
export const CANNON_SPEED: number;
export const MISSILE_DAMAGE: number;
export const ROCKET_DAMAGE: number;
export const CREW_ROCKET_DAMAGE: number;
export const BOOST_EVADE_RADIUS: number;
export const APPROACH_SECONDS: number;
export const LOCK_RANGE: number;
export const MISSILE_SPEED: number;
export const MISSILE_LIFE: number;
export const ROCKET_SPEED: number;
export const ROCKET_LIFE: number;
export function battleSpawn(map: number, team: number, lane?: number, campaign?: boolean): { pos: Vec3; yaw: number };
export const ARENA_RADIUS: number;
export const CANNON_LIFE: number;
export const ACQUIRE_ANGLE: number;
export const TRACK_ANGLE: number;
export function duelSpawn(opponent?: Vec3, random?: () => number): { pos: Vec3; yaw: number };
export function followLock(input: ControlInput, flight: FlightState, target: { pos: Vec3 } | null, progress: number): ControlInput;
export function cannonHeading(nose: Vec3, muzzle: Vec3, target: { pos: Vec3 } | null): Vec3;
export const LOCK_SECONDS: number;
export type LockView = { cockpit: boolean; aspect: number };
export type RearmRing = { id: number; pos: Vec3; yaw: number; radius: number; readyAt: number };
export function cannonLead(from: Vec3, target: { pos: Vec3; yaw: number; pitch: number; speed: number }): Vec3;
export function trackLock<T extends { pos: Vec3 }>(
  current: { target: T | null; progress: number }, targets: T[], flight: FlightState,
  dt: number, view: LockView, visible: (target: T) => boolean
): { target: T | null; progress: number };
export function hitSegment(point: Vec3, from: Vec3, to: Vec3, radius: number): boolean;
export function stepFlarePattern(
  arms: WeaponsState, flight: FlightState, requested: boolean, dt: number,
  emit: (pos: Vec3, velocity: Vec3, life: number, size: number) => void
): boolean;
export function createRearmRings(map: number, height: (x: number, z: number, map: number) => number): RearmRing[];
export function rearmThroughRing(rings: RearmRing[], arms: WeaponsState, previous: Vec3, current: Vec3, now: number): boolean;

export function chaseFraming(flight: FlightState, aspect: number): { distance: number; rise: number; lift: number; fov: number };
