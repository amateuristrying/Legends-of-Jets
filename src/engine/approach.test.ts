import { describe, expect, it } from 'vitest';
import { battleSpawn, LOCK_SECONDS, MISSILE_DAMAGE } from '../../shared/combat-rules.js';
import { getCampaignLevel } from './campaign';
import { createAircraft, updatePlayerWeapons, updateShots, updateTargetLock } from './combat';
import { newFlight, SIM_STEP, stepFlight } from './flight';
import { hangarDusk } from './lighting';
import { createMission, lessonFrame, stepMission } from './modes';
import type { ControlInput } from './types';
import { dist3 } from './world';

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

describe('Opposing formations', () => {
  it.each([0, 1, 2] as const)('separates solo duelists on map %i and points them inland', map => {
    const flight = newFlight(2);
    const mission = createMission('skirmish', flight, {
      map, skirmish: { map, atmosphere: 'day', difficulty: 'ace', preset: '1v1' },
    });
    expect(mission.duel).toBe(true);
    expect(mission.enemies).toHaveLength(1);
    expect(dist3(flight.pos, mission.enemies[0].pos)).toBeGreaterThan(6200);
    for (const plane of [flight, mission.enemies[0]]) {
      const [x, , z] = plane.pos;
      expect(x * Math.sin(plane.yaw) + z * Math.cos(plane.yaw)).toBeLessThan(-3400);
    }
  });


  it.each([
    ['survival', 0],
    ['survival', 1],
    ['survival', 2],
    ['skirmish', 1],
    ['powers', 2],
    ['story', 0],
  ] as const)('keeps weapons safe for ten seconds in %s on map %i', (mode, map) => {
    const { pos, yaw } = battleSpawn(map, 0, 0, mode === 'story');
    const flight = Object.assign(newFlight(0, pos), { yaw });
    const mission = createMission(mode, flight, {
      map,
      levelId: 2,
      skirmish: { map, atmosphere: 'day', difficulty: 'ace', preset: '2v2' },
    });
    const target = mission.enemies[0];
    expect(dist3(flight.pos, target.pos)).toBeGreaterThan(4400);
    expect(target.pos[0] * flight.pos[0]).toBeLessThan(0);
    expect(target.pos[2] * flight.pos[2]).toBeLessThan(0);
    for (const ally of mission.allies) expect(dist3(flight.pos, ally.pos)).toBeLessThan(300);
    const trigger = { ...idle, fire: true, missile: true, rocket: true };
    for (let frame = 1; frame < 10 / SIM_STEP; frame++) {
      stepFlight(flight, trigger, map, SIM_STEP);
      stepMission(mission, flight, trigger, map, SIM_STEP);
    }
    expect(mission.shots).toHaveLength(0);
    expect(mission.arms).toMatchObject({ missiles: 2, rockets: 6, heat: 0 });
    if (mode === 'story') expect(dist3(flight.pos, target.pos)).toBeLessThan(3100);
    else expect(dist3(flight.pos, target.pos)).toBeGreaterThan(4600);
    expect(flight.hull).toBe(flight.maxHull);
    expect(stepMission(mission, flight, trigger, map, SIM_STEP)).toMatchObject({
      firedGun: true,
      firedRocket: true,
    });
  });

  it('locks at long range and tracks lateral movement while rockets fly straight', () => {
    const flight = newFlight(0, [0, 740, 0]);
    const m = createMission('endless', flight);
    const bandit = createAircraft('test', 'Test', 0, [0, 740, 4250], false, 0);
    m.enemies.push(bandit);
    const view = { aspect: 16 / 9, cockpit: false };
    updateTargetLock(m, flight, 0, 0.5, view);
    expect(m.target).toBeNull();
    bandit.pos[2] = 4100;
    updateTargetLock(m, flight, 0, LOCK_SECONDS, view);
    expect(m.lockProgress).toBe(1);
    const volley = updatePlayerWeapons(m, flight, { ...idle, rocket: true, missile: true }, 0, SIM_STEP);
    expect(volley.firedMissile && volley.firedRocket).toBe(true);
    const [missile, rocket] = m.shots;
    for (let i = 0; i < 11 / SIM_STEP; i++) {
      bandit.pos[0] += 40 * SIM_STEP;
      updateShots(m, flight, 0, SIM_STEP);
    }
    expect(rocket.velocity[0]).toBe(0);
    expect(rocket.pos[2]).toBeGreaterThan(4300);
    expect(missile.pos[0]).toBeGreaterThan(200);
    expect(bandit.hp).toBe(bandit.maxHp - MISSILE_DAMAGE);
  });
});

describe('Dead Air', () => {
  it.each([0, 1, 2, 3, 4])('allows time to react in jet %i even without any input', (type) => {
    const flight = newFlight(type, getCampaignLevel(1).spawnPos);
    const mission = createMission('story', flight, { levelId: 1 });
    let cue = 0;
    let duration = 0;
    let accumulator = 0;
    for (let frame = 0; frame < 60 * 22 && mission.phase === 'ambush'; frame++) {
      if (mission.lesson) {
        duration += 1 / 60;
        if (mission.lesson.range < 640 && !cue) cue = duration;
      }
      accumulator += lessonFrame(mission, 1 / 60);
      while (accumulator >= SIM_STEP) {
        stepFlight(flight, idle, 0, SIM_STEP);
        stepMission(mission, flight, idle, 0, SIM_STEP);
        accumulator -= SIM_STEP;
      }
    }
    expect(mission.phase).toBe('combat');
    expect(duration).toBeGreaterThanOrEqual(5);
    expect(duration).toBeLessThanOrEqual(10);
    expect(duration - cue).toBeGreaterThan(2);
    expect(cue).toBeGreaterThanOrEqual(5);
    expect(flight.hull).toBeGreaterThan(0);
    expect(flight.hull).toBeLessThan(flight.maxHull);
  });

  it.each([true, false])('destroys each wingman first, then targets the player (tutorial %s)', (teachEvade) => {
    const flight = newFlight(0, getCampaignLevel(1).spawnPos);
    const m = createMission('story', flight, { levelId: 1, teachEvade, superpowers: true });
    expect(m.enemies).toHaveLength(5);
    const wings = [...m.allies];
    const launches = new Set();
    for (let i = 0; i < 9 / SIM_STEP && !m.intro?.launched; i++) {
      stepFlight(flight, idle, 0, SIM_STEP);
      stepMission(m, flight, idle, 0, SIM_STEP);
      for (const shot of m.shots) {
        if (launches.has(shot.target)) continue;
        expect(shot.pos[2]).toBeGreaterThan(flight.pos[2] + 900);
        launches.add(shot.target);
      }
    }
    expect([...launches]).toEqual([...wings, flight]);
    expect(wings.map((w) => w.hp)).toEqual([0, 0]);
    expect(m.allies).toHaveLength(0);
    expect(!!m.lesson).toBe(teachEvade);
    expect(m.powerGates).toEqual([]);
    if (teachEvade) {
      expect(lessonFrame(m, 0.5)).toBe(0);
      expect(lessonFrame(m, 0.5)).toBe(0);
      expect(lessonFrame(m, 0.5)).toBeCloseTo(0.24);
    } else expect(lessonFrame(m, 1)).toBe(1);
    for (let i = 0; i < 7 / SIM_STEP && m.phase === 'ambush'; i++) {
      const threat = m.shots.find((s) => s.target === flight);
      const close = threat && dist3(threat.pos, flight.pos) < 610;
      const cmd = { ...idle, turn: 0.3, flare: !!close || (teachEvade && i === 0) };
      stepFlight(flight, cmd, 0, SIM_STEP);
      const event = stepMission(m, flight, cmd, 0, SIM_STEP);
      if (i === 0) expect(event.firedFlare).toBe(false);
    }
    expect(m.arms.flaresLeft).toBe(m.arms.maxFlares - 1);
    expect(flight.hull).toBe(flight.maxHull);
    expect(m.phase).toBe('combat');
    expect(m.lesson).toBeUndefined();
    stepMission(m, flight, idle, 0, SIM_STEP);
    expect(m.powerGates?.length).toBeGreaterThan(0);
  });
});

it('cycles hangar light continuously from day to night and back', () => {
  expect([0, 12, 24, 36, 48].map((t) => Number(hangarDusk(t).toFixed(2)))).toEqual([0, 0.5, 1, 0.5, 0]);
});
