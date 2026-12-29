import { patchSize, terrainPatch } from './terrain-mesh';
import { describe, it, expect } from 'vitest';
import { flyThrough, maps, riverX, sites, turrets } from '../../shared/regions.js';
import { newFlight, SIM_STEP, stepFlight } from './flight';
import { buildSite } from './scenery';
import { PineForest, pineMesh } from './forest';
import { getLandmarkChunks } from './landmarks';
import { createMission } from './modes';
import {
  applyTerrainImpact,
  centralRefuelPosition,
  getTerrainRevision,
  height,
  resetTerrainDamage,
  respawnPosition,
  solidAt,
  terrainHeight,
} from './world';

describe('Flight regions', () => {
  it('keeps the Alder navigable, with an independent refuel point and no volcanic mesh', () => {
    expect(maps[2].name).toBe('Verdant Vale');
    for (let z = -3200; z < 3200; z += 48) expect(terrainHeight(riverX(z), z, 2)).toBeCloseTo(10);
    expect(centralRefuelPosition(2)).toEqual([0, 94, 0]);
    expect(solidAt(...centralRefuelPosition(2), 2, 10)).toBe(false);
    expect(getLandmarkChunks(2)).toEqual([]);
  });

  it('flies the whole low approach through the bridge and collides at road height', () => {
    for (const y of [85, 156]) {
      const flight = newFlight(0, [-240, y, -1300]);
      for (let i = 0; i < 1500 && flight.pos[2] < -190 && !flight.death; i++) stepFlight(flight, {}, 2, SIM_STEP);
      if (y === 85) {
        expect(flight.pos[2]).toBeGreaterThanOrEqual(-190);
        expect(flight.death).toBe(0);
      } else {
        expect(flight.death).toBeGreaterThan(0);
        expect(flight.pos[2]).toBeCloseTo(-381, -1);
      }
    }
  });

  it('leaves the castle courtyard and Glacier Vault entrance clear', () => {
    for (let y = 125; y < 580; y += 4) expect(solidAt(0, y, 0, 1, 8)).toBe(false);
    for (const t of turrets) expect(solidAt(t.x, 422, t.z, 1)).toBe(true);
  });

  it('tracks terrain damage and restores height independently on all three maps', () => {
    const x = 944,
      z = -32;
    const initial = maps.map((m) => terrainHeight(x, z, m.id));
    try {
      expect(applyTerrainImpact(x, z, 42, 37, 1, 2)).toBe(true);
      expect(terrainHeight(x, z, 2)).toBeLessThan(initial[2]);
      for (const m of [0, 1]) expect(terrainHeight(x, z, m)).toEqual(initial[m]);
    } finally {
      resetTerrainDamage();
    }
    expect(maps.map((m) => terrainHeight(x, z, m.id))).toEqual(initial);
  });

  it.each([0, 1, 2])('provides named places, capped mesh size, and safe respawns for region %i', (map) => {
    let bytes = 0;
    const names = new Set();
    for (const s of sites[map]) {
      expect(names.has(s.name)).toBe(false);
      names.add(s.name);
      const data = buildSite(s);
      bytes += data.byteLength;
      if (['peak', 'river'].includes(s.kind)) continue;
      expect(data.length).toBeGreaterThan(0);
      expect(data.length % 12).toBe(0);
      expect(data.every(Number.isFinite)).toBe(true);
      const safe = respawnPosition([s.x, s.y, s.z], map);
      expect(solidAt(...safe, map, 5)).toBe(false);
      if (s.kind === 'bridge') {
        expect(solidAt(s.x, s.y, s.z, map)).toBe(true);
        expect(solidAt(s.x, s.y - 60, s.z, map, 5)).toBe(false);
        expect(height(s.x, s.z, map)).toBeGreaterThanOrEqual(s.y);
      }
      if (['tower', 'dish', 'lab', 'light'].includes(s.kind)) expect(solidAt(s.x, s.y + 18, s.z, map)).toBe(true);
    }
    expect(bytes).toBeLessThan(1024 * 1024);
  });

  it.each(['endless', 'survival', 'skirmish', 'powers'] as const)(
    'places usable power and rearm hoops on Verdant Vale in %s',
    (mode) => {
      const flight = newFlight(0, [-240, 580, -1080]);
      const mission = createMission(mode, flight, { map: 2, superpowers: true });
      for (const g of [...mission.powerGates!, ...mission.rearmRings]) expect(solidAt(...g.pos, 2, 8)).toBe(false);
    }
  );

  it('streams fewer trees at mobile resolution and reuses the same buffer between tile changes', () => {
    const buffer = new Uint8Array(512 * 512 * 2);
    for (let i = 0; i < buffer.length; i += 2) buffer[i] = 42;
    const elev = { originX: -2048, originZ: -2048, revision: getTerrainRevision(2), buffer };
    const forest = new PineForest();
    expect(forest.update(0, 0, true, elev)).toBe(true);
    const mobile = forest.count;
    expect(mobile).toBeGreaterThan(1000);
    expect(forest.update(90, 80, true, elev)).toBe(false);
    expect(forest.update(90, 80, false, elev)).toBe(true);
    expect(forest.count).toBeGreaterThan(mobile);
    expect(forest.count * 4).toBeLessThanOrEqual(forest.instances.length);
    expect(pineMesh().indices.length / 3).toBeLessThanOrEqual(12);
  });
});

it('preserves all shared edges with less distant geometry and consistent face winding', () => {
  let previous = Infinity;
  for (const step of [1, 2, 4] as const) {
    const { indices, vertices } = terrainPatch(step);
    expect(indices.length).toBeLessThan(previous);
    previous = indices.length;
    const edge = new Set();
    let area = 0,
      minCross = Infinity;
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3,
        b = indices[i + 1] * 3,
        c = indices[i + 2] * 3;
      const cross =
        (vertices[b] - vertices[a]) * (vertices[c + 2] - vertices[a + 2]) -
        (vertices[c] - vertices[a]) * (vertices[b + 2] - vertices[a + 2]);
      minCross = Math.min(minCross, cross);
      area += cross / 2;
      for (const id of [a, b, c]) {
        const x = vertices[id],
          z = vertices[id + 2];
        if (x === 0 || z === 0 || x === patchSize || z === patchSize) edge.add(x + ',' + z);
      }
    }
    expect(area).toBe(patchSize ** 2);
    expect(minCross).toBeGreaterThan(0);
    expect(edge.size).toBe((4 * patchSize) / 8);
  }
});

describe('Fly-through architecture', () => {
  it.each([0, 1, 2])('keeps map %i clear through the breach but solid at the sides', map => {
    const { start, name } = flyThrough(map);
    const site = sites[map].find(s => s.name === name)!;
    const village = sites[map].find(s => s.kind === 'village')!;
    const flight = newFlight(2, start);
    for (let i=0; i < 8 / SIM_STEP && flight.pos[2] < site.z + 180 && !flight.death; i++) {
      stepFlight(flight, {}, map, SIM_STEP);
    }
    expect(flight.death).toBe(0);
    expect(flight.pos[2]).toBeGreaterThanOrEqual(site.z + 180);
    expect(solidAt(site.x + 90, start[1], site.z, map, 4)).toBe(true);
    expect(solidAt(site.x, site.y + (map ? 240 : 110), site.z, map, 4)).toBe(true);
    expect(solidAt(village.x - 62, village.y + 12, village.z - 46, map)).toBe(true);
  });
});
