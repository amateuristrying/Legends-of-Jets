import { describe, expect, it, vi } from 'vitest';
import { CAMPAIGN_LEVELS } from './campaign';
import { finishFor } from './livery';
import { newFlight, SIM_STEP, stepFlight } from './flight';
import { battleSpawn } from '../../shared/combat-rules.js';
import { createMission, hasApproach, SKYLINE_START, stepMission } from './modes';
import { powerGates } from './powers';
import { DEFAULT_PILOT_LOG, loadSettings, recordTrial, saveSettings, trialRecords } from './storage';
import type { ControlInput, Vec3 } from './types';
import { add, dist3, forward, GLACIER_VAULT, planes, scale, solidAt, VOLCANO } from './world';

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

describe('Hangar flight options', () => {
  it('opens every visit on the Polar Spectre and remembers in-flight sensitivity', () => {
    let saved: string | null = null;
    vi.stubGlobal('localStorage', {
      getItem: () => saved,
      setItem: (_key: string, value: string) => { saved = value; },
    });
    try {
      const first = loadSettings();
      const plane = planes[first.plane];
      expect(plane.name).toBe('Spectre SU-27');
      expect(finishFor(plane, first.liveries[plane.id]).name).toBe('Polar');
      saveSettings({ ...first, plane: 0, liveries: { 0: 2, [plane.id]: 3 }, sensitivity: 1.6 });
      expect(loadSettings()).toMatchObject({
        plane: plane.id, liveries: { 0: 2, [plane.id]: 1 }, sensitivity: 1.6,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps old saves playable, remembers selections and rejects malformed values', () => {
    let stored = '{}';
    vi.stubGlobal('localStorage', {
      getItem: () => stored,
      setItem: (_key: string, value: string) => {
        stored = value;
      },
    });
    try {
      expect(loadSettings()).toMatchObject({ botDifficulty: 'auto', superpowers: false });
      saveSettings({ ...loadSettings(), botDifficulty: 'legend', superpowers: true });
      expect(loadSettings()).toMatchObject({ botDifficulty: 'legend', superpowers: true });
      stored = JSON.stringify({ botDifficulty: 'constructor', superpowers: 'false' });
      expect(loadSettings()).toMatchObject({ botDifficulty: 'auto', superpowers: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['story', 'skirmish', 'survival', 'endless', 'timetrial'] as const)(
    'allows a pickup in %s without replacing its objectives',
    (mode) => {
      const flight = newFlight(0, [...SKYLINE_START]);
      const settings = { levelId: 2, timeTrialCourse: 'skyline' as const };
      const standard = createMission(mode, flight, settings);
      const mission = createMission(mode, flight, { ...settings, superpowers: true, botDifficulty: 'legend' });
      expect(standard.powerGates).toBeUndefined();
      expect(mission.phase).toBe(standard.phase);
      expect(mission.rings).toEqual(standard.rings);
      expect(mission.powerGates).toHaveLength(15);
      const gate = mission.powerGates![0];
      const dir = forward(gate.yaw);
      flight.pos = add(gate.pos, scale(dir, 5));
      const result = stepMission(mission, flight, idle, 0, SIM_STEP, undefined, add(gate.pos, scale(dir, -5)));
      expect(result.power).toBe('turbo');
      expect(flight.powers?.turbo).toBe(7);
      expect(mission.nextRingIndex).toBe(0);
      for (const enemy of mission.enemies) expect(enemy.difficulty).toBe('legend');
    }
  );

  it('keeps dedicated mode enabled even when the hangar toggle is off', () => {
    const mission = createMission('powers', newFlight(0), { superpowers: false, botDifficulty: 'ace' });
    expect(mission.powerGates).toHaveLength(15);
    expect(mission.maxWaves).toBe(3);
    expect(mission.skirmishConfig?.difficulty).toBe('ace');
  });

  it('applies manual difficulty to bosses and later waves while Auto preserves progression', () => {
    const flight = newFlight(0, [0, 690, -680]);
    const boss = CAMPAIGN_LEVELS.find((l) => l.bossName)!;
    const story = createMission('story', flight, { levelId: boss.id, botDifficulty: 'standard' });
    expect(story.enemies.find((e) => e.isBoss)?.difficulty).toBe('standard');
    for (const botDifficulty of ['auto', 'legend'] as const) {
      const mission = createMission('survival', flight, { botDifficulty });
      for (let wave = 1; wave <= 5; wave++) {
        const expected =
          botDifficulty === 'legend' ? 'legend' : wave >= 5 ? 'ace' : wave >= 3 ? 'veteran' : 'standard';
        expect(mission.enemies[0].difficulty).toBe(expected);
        mission.enemies = [];
        stepMission(mission, flight, idle, 0, SIM_STEP);
      }
    }
  });

  it('keeps regular and powered records and splits separate', () => {
    const standard = recordTrial(DEFAULT_PILOT_LOG, 'skyline', [6, 14]);
    const both = recordTrial(standard, 'skyline', [4, 12], true);
    expect(trialRecords(both, false).bestTimeTrials.skyline).toBe(14);
    expect(trialRecords(both, true).bestTimeTrials.skyline).toBe(12);
    expect(trialRecords(both, true).bestSplits?.skyline).toEqual([4, 12]);
    expect(trialRecords(both, false).bestSplits?.skyline).toEqual([6, 14]);
    expect(recordTrial(both, 'skyline', [6, 13], true)).toBe(both);
  });
});

function expectDistinctBearings(origin: Vec3, gates: ReturnType<typeof powerGates>) {
  const bearings = gates.map((g) => Math.atan2(g.pos[0] - origin[0], g.pos[2] - origin[2]));
  for (const [i, a] of bearings.entries()) {
    for (const b of bearings.slice(i + 1)) {
      expect(Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))).toBeGreaterThan(0.1);
    }
  }
}

describe('Scattered power hoops', () => {
  it('spreads pickups horizontally across both maps at every campaign start', () => {
    for (const level of CAMPAIGN_LEVELS) {
      const entry = hasApproach('story', level) ? battleSpawn(level.map, 0) : null;
      const flight = newFlight(0, entry?.pos ?? level.spawnPos);
      if (entry) flight.yaw = entry.yaw;
      const mission = createMission('story', flight, { levelId: level.id, superpowers: true });
      if (level.archetype === 'dead-air') {
        expect(mission.powerGates).toEqual([]);
        for (let i = 0; i < 16 / SIM_STEP && !mission.powerGates?.length; i++) {
          stepFlight(flight, idle, level.map, SIM_STEP);
          stepMission(mission, flight, idle, level.map, SIM_STEP);
        }
      }
      const gates = mission.powerGates!;
      expect(gates).toHaveLength(15);
      expectDistinctBearings(flight.pos, gates);
      for (const [i, g] of gates.entries()) {
        expect(solidAt(...g.pos, level.map, 4)).toBe(false);
        for (const other of gates.slice(i + 1)) {
          expect(Math.hypot(g.pos[0] - other.pos[0], g.pos[2] - other.pos[2])).toBeGreaterThanOrEqual(480);
        }
        for (const checkpoint of mission.rings) {
          expect(dist3(checkpoint.pos, g.pos)).toBeGreaterThan(checkpoint.radius + g.radius);
        }
      }
    }
  });

  it('distributes all three powers instead of grouping them side by side', () => {
    const flight = newFlight(0, [0, 690, -680]);
    flight.yaw = 0.83;
    const gates = powerGates(flight, 0);
    expectDistinctBearings(flight.pos, gates);
    for (const power of ['turbo', 'shield', 'cloak'])
      expect(gates.filter((g) => g.power === power)).toHaveLength(5);
  });

  it.each(['skyline', 'caldera', 'glacier'] as const)('puts a usable bonus on the %s route', (course) => {
    const landmark = course === 'glacier' ? GLACIER_VAULT : VOLCANO;
    const pos: Vec3 =
      course === 'skyline'
        ? SKYLINE_START
        : [landmark.x, landmark.tunnelAltitude, landmark.z - (course === 'glacier' ? 420 : 436)];
    const mission = createMission('timetrial', newFlight(0, pos), { timeTrialCourse: course, superpowers: true });
    expectDistinctBearings(pos, mission.powerGates!);
    const bonus = mission.powerGates![0];
    expect(bonus.radius).toBeLessThan(50);
    expect(solidAt(...bonus.pos, course === 'glacier' ? 1 : 0, 4)).toBe(false);
    expect(mission.rings.every((r) => dist3(r.pos, bonus.pos) > r.radius + bonus.radius)).toBe(true);
  });
});
