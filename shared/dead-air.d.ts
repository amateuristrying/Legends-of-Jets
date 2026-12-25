import type { AircraftEntity, FlightState, MissionState } from '../src/engine/types';
export function formAmbush(enemies: AircraftEntity[], flight: FlightState): void;
export function stepAmbush(
  m: MissionState,
  flight: FlightState,
  tell: (mission: MissionState, text: string) => void
): void;
