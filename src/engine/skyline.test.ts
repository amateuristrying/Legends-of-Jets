import { describe, expect, it, vi } from 'vitest';
import { airframe } from './airframe';
import { createMission, crossesGate, SKYLINE_START, skylineRings, stepMission } from './modes';
import { newFlight, SIM_STEP, stepFlight } from './flight';
import { clamp, planes, solidAt } from './world';
import { DEFAULT_PILOT_LOG, recordTrial, loadSettings } from './storage';

describe('Skyline Sprint', () => {
  it('scores plane crossings inside the gate and rejects flybys', () => {
    const gate = skylineRings()[0];
    expect(crossesGate(gate, 0, [-620, 540, -1350], [-620, 540, -1330])).toBe(true);
    expect(crossesGate(gate, 0, [-620, 540, -1360], [-620, 540, -1350])).toBe(false);
    expect(crossesGate(gate, 0, [-620, 650, -1350], [-620, 650, -1330])).toBe(false);
  });
  it('keeps the entire approach clear and flyable with the starter jet', () => {
    for (const gate of skylineRings()) expect(solidAt(...gate.pos, 0, gate.radius)).toBe(false);
    const flight = newFlight(0, SKYLINE_START);
    const m = createMission('timetrial', flight, { timeTrialCourse: 'skyline', map: 0 });
    for (let tick = 0; tick < 45 / SIM_STEP && m.phase === 'rings'; tick++) {
      const g = m.rings[m.nextRingIndex].pos;
      const [x, y, z] = flight.pos;
      const dx = g[0] - x,
        dz = g[2] - z;
      const turn = clamp((Math.atan2(dx, dz) - flight.yaw) * 2.3, -1, 1);
      const pitch = clamp(Math.atan2(g[1] - y, Math.hypot(dx, dz)) / 0.85, -1, 1);
      const before = flight.pos;
      stepFlight(flight, { turn, pitch }, 0, SIM_STEP);
      stepMission(
        m,
        flight,
        {
          turn,
          pitch,
          boost: false,
          brake: false,
          roll: false,
          fire: false,
          missile: false,
          rocket: false,
          flare: false,
        },
        0,
        SIM_STEP,
        { cockpit: false, aspect: 1.6 },
        before
      );
    }
    expect(m.phase).toBe('complete');
    expect(m.nextRingIndex).toBe(10);
    expect(m.trialSplits).toHaveLength(10);
    expect(m.trialSplits?.at(-1)).toBe(m.time);
  });
  it('keeps the splits of the fastest completed run for each course', () => {
    const log = recordTrial(DEFAULT_PILOT_LOG, 'skyline', [1, 2, 3]);
    const slower = recordTrial(log, 'skyline', [1, 2, 4]);
    const other = recordTrial(slower, 'glacier', [2, 4, 6]);
    expect(other.bestTimeTrials).toEqual({ skyline: 3, glacier: 6 });
    expect(other.bestSplits?.skyline).toEqual([1, 2, 3]);
  });
});

describe('aircraft meshes', () => {
  for (const { id, name } of planes)
    it(name + ' has finite interleaved triangles', () => {
      const mesh = airframe(id);
      expect(mesh.length % 21).toBe(0);
      expect(mesh.length).toBeGreaterThan(5000);
      expect(mesh.every(Number.isFinite)).toBe(true);
    });
});

it('opens with the Polar Spectre while retaining other valid paint and graphics choices', () => {
  vi.stubGlobal('localStorage', {
    getItem: () =>
      JSON.stringify({
        plane: 1,
        quality: 640,
        liveries: { 0: 4, 1: 0, 2: 12, 3: -1, 4: '3' },
      }),
  });
  try {
    expect(loadSettings()).toMatchObject({ plane: 2, quality: 640, liveries: { 0: 4, 1: 0, 2: 1 } });
    expect(Object.keys(loadSettings().liveries)).toEqual(['0', '1', '2']);
  } finally {
    vi.unstubAllGlobals();
  }
});
