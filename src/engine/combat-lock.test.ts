import { describe, expect, it } from 'vitest';
import { BOOST_EVADE_RADIUS, LOCK_SECONDS, ROCKET_DAMAGE, stepFlarePattern } from '../../shared/combat-rules.js';
import { createAircraft, createWeapons, updatePlayerWeapons, updateShots, updateTargetLock } from './combat';
import { newFlight } from './flight';
import { createMission, stepMission } from './modes';
import type { ControlInput, Vec3 } from './types';

const idle: ControlInput = {
  turn: 0, pitch: 0, boost: false, brake: false, roll: false,
  fire: false, missile: false, rocket: false, flare: false,
};
const view = { aspect: 16 / 9, cockpit: true };
const dt = 1 / 120;

describe('Combat targeting and support', () => {
  it('charges on the reticle, keeps the same visible target, and loses it at the edge', () => {
    const flight = newFlight(0, [0, 750, 0]);
    const mission = createMission('endless', flight);
    const lead = createAircraft('lead', 'Lead', 0, [0, 750, 420], false, 0);
    const other = createAircraft('other', 'Other', 1, [210, 750, 420], false, 1);
    mission.enemies = [lead, other];

    updateTargetLock(mission, flight, 0, LOCK_SECONDS / 2, view);
    expect(mission.target).toBe(lead);
    expect(mission.lockProgress).toBeCloseTo(0.5);
    expect(updatePlayerWeapons(mission, flight, { ...idle, missile: true }, 0, dt).firedMissile).toBe(false);
    expect(mission.arms.missiles).toBe(2);
    updatePlayerWeapons(mission, flight, { ...idle, fire: true }, 0, dt);
    expect(mission.shots[0]).toMatchObject({ kind: 'tracer', assisted: false, damage: 20 });

    updateTargetLock(mission, flight, 0, LOCK_SECONDS / 2, view);
    lead.pos = [300, 750, 420];
    other.pos = [0, 750, 420];
    updateTargetLock(mission, flight, 0, dt, view);
    expect(mission.target).toBe(lead);
    expect(mission.lockProgress).toBe(1);
    expect(updatePlayerWeapons(mission, flight, { ...idle, missile: true }, 0, dt).firedMissile).toBe(true);
    expect(mission.arms).toMatchObject({ missiles: 1, rockets: 6 });
    expect(mission.shots.at(-1)).toMatchObject({ kind: 'missile', target: lead, damage: 80 });

    lead.pos = [650, 750, 250];
    updateTargetLock(mission, flight, 0, dt, view);
    expect(mission.target).toBe(other);
    expect(mission.lockProgress).toBeLessThan(1);
  });

  it('uses 100, 125, 150 and 175 HP for bot tiers and requires multiple actual hits', () => {
    const flight = newFlight(0, [0, 750, 0]);
    const mission = createMission('endless', flight);
    const enemies = (['standard', 'veteran', 'ace', 'legend'] as const).map((difficulty, index) =>
      createAircraft(String(index), difficulty, index, [index * 70, 750, 140], false, index, difficulty));
    expect(enemies.map(enemy => enemy.hp)).toEqual([100, 125, 150, 175]);
    const [target] = enemies;
    mission.enemies = [target];
    const hit = (kind: 'tracer' | 'missile', damage: number, lateral = 0) => {
      mission.shots.push({
        kind, damage, size: 4, ownerName: 'YOU', assisted: false,
        pos: [lateral, 750, 120], velocity: [0, 0, 800], life: 0.25,
      });
      updateShots(mission, flight, 0, 0.05);
      mission.shots.length = 0;
    };
    hit('tracer', 20, 8);
    expect(target.hp).toBe(100);
    hit('missile', 80);
    expect(target.hp).toBe(20);
    hit('tracer', 20);
    expect(target.hp).toBe(0);
    expect(mission.kills).toBe(1);
  });

  it('uses shared rocket damage, boost evade radius, swept ground/ally hits, and accurate flare depletion message', () => {
    expect(ROCKET_DAMAGE).toBe(95);
    expect(BOOST_EVADE_RADIUS).toBe(135);

    const flight = newFlight(0, [0, 750, 0]);
    const mission = createMission('endless', flight);
    updatePlayerWeapons(mission, flight, { ...idle, rocket: true }, 0, dt);
    expect(mission.shots.at(-1)?.damage).toBe(ROCKET_DAMAGE);

    // Swept shot tunneling past a ground target still registers a hit
    const gt = {
      id: 'gt-1', name: 'Radar', kind: 'radar' as const, pos: [0, 750, 100] as Vec3,
      hp: 100, maxHp: 100, fireCooldown: 99, destroyed: false,
    };
    mission.shots = [{
      kind: 'tracer', pos: [0, 750, 0], velocity: [0, 0, 4000], life: 1, size: 2.8, damage: 20, ownerName: 'YOU',
    }];
    mission.groundTargets = [gt];
    updateShots(mission, flight, 0, 0.05);
    expect(gt.hp).toBe(80);

    // Flare depleted message does not fire while cooldown is still active
    mission.arms.flaresLeft = 0;
    mission.arms.flare = dt * 0.5;
    mission.message = '';
    updatePlayerWeapons(mission, flight, { ...idle, flare: true }, 0, dt);
    expect(mission.message).toBe('');
    // Once cooldown is 0, pressing flare reports depleted
    mission.arms.flare = 0;
    updatePlayerWeapons(mission, flight, { ...idle, flare: true }, 0, dt);
    expect(mission.message).toBe('FLARES DEPLETED');
  });

  it.each([0, 1, 2, 3, 4])('starts airframe %i with six rockets and two missiles', plane => {
    for (const mode of ['story', 'skirmish', 'survival', 'endless', 'powers'] as const) {
      const flight = newFlight(plane, [0, 680, -720]);
      const mission = createMission(mode, flight);
      expect(mission.arms).toMatchObject({ missiles: 2, rockets: 6 });
      expect(updatePlayerWeapons(mission, flight, { ...idle, rocket: true }, 0, dt).firedRocket).toBe(true);
      expect(mission.arms).toMatchObject({ missiles: 2, rockets: 5 });
    }
  });

  it('drops three separate pods, blooms each one, and spends one flare charge', () => {
    const flight = newFlight(0, [0, 750, 0]);
    const arms = createWeapons(0);
    for (const step of [1 / 120, 1 / 40]) {
      Object.assign(arms, createWeapons(0));
      const events: Array<{ at: number; count: number }> = [];
      for (let index = 0; index * step <= 1.2; index++) {
        let count = 0;
        stepFlarePattern(arms, flight, index === 0, step, () => count++);
        if (count) events.push({ at: index * step, count });
      }
      expect(events.map(event => event.count)).toEqual([1, 7, 1, 7, 1, 7]);
      const expected = [0, 0.14, 0.44, 0.58, 0.88, 1.02];
      events.forEach((event, index) => expect(Math.abs(event.at - expected[index])).toBeLessThan(step + 1e-8));
      expect(arms.flaresLeft).toBe(arms.maxFlares - 1);
    }
  });

  it('refills missiles and flares only through the opening of a ready ring on either map', () => {
    for (const map of [0, 1]) {
      const flight = newFlight(0);
      const mission = createMission('endless', flight, { map });
      const ring = mission.rearmRings[0];
      const normal = [Math.sin(ring.yaw), 0, Math.cos(ring.yaw)];
      const point = (offset: number, height: number): Vec3 => [
        ring.pos[0] + normal[0] * offset, ring.pos[1] + height, ring.pos[2] + normal[2] * offset,
      ];
      const pass = (height: number) => {
        flight.pos = point(12, height);
        return stepMission(mission, flight, idle, map, dt, view, point(-12, height));
      };
      mission.arms.missiles = 0;
      mission.arms.flaresLeft = 0;
      expect(pass(ring.radius + 5).rearmed).toBe(false);
      expect(pass(0).rearmed).toBe(true);
      expect(mission.arms.missiles).toBe(3);
      expect(mission.arms.flaresLeft).toBe(mission.arms.maxFlares);
      mission.arms.missiles--;
      expect(pass(0).rearmed).toBe(false);
      mission.time += 16;
      expect(pass(0).rearmed).toBe(true);
    }
  });

  it('refills rockets, cools gun heat, repairs hull, and restores fuel even when missiles and flares are full', () => {
    const flight = newFlight(0);
    const mission = createMission('endless', flight, { map: 2 });
    const ring = mission.rearmRings[0];
    const normal = [Math.sin(ring.yaw), 0, Math.cos(ring.yaw)];
    const point = (offset: number): Vec3 => [
      ring.pos[0] + normal[0] * offset, ring.pos[1], ring.pos[2] + normal[2] * offset,
    ];
    mission.arms.missiles = mission.arms.maxMissiles;
    mission.arms.flaresLeft = mission.arms.maxFlares;
    mission.arms.rockets = 0;
    mission.arms.heat = 0.9;
    mission.arms.overheated = true;
    flight.fuel = 12;
    flight.lowFuel = true;
    flight.flameout = false;
    flight.hull = 40;
    flight.pos = point(12);
    const ev = stepMission(mission, flight, idle, 2, dt, view, point(-12));
    expect(ev.rearmed).toBe(true);
    expect(mission.arms.rockets).toBe(mission.arms.maxRockets);
    expect(mission.arms.heat).toBe(0);
    expect(mission.arms.overheated).toBe(false);
    expect(flight.fuel).toBe(flight.maxFuel);
    expect(flight.lowFuel).toBe(false);
    expect(flight.hull).toBe(flight.maxHull);
  });
});
