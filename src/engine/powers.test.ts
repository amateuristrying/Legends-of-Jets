import { describe, expect, it } from 'vitest';
import { stepAircraftAI, updateShots } from './combat';
import { newFlight, RESCUE_DURATION, SIM_STEP, stepFlight } from './flight';
import { createMission, stepMission } from './modes';
import { POWER_DURATION, POWER_NAMES, type Power } from './powers';
import { rescueMesh, rescueShot } from './rescue';
import type { BotDifficulty, ControlInput, ShotEntity, Vec3 } from './types';
import { add, forward, respawnPosition, scale, solidAt } from './world';

const idle: ControlInput = {
  turn: 0,
  pitch: 0,
  boost: false,
  brake: false,
  roll: false,
  fire: false,
  missile: false,
  rocket: false,
  flare: false,
};

function setup(map = 0, difficulty: BotDifficulty = 'legend', type = 0) {
  const flight = newFlight(type, map ? [-420, 690, -640] : [0, 690, -680]);
  const mission = createMission('powers', flight, {
    skirmish: { map, difficulty, atmosphere: 'day', preset: '1v1' },
  });
  const cross = (power: Power, offset = 0) => {
    const gate = mission.powerGates!.find((g) => g.power === power)!;
    const center = add(gate.pos, [0, offset, 0]);
    const point = (d: number) => add(center, scale(forward(gate.yaw), d));
    flight.pos = point(14);
    return stepMission(mission, flight, idle, map, SIM_STEP, undefined, point(-14));
  };
  return { flight, mission, cross };
}

describe('Superpowers', () => {
  it.each([0, 1].flatMap((map) => [0, 1, 2, 3, 4].map((type) => [map, type])))(
    'can reach the first Turbo before Legend bots fire on map %i with aircraft %i',
    (map, type) => {
      const { mission, flight } = setup(map, 'legend', type);
      for (let i = 0; i < 5 / SIM_STEP && !flight.powers; i++) {
        const before = flight.pos;
        stepFlight(flight, idle, map, SIM_STEP);
        stepMission(mission, flight, idle, map, SIM_STEP, undefined, before);
      }
      expect(flight.powers?.turbo).toBe(POWER_DURATION);
      expect(flight.hull).toBe(flight.maxHull);
      expect(mission.pickup?.power).toBe('turbo');
      expect(mission.powerGates).toHaveLength(15);
      for (const gate of mission.powerGates!) expect(solidAt(...gate.pos, map, 4)).toBe(false);
    }
  );

  it.each(POWER_NAMES)('awards %s only inside a ready hoop, for seven seconds', (power) => {
    const { mission, flight, cross } = setup();
    expect(cross(power, 74).power).toBeUndefined();
    expect(cross(power).power).toBe(power);
    expect(flight.powers?.[power]).toBe(7);
    expect(cross(power).power).toBeUndefined();
    for (let i = 0; i < 7 / SIM_STEP - 1; i++) stepFlight(flight, idle, 0, SIM_STEP);
    expect(flight.powers?.[power]).toBeCloseTo(SIM_STEP);
    stepFlight(flight, idle, 0, SIM_STEP);
    expect(flight.powers?.[power]).toBe(0);
    mission.time += 14;
    expect(cross(power).power).toBe(power);
  });

  it.each(['arcade', 'sim-lite'] as const)('outruns ordinary boost in %s and still allows airbraking', (model) => {
    const { flight, cross } = setup();
    cross('turbo');
    const baseline = newFlight(flight.type, flight.pos);
    for (let i = 0; i < 2 / SIM_STEP; i++) {
      stepFlight(flight, idle, 0, SIM_STEP, model);
      stepFlight(baseline, { boost: true }, 0, SIM_STEP, model);
    }
    expect(flight.speed).toBeGreaterThan(baseline.speed * 1.2);
    for (let i = 0; i < 1 / SIM_STEP; i++) stepFlight(flight, { brake: true }, 0, SIM_STEP, model);
    expect(flight.speed).toBeLessThan(baseline.speed);
    cross('cloak');
    expect(flight.powers?.turbo).toBeCloseTo(4);
    expect(flight.powers?.cloak).toBe(7);
  });

  it('breaks existing missile guidance and stops an aligned Legend bot firing until visible', () => {
    const { flight, mission, cross } = setup();
    const missile: ShotEntity = {
      kind: 'enemyMissile',
      pos: [0, 700, -600],
      velocity: [0, 0, 400],
      target: flight,
      life: 2,
      size: 2,
      damage: 50,
    };
    mission.shots.push(missile);
    cross('cloak');
    expect(missile.target).toBeNull();
    expect(missile.decoyed).toBe(true);
    mission.shots = [];
    mission.phaseTime = 4;
    mission.approachUntil = 0;
    const bot = mission.enemies[0];
    Object.assign(bot, { pos: add(flight.pos, [0, 0, -300]), yaw: 0, pitch: 0, gunBurst: 0 });
    stepAircraftAI(bot, mission, flight, 0, SIM_STEP);
    expect(mission.shots).toHaveLength(0);
    flight.powers!.cloak = 0;
    stepAircraftAI(bot, mission, flight, 0, SIM_STEP);
    expect(mission.shots.some((shot) => shot.kind === 'enemyTracer')).toBe(true);
  });

  it('blocks a lethal hit and terrain while immortal, then restores damage', () => {
    const { flight, mission, cross } = setup();
    cross('shield');
    const hit = () => {
      mission.shots.push({
        kind: 'enemyTracer',
        pos: [...flight.pos],
        velocity: [0, 0, 880],
        damage: 500,
        life: 1,
        size: 2,
      });
      return updateShots(mission, flight, 0, SIM_STEP);
    };
    expect(hit().hitPlayer).toBe(false);
    flight.pos = [230, -8, -700];
    stepFlight(flight, idle, 0, SIM_STEP);
    expect(flight.hull).toBe(flight.maxHull);
    expect(solidAt(...flight.pos, 0, 4)).toBe(false);
    flight.powers!.shield = SIM_STEP;
    stepFlight(flight, idle, 0, SIM_STEP);
    expect(hit().hitPlayer).toBe(true);
    expect(flight.death).toBe(RESCUE_DURATION);
    expect(flight.powers).toBeUndefined();
  });

  it('reloads each wave, keeps the difficulty, and finishes at three', () => {
    const { mission, flight } = setup();
    for (let wave = 1; wave <= 3; wave++) {
      expect(mission.wave).toBe(wave);
      expect(mission.enemies[0].difficulty).toBe('legend');
      expect(mission.arms.missiles).toBeGreaterThan(0);
      mission.arms.missiles = 0;
      mission.enemies = [];
      stepMission(mission, flight, idle, 0, SIM_STEP);
    }
    expect(mission.phase).toBe('complete');
    for (const mode of ['endless', 'timetrial', 'crew', 'survival', 'skirmish', 'story'] as const) {
      expect(createMission(mode, newFlight(0)).powerGates).toBeUndefined();
    }
  });
});

describe('Recovery and bot tactics', () => {
  it('leads crossing targets on Hard and Legend, with longer range on Legend', () => {
    function burst(tier: BotDifficulty, distance: number) {
      const { mission, flight } = setup(0, tier);
      mission.phaseTime = 4;
      mission.approachUntil = 0;
      flight.yaw = Math.PI / 2;
      const bot = mission.enemies[0];
      Object.assign(bot, { pos: add(flight.pos, [0, 0, -distance]), yaw: 0, pitch: 0, gunBurst: 0 });
      stepAircraftAI(bot, mission, flight, 0, SIM_STEP);
      return mission.shots.find((s) => s.kind === 'enemyTracer');
    }
    expect(burst('standard', 300)?.velocity[0]).toBeCloseTo(0, 1);
    expect(burst('ace', 300)!.velocity[0]).toBeGreaterThan(60);
    expect(burst('ace', 735)).toBeUndefined();
    expect(burst('legend', 735)!.velocity[0]).toBeGreaterThan(95);
  });

  it('ejects, opens the canopy, then catches the pilot at the simulated respawn point', () => {
    const start: Vec3 = [270, -5, -690];
    const flight = newFlight(2, start);
    flight.yaw = 0.9;
    stepFlight(flight, idle, 0, SIM_STEP);
    expect(flight.death).toBe(RESCUE_DURATION);
    for (const kind of ['pilot', 'parachute'] as const) {
      const vertices = rescueMesh(kind);
      expect(vertices.length).toBeGreaterThan(1000);
      expect(vertices.length % 18).toBe(0);
      expect(vertices.every(Number.isFinite)).toBe(true);
    }
    const shot = (time: number) => rescueShot(flight, 0, 2, time, 3, false);
    expect(shot(0.05).items.some((item) => item.kind === 'pilot')).toBe(true);
    expect(shot(0.4).items.map((item) => item.kind)).toEqual(['pilot', 'parachute']);
    expect(shot(0.68).items).toHaveLength(3);
    const end = shot(1);
    expect(end.items).toHaveLength(1);
    expect(end.items[0].pos).toEqual(respawnPosition(flight.pos, 0));
    for (let i = 0; i < RESCUE_DURATION / SIM_STEP + 2 && flight.death > 0; i++)
      stepFlight(flight, idle, 0, SIM_STEP);
    expect(flight.pos).toEqual(end.items[0].pos);
    expect(flight.hull).toBe(flight.maxHull);
    expect(flight.spawnGuard).toBeGreaterThan(1);
  });
});
