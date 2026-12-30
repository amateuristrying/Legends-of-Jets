import { describe, expect, it } from 'vitest';
import { BOOST_EVADE_RADIUS, cannonHeading, followLock, LOCK_SECONDS, ROCKET_DAMAGE, stepFlarePattern } from '../../shared/combat-rules.js';
import { flyThrough } from '../../shared/regions.js';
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
  it('charges on the reticle, keeps a close track, and loses it even while still on screen', () => {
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
    expect(mission.shots[0]).toMatchObject({ kind: 'tracer', assisted: false, damage: 12 });

    updateTargetLock(mission, flight, 0, LOCK_SECONDS / 2, view);
    lead.pos = [72, 750, 420];
    other.pos = [0, 750, 420];
    updateTargetLock(mission, flight, 0, dt, view);
    expect(mission.target).toBe(lead);
    expect(mission.lockProgress).toBe(1);
    expect(updatePlayerWeapons(mission, flight, { ...idle, missile: true }, 0, dt).firedMissile).toBe(true);
    expect(mission.arms).toMatchObject({ missiles: 1, rockets: 6 });
    expect(mission.shots.at(-1)).toMatchObject({ kind: 'missile', target: lead, damage: 80 });

    lead.pos = [105, 750, 420];
    updateTargetLock(mission, flight, 0, dt, view);
    expect(mission.target).toBe(other);
    expect(mission.lockProgress).toBeLessThan(1);
  });

  it('locks near the cursor, tolerates a brief slip and still requires deliberate tracking', () => {
    const flight = newFlight(2, [0, 750, 0]);
    const m = createMission('endless', flight);
    const enemy = createAircraft('lead', 'Lead', 0, [115, 750, 1000], false, 0);
    m.enemies = [enemy];
    updateTargetLock(m, flight, 0, .4, view);
    expect(m.lockProgress).toBeCloseTo(.4 / .65);
    enemy.pos[0] = 150;
    updateTargetLock(m, flight, 0, .1, view);
    expect(m.lockProgress).toBeGreaterThan(.4);
    expect(m.lockProgress).toBeLessThan(.5);
    enemy.pos[0] = 110;
    updateTargetLock(m, flight, 0, .4, view);
    expect(m.lockProgress).toBe(1);
    enemy.pos[0] = 240;
    updateTargetLock(m, flight, 0, dt, view);
    expect(m.target).toBeNull();
    enemy.pos[0] = 150;
    updateTargetLock(m, flight, 0, 1, view);
    expect(m.target).toBeNull();
  });

  it('uses the projected chase sight even when the nose points below a close contact', () => {
    const f = newFlight(2, [0, 750, 0]);
    const m = createMission('endless', f);
    m.enemies = [createAircraft('lead', 'Lead', 0, [0, 767, 82], false, 0)];
    updateTargetLock(m, f, 0, .65, { aspect: 2.16, cockpit: false });
    expect(m.lockProgress).toBe(1);
    updateTargetLock(m, f, 0, dt, view);
    expect(m.lockProgress).toBe(1);
    m.enemies[0].pos[1] += 9;
    updateTargetLock(m, f, 0, dt, view);
    expect(m.target).toBeNull();
  });

  it.each([0, 1, 2, 3, 4])('times a full burst and held-trigger restart on plane %i', type => {
    const f = newFlight(type, [0, 750, 0]);
    const m = createMission('endless', f);
    const shot = () => updatePlayerWeapons(m, f, { ...idle, fire: true }, 0, dt).firedGun;
    for (let i = 0; i < 600; i++) shot();
    expect(m.arms.heat).toBeCloseTo(.5);
    for (let i = 600; i < 1199; i++) shot();
    expect(m.arms.overheated).toBe(false);
    shot();
    expect(m.arms).toMatchObject({ heat: 1, overheated: true });
    const rounds = m.shots.length;
    for (let i = 0; i < 299; i++) shot();
    expect(m.shots).toHaveLength(rounds);
    expect(m.arms.overheated).toBe(true);
    expect(shot()).toBe(true);
    expect(m.arms).toMatchObject({ heat: 0, overheated: false, gunShots: rounds + 1 });
  });

  it('cools partial bursts without imposing a full lockout', () => {
    const f = newFlight(2, [0, 750, 0]);
    const m = createMission('endless', f);
    for (let i = 0; i < 480; i++) updatePlayerWeapons(m, f, { ...idle, fire: true }, 0, dt);
    for (let i = 0; i < 60; i++) updatePlayerWeapons(m, f, idle, 0, dt);
    expect(m.arms.heat).toBeCloseTo(.23);
    expect(updatePlayerWeapons(m, f, { ...idle, fire: true }, 0, dt).firedGun).toBe(true);
  });

  it('can track through a tower breach and immediately loses sight behind its wall', () => {
    const [x, y, z] = flyThrough(2).start;
    const flight = newFlight(0, [x, y, z + 400]);
    const mission = createMission('endless', flight, { map: 2 });
    const enemy = createAircraft('lead', 'Lead', 0, [x, y, z + 660], false, 0);
    mission.enemies = [enemy];
    updateTargetLock(mission, flight, 2, LOCK_SECONDS, view);
    expect(mission.lockProgress).toBe(1);
    flight.pos[0] += 95;
    enemy.pos[0] += 95;
    updateTargetLock(mission, flight, 2, dt, view);
    expect(mission.target).toBeNull();
    expect(mission.lockProgress).toBe(0);
  });

  it('only nudges deliberate tracking and never bends shots to a wide lead', () => {
    const f = newFlight(0, [0, 750, 0]);
    const near: Vec3 = [10, 750, 500];
    const wide: Vec3 = [50, 750, 500];
    const nose: Vec3 = [0, 0, 1];
    const right = { ...idle, turn: .25 };
    expect(followLock(idle, f, { pos: near }, 1)).toBe(idle);
    expect(followLock(right, f, { pos: near }, .98)).toBe(right);
    expect(followLock(right, f, { pos: wide }, 1)).toBe(right);
    expect(followLock(right, f, { pos: near }, 1).turn).toBeGreaterThan(.25);
    const full = followLock({ ...idle, turn: 1 }, f, { pos: near }, 1);
    expect(full.turn).toBeGreaterThan(.8);
    expect(full.turn).toBeLessThan(1);
    expect(followLock({ ...idle, turn: -.4 }, f, { pos: near }, 1).turn).toBe(-.4);
    expect(cannonHeading(nose, f.pos, { pos: near })[0]).toBeGreaterThan(0);
    expect(cannonHeading(nose, f.pos, { pos: wide })).toBe(nose);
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
});
