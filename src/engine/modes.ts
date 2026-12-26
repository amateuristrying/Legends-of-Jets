import { formAmbush, stepAmbush } from '../../shared/dead-air.js';
import { powerGates, outOfRange, type Power } from './powers';
import { collectPower, crossesGate, crewPowerGates } from '../../shared/power-rules.js';
export { crossesGate } from '../../shared/power-rules.js';
import { APPROACH_SECONDS, battleSpawn, createRearmRings, DIFFICULTY_LABELS, hitSegment, rearmThroughRing, type LockView } from '../../shared/combat-rules.js';
import type {
  AircraftEntity,
  BotDifficulty,
  CampaignLevel,
  ControlInput,
  FlightState,
  GameMode,
  GroundTarget,
  MedalRank,
  MissionState,
  RingCheckpoint,
  TrialCourse,
  SkirmishConfig,
  Vec3,
} from './types';
import {
  add,
  CENTRAL_REFUEL_RADIUS,
  centralRefuelPosition,
  clamp,
  dist3,
  forward,
  GLACIER_VAULT,
  height,
  nearbyRefuelStations,
  norm,
  scale,
  sub,
  VOLCANO,
  WORLD_REFUEL_COOLDOWN,
} from './world';
import {
  updateTargetLock,
  bossProfileForName,
  createAircraft,
  createWeapons,
  stepAircraftAI,
  stepGroundTargets,
  tell,
  updatePlayerWeapons,
  updateShots,
} from './combat';
import { getCampaignLevel, RELAYS, relayPosition } from './campaign';

export const SKYLINE_START: Vec3 = [-620, 540, -1640];

export function skylineRings(): RingCheckpoint[] {
  // A straight lead-in followed by progressively tighter changes in direction.
  return [
    [-620,540,-1340],[-620,540,-1030],[-490,565,-710],[-290,630,-420],
    [-100,665,-100],[165,600,190],[260,525,510],[130,490,810],
    [-120,530,1070],[-200,590,1390],
  ].map(([x,y,z],i)=>({id:i+1,pos:[x,y,z],radius: i<4 ? 92 : 78,passed:false}));
}

export function gateYaw(rings: RingCheckpoint[], index: number): number {
  const entry = (rings[index - 1] ?? rings[index]).pos;
  const exit = (rings[index + 1] ?? rings[index]).pos;
  return Math.atan2(exit[0]-entry[0], exit[2]-entry[2]);
}

export function buildCalderaRings(): RingCheckpoint[] {
  const vy = VOLCANO.tunnelAltitude;
  const vx = VOLCANO.x;
  const vz = VOLCANO.z;
  const outsideY = Math.max(vy + 35, height(vx + 390, vz + 160, 0) + 55);
  return [
    { id: 1, pos: [vx, vy, vz - 320], radius: 44, passed: false },
    { id: 2, pos: [vx, vy, vz - 150], radius: 44, passed: false },
    { id: 3, pos: [vx + 65, vy + 10, vz], radius: 48, passed: false },
    { id: 4, pos: [vx + 220, vy, vz], radius: 44, passed: false },
    { id: 5, pos: [vx + 390, outsideY, vz + 160], radius: 52, passed: false },
    { id: 6, pos: [vx, vy, vz + 320], radius: 44, passed: false },
    { id: 7, pos: [vx - 70, vy + 8, vz], radius: 48, passed: false },
    { id: 8, pos: [vx - 260, vy, vz], radius: 44, passed: false },
  ];
}

export function buildGlacierRings(): RingCheckpoint[] {
  const gy = GLACIER_VAULT.tunnelAltitude;
  const gx = GLACIER_VAULT.x;
  const gz = GLACIER_VAULT.z;
  const outsideY = Math.max(gy + 85, height(gx + 160, gz + 260, 1) + 55);
  return [
    { id: 1, pos: [gx, gy, gz - 300], radius: 46, passed: false },
    { id: 2, pos: [gx, gy, gz - 120], radius: 46, passed: false },
    { id: 3, pos: [gx + 75, gy + 12, gz], radius: 50, passed: false },
    { id: 4, pos: [gx + 240, gy, gz], radius: 46, passed: false },
    { id: 5, pos: [gx + 160, outsideY, gz + 260], radius: 54, passed: false },
    { id: 6, pos: [gx, gy, gz + 290], radius: 46, passed: false },
    { id: 7, pos: [gx - 65, gy + 10, gz], radius: 50, passed: false },
    { id: 8, pos: [gx - 240, gy, gz], radius: 46, passed: false },
  ];
}

function buildCanyonRings(
  count: number,
  map: number,
  lowCeiling?: number,
  anchorPos?: Vec3
): RingCheckpoint[] {
  const rings: RingCheckpoint[] = [];
  const baseX = anchorPos ? anchorPos[0] : map === 1 ? -580 : 560;
  const baseZ = anchorPos ? anchorPos[2] + 260 : -540;
  for (let i = 0; i < count; i++) {
    const z = baseZ + i * 240;
    const x = baseX + Math.sin(i * 0.85) * 180;
    const ground = height(x, z, map);
    const y = lowCeiling ? Math.min(ground + lowCeiling - 45, ground + 115) : ground + 120 + (i % 3) * 35;
    rings.push({ id: i + 1, pos: [x, Math.max(95, y), z], radius: 52, passed: false });
  }
  return rings;
}

function buildGroundTargets(level: CampaignLevel): GroundTarget[] {
  if (level.archetype === 'defense') {
    const station = RELAYS[0];
    const sx = station.pos[0];
    const sz = station.pos[2];
    return [
      {
        id: 'ridge-station',
        name: station.name,
        kind: 'relay',
        pos: [sx, height(sx, sz, level.map) + 8, sz],
        hp: 260,
        maxHp: 260,
        fireCooldown: 99,
        friendly: true,
        destroyed: false,
      },
    ];
  }
  const count = level.groundTargets ?? 0;
  const targets: GroundTarget[] = [];
  if (count <= 0) return targets;

  if (level.archetype === 'tunnel') {
    const center = level.map === 0 ? VOLCANO : GLACIER_VAULT;
    const offsets: Vec3[] = [
      [0, center.tunnelAltitude, -170],
      [170, center.tunnelAltitude, 0],
      [0, center.tunnelAltitude, 170],
      [-170, center.tunnelAltitude, 0],
    ];
    for (let i = 0; i < Math.min(count, offsets.length); i++) {
      targets.push({
        id: `core-${i + 1}`,
        name: `${level.map === 0 ? 'Magma' : 'Vault'} Core ${i + 1}`,
        kind: 'core',
        pos: [center.x + offsets[i][0], offsets[i][1], center.z + offsets[i][2]],
        hp: 110,
        maxHp: 110,
        fireCooldown: 99,
        destroyed: false,
      });
    }
    return targets;
  }

  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2 + 0.4;
    const radius = 520 + (i % 2) * 320;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const y = height(x, z, level.map) + 8;
    const kind: GroundTarget['kind'] =
      level.archetype === 'relay-blitz'
        ? 'relay'
        : i % 2 === 0
          ? 'radar'
          : 'aa';
    targets.push({
      id: `gt-${i + 1}`,
      name:
        kind === 'relay'
          ? `Blackout Relay ${i + 1}`
          : kind === 'radar'
            ? `Radar Dome ${i + 1}`
            : `AA Battery ${i + 1}`,
      kind,
      pos: [x, y, z],
      hp: kind === 'relay' ? 120 : 140,
      maxHp: kind === 'relay' ? 120 : 140,
      fireCooldown: 3 + i * 1.1,
      destroyed: false,
    });
  }
  return targets;
}

export function hasApproach(mode: GameMode, level?: CampaignLevel) {
  return mode === 'survival' || mode === 'skirmish' || mode === 'powers' || mode === 'crew' ||
    (mode === 'story' && level !== undefined && ['dogfight', 'boss', 'survival'].includes(level.archetype));
}

function sendFormation(planes: AircraftEntity[], map: number, team: number) {
  planes.forEach((plane, i) => {
    const lane = team === 0 ? (i % 2 ? 1 : -1) * (1 + Math.floor(i / 2)) * 105
      : (i - (planes.length - 1) / 2) * 190;
    const { pos, yaw } = battleSpawn(map, team, lane);
    plane.pos = pos;
    plane.yaw = yaw;
    plane.pos[1] += (i % 3 - 1) * 24;
  });
}

// Reinforcements enter from whichever end of the diagonal is farther away.
function sendReinforcements(mission: MissionState, flight: FlightState, map: number) {
  const side = dist3(flight.pos, battleSpawn(map, 0).pos) > dist3(flight.pos, battleSpawn(map, 1).pos) ? 0 : 1;
  sendFormation(mission.enemies, map, side);
}

function spawnEnemyWave(
  flight: FlightState,
  count: number,
  difficulty: BotDifficulty,
  waveNum: number,
  boss?: { name: string; plane: number; difficulty?: BotDifficulty }
): AircraftEntity[] {
  const list: AircraftEntity[] = [];
  for (let i = 0; i < count; i++) {
    const pos = add(flight.pos, [
      (i - (count - 1) / 2) * 80,
      ((i % 3) - 1) * 30,
      560 + i * 45,
    ]);
    list.push(
      createAircraft(
        `enemy-w${waveNum}-${i}`,
        `Obsidian-${waveNum}${i + 1}`,
        i % 3,
        pos,
        false,
        i,
        difficulty
      )
    );
  }
  if (boss) {
    const bPos = add(flight.pos, [0, 55, 680]);
    const bossProfile = bossProfileForName(boss.name);
    const bossHp =
      bossProfile === 'sovereign'
        ? 380
        : bossProfile === 'volley'
          ? 330
          : bossProfile === 'razor'
            ? 310
            : bossProfile === 'stealth'
              ? 280
              : 260;
    list.push(
      createAircraft(`boss-${boss.name}`, boss.name, boss.plane, bPos, false, count, boss.difficulty ?? 'ace', {
        isBoss: true,
        bossProfile,
        hp: bossHp,
      })
    );
  }
  return list;
}

function spawnRearmRing(flight: FlightState, map: number): RingCheckpoint {
  const ahead = add(flight.pos, scale(forward(flight.yaw), 420));
  const y = Math.max(height(ahead[0], ahead[2], map) + 110, 190);
  return { id: 99, pos: [ahead[0], y, ahead[2]], radius: 58, passed: false, isRearm: true };
}

// Start wingmen alongside the player. Hostiles deploy from the opposing corner.
function startPowerWave(mission: MissionState, flight: FlightState, cfg: SkirmishConfig) {
  const [team, count] = cfg.preset.split('v').map(Number);
  const position = (distance: number, lateral: number, vertical: number): Vec3 => {
    const front = forward(flight.yaw);
    const point = add(add(flight.pos, scale(front,distance)), scale(forward(flight.yaw + Math.PI / 2), lateral));
    point[1] = Math.max(height(point[0],point[2],cfg.map) + 130, clamp(point[1]+vertical,350,830));
    return point;
  };
  mission.powerGates = powerGates(flight, cfg.map);
  mission.allies = Array.from({length:team-1}, (_,i) => {
    const wingman = createAircraft('wing-' + i, i ? 'VIPER-2' : 'KESTREL', i+1,
      position(-60, i ? 95 : -95, 20), true, i, cfg.difficulty);
    wingman.yaw = flight.yaw;
    return wingman;
  });
  mission.enemies = spawnEnemyWave(flight,count,cfg.difficulty,mission.wave);
  mission.phaseTime = 0;
  mission.arms = createWeapons(flight.type, mission.wave === 1 ? 'start' : 'full');
  mission.shots = [];
  mission.target = null;
  mission.lockProgress = 0;
  tell(mission, mission.wave === 1 ? 'PICK A HOOP • Fly through the center' : 'NEXT WAVE • Weapons reloaded');
}

export function createMission(
  mode: GameMode,
  flight: FlightState,
  opts?: {
    levelId?: number;
    teachEvade?: boolean;
    skirmish?: SkirmishConfig;
    botDifficulty?: BotDifficulty | 'auto';
    superpowers?: boolean;
    timeTrialCourse?: TrialCourse;
    map?: number;
  }
): MissionState {
  const difficulty = opts?.botDifficulty === 'auto' ? undefined : opts?.botDifficulty;
  const map = opts?.map ?? opts?.skirmish?.map ??
    (mode === 'story' ? getCampaignLevel(opts?.levelId ?? 1).map : Number(opts?.timeTrialCourse === 'glacier'));
  const base: MissionState = {
    mode,
    botDifficulty: difficulty,
    phase: 'free-flight',
    time: 0,
    phaseTime: 0,
    kills: 0,
    groundKills: 0,
    wave: 1,
    maxWaves: 1,
    signal: false,
    chosenRelay: null,
    allies: [],
    enemies: [],
    groundTargets: [],
    rings: [],
    nextRingIndex: 0,
    rearmRings: createRearmRings(map, height),
    shots: [],
    effects: [],
    arms: createWeapons(flight.type),
    target: null,
    lockProgress: 0,
    message: '',
    flash: 0,
    shake: 0,
    hitMarker: 0,
    damageFlash: 0,
    event: 0,
    killFeed: [],
    ceilingViolationTime: 0,
    timeLimitRemaining: null,
    refuelCooldown: 0,
    worldRefuelReadyAt: {},
    triggeredBeats: new Set(),
  };

  // Wait until course geometry exists before placing the optional pickups.
  function configuredMission() {
    if (hasApproach(mode, base.level)) {
      base.approachUntil = APPROACH_SECONDS;
      sendFormation(base.enemies, map, 1);
      sendFormation(base.allies, map, 0);
    }
    if (opts?.superpowers && !base.powerGates) {
      if (base.phase === 'ambush') base.powerGates = [];
      else base.powerGates = mode === 'crew' ? crewPowerGates(map, height)
        : powerGates(flight,map,base.rings,base.level?.ceilingLimit);
    }
    return base;
  }

  if (mode === 'story') {
    const level = getCampaignLevel(opts?.levelId ?? 1);
    base.levelId = level.id;
    base.level = level;
    base.maxWaves = level.waves ?? 1;
    base.timeLimitRemaining = level.timeLimitSec ?? null;

    if (level.archetype === 'dead-air') {
      base.phase = 'ambush';
      base.allies = [-1, 1].map((side, i) =>
        createAircraft(
          `wing-${i + 2}`,
          `WING ${i === 0 ? 'TWO' : 'THREE'}`,
          i,
          add(flight.pos, [side * 60, 1, 46]),
          true,
          i,
          'standard'
        )
      );
      base.enemies = spawnEnemyWave(flight, 5, difficulty ?? 'standard', 1);
      base.intro = { teach: opts?.teachEvade ?? true };
      formAmbush(base.enemies, flight);
    } else {
      base.phase = level.archetype === 'recon-rings' || level.archetype === 'low-ceiling' ? 'rings' : 'combat';
      for (let i = 0; i < level.allyCount; i++) {
        const isEscort = level.archetype === 'escort';
        base.allies.push(
          createAircraft(
            `ally-${i + 1}`,
            isEscort ? `CARGO-${i + 1}` : i === 0 ? 'KESTREL' : `WING-${i + 2}`,
            isEscort ? 1 : 2,
            add(flight.pos, [(i % 2 === 0 ? -1 : 1) * 70, 5, 65 + i * 35]),
            true,
            i,
            'veteran',
            { isEscortTarget: isEscort }
          )
        );
      }
      if (level.archetype === 'escort') {
        base.extractionPos = [520, Math.max(280, height(520, 1450, level.map) + 95), 1450];
      }
      base.enemies = spawnEnemyWave(
        flight,
        level.enemyCount,
        difficulty ?? level.difficulty,
        1,
        level.bossName ? { name: level.bossName, plane: level.bossPlane ?? 2, difficulty } : undefined
      );
      base.groundTargets = buildGroundTargets(level);
      if (level.ringCount) {
        base.rings =
          level.id === 26
            ? buildCalderaRings()
            : buildCanyonRings(level.ringCount, level.map, level.ceilingLimit, level.spawnPos);
      }
      if (level.archetype === 'survival') {
        base.rings = [spawnRearmRing(flight, level.map)];
      }
    }
    const firstBeat = level.script.find((b) => b.trigger === 'start');
    if (firstBeat) {
      base.triggeredBeats.add('start');
      tell(base, `${firstBeat.speaker} • ${firstBeat.line}`);
    }
    return configuredMission();
  }

  if (mode === 'skirmish' || mode === 'powers') {
    const cfg: SkirmishConfig = {
      map,
      atmosphere: 'day',
      difficulty: 'veteran',
      preset: '2v2',
      ...opts?.skirmish,
    };
    if (difficulty) cfg.difficulty = difficulty;
    base.skirmishConfig = cfg;
    base.phase = 'combat';
    if (mode === 'powers') {
      base.maxWaves = 3;
      startPowerWave(base, flight, cfg);
      return configuredMission();
    }
    const counts = { '1v1': [0, 1], '1v3': [0, 3], '2v2': [1, 2], '3v3': [2, 3] }[cfg.preset];
    for (let i = 0; i < counts[0]; i++) {
      base.allies.push(
        createAircraft(
          `wing-${i + 1}`,
          i === 0 ? 'KESTREL' : `VIPER-${i + 1}`,
          (i + 1) % 3,
          add(flight.pos, [(i % 2 === 0 ? -1 : 1) * 75, 10, 50]),
          true,
          i,
          cfg.difficulty
        )
      );
    }
    base.enemies = spawnEnemyWave(flight, counts[1], cfg.difficulty, 1);
    tell(base, `TEAM BATTLE ${cfg.preset.toUpperCase()} • ${DIFFICULTY_LABELS[cfg.difficulty].toUpperCase()} BOTS`);
    return configuredMission();
  }

  if (mode === 'timetrial') {
    const course = opts?.timeTrialCourse ?? 'caldera';
    base.timeTrialCourse = course;
    base.phase = 'rings';
    base.trialSplits = [];
    base.rings = course === 'skyline' ? skylineRings() : course === 'caldera' ? buildCalderaRings() : buildGlacierRings();
    tell(
      base,
      course === 'skyline' ? 'SKYLINE • Follow the gold gates. The next turn is marked in white.' :
      course === 'caldera'
        ? 'CALDERA TIME TRIAL • Thread all 8 volcanic rings!'
        : 'GLACIER VAULT TRIAL • Thread all 8 arctic rings!'
    );
    return configuredMission();
  }

  if (mode === 'survival') {
    base.phase = 'combat';
    base.maxWaves = 999;
    base.enemies = spawnEnemyWave(flight, 3, difficulty ?? 'standard', 1);
    base.rings = [spawnRearmRing(flight, opts?.map ?? 0)];
    tell(base, 'WAVE 1 • Survive & fly through green rings to rearm');
    return configuredMission();
  }

  return configuredMission();
}

export function selectRelay(mission: MissionState, id: string | undefined): void {
  if (!id || mission.phase !== 'relay' || !RELAYS.some((r) => r.id === id)) return;
  mission.chosenRelay = id;
}

export function computeRank(elapsed: number, parTime: number, hullRatio: number): MedalRank {
  const integrity = clamp(hullRatio, 0, 1);
  if (elapsed <= parTime * 0.85 && integrity >= 0.75) return 'S';
  if (elapsed <= parTime * 1.15 && integrity >= 0.45) return 'A';
  if (elapsed <= parTime * 1.5 && integrity > 0) return 'B';
  return 'C';
}

// UI time advances during the one-second freeze. Slow only the simulation
// for the next seven seconds so steering and flare input remain responsive.
export function lessonFrame(mission: MissionState, dt: number) {
  if (!mission.lesson) return dt;
  const lesson = mission.lesson;
  const previous = lesson.elapsed;
  lesson.elapsed += dt;
  const clock = (t: number) => Math.min(7, Math.max(0, t - 1)) * 0.48 + Math.max(0, t - 8);
  return clock(lesson.elapsed) - clock(previous);
}

export interface StepMissionEvents {
  firedGun: boolean;
  firedMissile: boolean;
  firedRocket: boolean;
  firedFlare: boolean;
  hitEnemy: boolean;
  killedEnemy: boolean;
  airKillsDelta: number;
  groundKillsDelta: number;
  hitPlayer: boolean;
  power?: Power;
  ringPassed: boolean;
  rearmed: boolean;
  phaseChanged: boolean;
}

export function stepMission(
  mission: MissionState,
  flight: FlightState,
  command: ControlInput,
  map: number,
  dt: number,
  lockView: LockView = { aspect: 16 / 9, cockpit: false },
  previousPos: Vec3 = flight.pos
): StepMissionEvents {
  const phaseBefore = mission.phase;
  mission.time += dt;
  mission.phaseTime += dt;
  mission.flash = Math.max(0, mission.flash - dt);
  mission.shake = Math.max(0, mission.shake - dt * 1.8);
  mission.hitMarker = Math.max(0, mission.hitMarker - dt);
  mission.damageFlash = Math.max(0, mission.damageFlash - dt);
  mission.refuelCooldown = Math.max(0, mission.refuelCooldown - dt);

  if (flight.recovered) {
    mission.arms = createWeapons(flight.type);
    mission.shots = mission.shots.filter((s) => s.kind !== 'enemyMissile' || s.target !== flight);
    tell(mission, 'RESPAWN COMPLETE • Systems & weapons restored');
  }

  // Player low-hull smoke VFX
  if (flight.death <= 0 && !flight.powers?.cloak && flight.hull < flight.maxHull * 0.42 && mission.effects.length < 320 && Math.random() < dt * 18) {
    mission.effects.push({
      kind: flight.hull < flight.maxHull * 0.22 ? 'fire' : 'smoke',
      pos: [flight.pos[0], flight.pos[1], flight.pos[2]],
      velocity: [0, 5, 0],
      life: 0.5,
      size: 4.2,
    });
  }

  let power: Power | undefined;
  if (mission.powerGates && mission.phase !== 'ambush' && mission.mode !== 'crew' && mission.phase !== 'complete' &&
      mission.phase !== 'failed' && !flight.death && !flight.recovered) {
    if (!mission.powerGates.length || outOfRange(mission.powerGates, flight)) {
      mission.powerGates = powerGates(flight,map,mission.rings,mission.level?.ceilingLimit);
    }
    power = collectPower(mission.powerGates,flight,previousPos,mission.time);
    if (power) {
      mission.pickup = { power, at: mission.time };
      if (mission.mode === 'powers') mission.message = '';
      if (power === 'cloak') {
        for (const shot of mission.shots) {
          if (shot.target === flight) { shot.target = null; shot.decoyed = true; }
        }
      }
    }
  }
  if (mission.phase === 'ambush') stepAmbush(mission, flight, tell);

  updateTargetLock(mission, flight, map, dt, lockView);
  const holdingFire = mission.phase === 'ambush' || mission.time < (mission.approachUntil ?? 0) - 1e-6;
  const wEvents = updatePlayerWeapons(mission, flight,
    holdingFire ? {
      ...command, fire: false, rocket: false, missile: false,
      flare: command.flare && (mission.phase !== 'ambush' || Boolean(mission.intro?.launched && (!mission.lesson || mission.lesson.range <= 640))),
    } : command, map, dt);

  for (const ally of mission.allies) {
    if (mission.phase !== 'ambush') stepAircraftAI(ally, mission, flight, map, dt);
  }
  for (const enemy of mission.enemies) {
    stepAircraftAI(enemy, mission, flight, map, dt);
  }
  stepGroundTargets(mission, flight, map, dt);
  const sEvents = updateShots(mission, flight, map, dt);
  if (sEvents.hitPlayer && mission.intro && mission.phase === 'ambush') mission.intro.hit = true;
  if (mission.target && (mission.target.hp <= 0 || ('destroyed' in mission.target && mission.target.destroyed))) {
    mission.target = null;
    mission.lockProgress = 0;
  }

  // Active Volcano (Map 0) rising ember & volcanic smoke plume particles at [0, 0]
  if (
    map === 0 &&
    mission.effects.length < 220 &&
    dist3(flight.pos, [VOLCANO.x, VOLCANO.tunnelAltitude, VOLCANO.z]) < 2800 &&
    Math.random() < dt * 11
  ) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * 88;
    const isEmber = Math.random() < 0.58;
    mission.effects.push({
      kind: isEmber ? (Math.random() < 0.5 ? 'spark' : 'fire') : 'smoke',
      pos: [VOLCANO.x + Math.cos(a) * r, 58 + Math.random() * 14, VOLCANO.z + Math.sin(a) * r],
      velocity: [(Math.random() - 0.5) * 14, isEmber ? 42 + Math.random() * 34 : 32 + Math.random() * 24, (Math.random() - 0.5) * 14],
      life: isEmber ? 2.4 + Math.random() * 1.4 : 4.2 + Math.random() * 1.8,
      size: isEmber ? 4.5 + Math.random() * 3.5 : 14 + Math.random() * 10,
    });
  }

  for (const item of mission.effects) {
    item.pos = add(item.pos, scale(item.velocity, dt));
    item.life -= dt;
  }
  mission.effects = mission.effects.filter((e) => e.life > 0);

  // Scripted time/half-kills beats
  if (mission.level && mission.phase !== 'complete' && mission.phase !== 'failed') {
    for (const beat of mission.level.script) {
      const key = `${beat.trigger}-${beat.timeSec ?? 0}`;
      if (mission.triggeredBeats.has(key)) continue;
      if (beat.trigger === 'time' && beat.timeSec !== undefined && mission.time >= beat.timeSec) {
        mission.triggeredBeats.add(key);
        tell(mission, `${beat.speaker} • ${beat.line}`);
      } else if (
        beat.trigger === 'half-kills' &&
        mission.kills + mission.groundKills >= Math.max(2, Math.floor((mission.level.enemyCount + (mission.level.groundTargets ?? 0)) / 2))
      ) {
        mission.triggeredBeats.add(key);
        tell(mission, `${beat.speaker} • ${beat.line}`);
      }
    }
  }

  // Time limit check
  if (
    mission.timeLimitRemaining !== null &&
    mission.phase !== 'complete' &&
    mission.phase !== 'failed'
  ) {
    mission.timeLimitRemaining = Math.max(0, mission.timeLimitRemaining - dt);
    if (mission.timeLimitRemaining <= 0) {
      mission.phase = 'failed';
      tell(mission, 'MISSION FAILED • Time limit expired');
    }
  }

  // Low-ceiling check (Level 5)
  if (
    mission.level?.ceilingLimit &&
    mission.phase === 'rings' &&
    flight.death <= 0
  ) {
    const agl = flight.pos[1] - height(flight.pos[0], flight.pos[2], map);
    if (agl > mission.level.ceilingLimit) {
      mission.ceilingViolationTime += dt;
      if (mission.ceilingViolationTime > 4.5) {
        tell(mission, 'RADAR LOCK! Drop below ' + mission.level.ceilingLimit + 'm AGL!');
        mission.ceilingViolationTime = 2;
      }
    } else {
      mission.ceilingViolationTime = Math.max(0, mission.ceilingViolationTime - dt);
    }
  }

  const hullRatio = flight.hull / Math.max(1, flight.maxHull);

  // Immediate Mission Failed transition on hull 0 / terrain impact in story, timetrial, survival
  if (
    (mission.mode === 'story' || mission.mode === 'timetrial' || mission.mode === 'survival') &&
    mission.phase !== 'complete' &&
    mission.phase !== 'failed' &&
    (flight.hull <= 0 || flight.death > 0)
  ) {
    mission.phase = 'failed';
    tell(mission, 'MISSION FAILED • Aircraft destroyed');
  }

  // Central Volcano Refuel & Rearm Station (all maps & all modes)
  let rearmed = false;
  if (
    flight.death <= 0 &&
    mission.phase !== 'complete' &&
    mission.phase !== 'failed' &&
    mission.refuelCooldown <= 0 &&
    dist3(flight.pos, centralRefuelPosition(map)) <= CENTRAL_REFUEL_RADIUS
  ) {
    const freshArms = createWeapons(flight.type, 'full');
    flight.fuel = flight.maxFuel;
    flight.lowFuel = false;
    flight.flameout = false;
    flight.hull = flight.maxHull;
    mission.arms.missiles = freshArms.missiles;
    mission.arms.rockets = freshArms.rockets;
    mission.arms.flaresLeft = freshArms.flaresLeft;
    mission.arms.heat = 0;
    mission.arms.overheated = false;
    mission.refuelCooldown = 4.0;
    rearmed = true;
    tell(mission,
      map === 2 ? 'ALDER RIVER DEPOT • Refueled, repaired and rearmed' :
      map === 1 ? 'GLACIER VAULT DEPOT • Fuel 100%, Hull repaired & Weapons rearmed!' :
      'VOLCANO CORE DEPOT • Fuel 100%, Hull repaired & Weapons rearmed!');
  }

  if (flight.death <= 0 && !flight.recovered && mission.phase !== 'complete' && mission.phase !== 'failed' &&
      rearmThroughRing(mission.rearmRings, mission.arms, previousPos, flight.pos, mission.time, flight)) {
    rearmed = true;
    tell(mission, 'REARM CHECKPOINT • Fuel, hull, missiles, rockets and flares refilled');
  }

  // Procedural world aerial refuel outposts (so pilots can roam across the infinite map)
  if (
    flight.death <= 0 &&
    !flight.recovered &&
    mission.mode !== 'timetrial' &&
    mission.phase !== 'complete' &&
    mission.phase !== 'failed'
  ) {
    const readyMap = (mission.worldRefuelReadyAt ??= {});
    const stationKeys = Object.keys(readyMap);
    if (stationKeys.length > 64) {
      for (const k of stationKeys) {
        if (readyMap[k] <= mission.time) delete readyMap[k];
      }
    }
    for (const station of nearbyRefuelStations(flight.pos[0], flight.pos[2], map, 2400)) {
      if ((readyMap[station.id] ?? 0) > mission.time) continue;
      if (!hitSegment(station.pos, previousPos, flight.pos, station.radius)) continue;
      const freshArms = createWeapons(flight.type, 'full');
      flight.fuel = flight.maxFuel;
      flight.lowFuel = false;
      flight.flameout = false;
      flight.hull = flight.maxHull;
      mission.arms.missiles = freshArms.missiles;
      mission.arms.rockets = freshArms.rockets;
      mission.arms.flaresLeft = freshArms.flaresLeft;
      mission.arms.heat = 0;
      mission.arms.overheated = false;
      readyMap[station.id] = mission.time + WORLD_REFUEL_COOLDOWN;
      rearmed = true;
      tell(mission, 'REFUEL OUTPOST • Fuel 100%, Hull repaired & Weapons rearmed!');
      break;
    }
  }

  // Ring / Rearm ring collisions
  let ringPassed = false;
  if (flight.death <= 0 && mission.rings.length > 0 && mission.phase !== 'failed') {
    if (mission.phase === 'rings') {
      const nextRing = mission.rings[mission.nextRingIndex];
      const passed = nextRing && (mission.timeTrialCourse === 'skyline'
        ? crossesGate(nextRing,gateYaw(mission.rings,mission.nextRingIndex),previousPos,flight.pos)
        : dist3(flight.pos, nextRing.pos) <= nextRing.radius);
      if (passed && !nextRing.passed) {
        nextRing.passed = true;
        mission.nextRingIndex++;
        mission.trialSplits?.push(mission.time);
        ringPassed = true;
        const best = mission.trialBestSplits?.[mission.nextRingIndex-1];
        const split = best ? mission.time - best : 0;
        const comparison = best ? ` · ${split > 0 ? '+' : ''}${split.toFixed(2)}s vs best` : '';
        tell(mission, `CHECKPOINT ${mission.nextRingIndex} / ${mission.rings.length}${comparison}`);
        if (mission.nextRingIndex >= mission.rings.length) {
          mission.phase = 'complete';
          mission.rank = computeRank(mission.time, mission.level?.parTimeSec ?? (mission.timeTrialCourse === 'skyline' ? 32 : 95), hullRatio);
          tell(mission, `COURSE COMPLETE • ${mission.time.toFixed(1)}s`);
        }
      }
    } else {
      // Mid-air rearm/repair rings in Survival
      for (const ring of mission.rings) {
        if (ring.isRearm && !ring.passed && dist3(flight.pos, ring.pos) <= ring.radius) {
          ring.passed = true;
          ringPassed = true;
          rearmed = true;
          flight.hull = flight.maxHull;
          flight.fuel = flight.maxFuel;
          flight.lowFuel = false;
          flight.flameout = false;
          mission.arms = createWeapons(flight.type, 'full');
          tell(mission, 'REARM RING • Fuel, hull, missiles and flares restored!');
        }
      }
    }
  }

  // Phase completion logic per mode
  if (mission.mode === 'story' && mission.level && mission.phase !== 'failed') {
    const lvl = mission.level;
    if (lvl.archetype === 'dead-air') {
      if (mission.phase === 'combat' && mission.enemies.length === 0) {
        mission.phase = 'jammed';
        mission.phaseTime = 0;
        tell(mission, 'RADIO JAMMED • Command cannot hear you');
      } else if (mission.phase === 'jammed' && mission.phaseTime >= 2.2) {
        mission.phase = 'relay';
        mission.phaseTime = 0;
        tell(mission, 'THREE RELAYS FOUND • Choose one on the map (1/2/3)');
      } else if (mission.phase === 'relay' && !flight.death) {
        const next = RELAYS.find((r) => r.id === mission.chosenRelay);
        if (next) {
          const delta = sub(flight.pos, relayPosition(next, map));
          if (Math.hypot(delta[0], delta[2]) <= 105 && Math.abs(delta[1]) <= 155) {
            mission.signal = true;
            mission.phase = 'complete';
            mission.rank = computeRank(mission.time, lvl.parTimeSec, hullRatio);
            tell(mission, 'SIGNAL RESTORED • ' + next.name);
          }
        }
      }
    } else if (mission.phase === 'combat') {
      const activeGround = mission.groundTargets.filter((g) => !g.destroyed && !g.friendly).length;
      const friendlyStationLost = mission.groundTargets.some((g) => g.friendly && g.destroyed);
      const enemiesClear = mission.enemies.length === 0;
      const groundClear = activeGround === 0;
      const escortSurvivors = mission.allies.filter((a) => a.isEscortTarget);
      const escortExtracted =
        !mission.extractionPos ||
        escortSurvivors.some(
          (a) => a.extracted || dist3(a.pos, mission.extractionPos!) <= 140
        );

      if (lvl.archetype === 'defense' && friendlyStationLost) {
        mission.phase = 'failed';
        tell(mission, 'MISSION FAILED • Ridge Station destroyed');
      } else if (lvl.archetype === 'escort' && escortSurvivors.length === 0) {
        mission.phase = 'failed';
        tell(mission, 'MISSION FAILED • Escort flight lost');
      } else if (enemiesClear && groundClear) {
        if (mission.wave < mission.maxWaves) {
          mission.wave++;
          const diff: BotDifficulty =
            mission.botDifficulty ?? (mission.wave >= 3 ? 'ace' : lvl.difficulty);
          mission.enemies = spawnEnemyWave(flight, lvl.enemyCount, diff, mission.wave);
          if (mission.approachUntil) sendReinforcements(mission, flight, map);
          if (lvl.archetype === 'survival') {
            mission.rings = [spawnRearmRing(flight, map)];
          }
          tell(mission, `WAVE ${mission.wave} / ${mission.maxWaves} INBOUND`);
        } else if (lvl.archetype === 'escort' && !escortExtracted) {
          if (!mission.triggeredBeats.has('escort-enroute')) {
            mission.triggeredBeats.add('escort-enroute');
            tell(mission, 'CARGO-1 • Skies clear! Escorting to extraction waypoint.');
          }
        } else {
          mission.phase = 'complete';
          mission.rank = computeRank(mission.time, lvl.parTimeSec, hullRatio);
          const doneBeat = lvl.script.find((b) => b.trigger === 'complete');
          tell(
            mission,
            doneBeat ? `${doneBeat.speaker} • ${doneBeat.line}` : `MISSION COMPLETE • ${lvl.title}`
          );
        }
      }
    }
  } else if ((mission.mode === 'skirmish' || mission.mode === 'powers') && mission.phase === 'combat') {
    if (!mission.enemies.length && flight.death <= 0) {
      if (mission.mode === 'powers' && mission.wave < mission.maxWaves && mission.skirmishConfig) {
        mission.wave++;
        startPowerWave(mission, flight, mission.skirmishConfig);
        sendReinforcements(mission, flight, map);
      } else {
        mission.phase = 'complete';
        mission.rank = computeRank(mission.time, 120, hullRatio);
        tell(mission, mission.mode === 'powers' ? 'VICTORY • All three waves cleared' : 'TEAM BATTLE VICTORY • All hostiles splashed');
      }
    }
  } else if (mission.mode === 'survival' && mission.phase === 'combat') {
    if (mission.enemies.length === 0) {
      mission.wave++;
      const count = Math.min(8, 2 + mission.wave);
      const diff: BotDifficulty =
        mission.botDifficulty ?? (mission.wave >= 5 ? 'ace' : mission.wave >= 3 ? 'veteran' : 'standard');
      mission.enemies = spawnEnemyWave(flight, count, diff, mission.wave);
      sendReinforcements(mission, flight, map);
      mission.rings = [spawnRearmRing(flight, map)];
      tell(mission, `WAVE ${mission.wave} • ${count} ${DIFFICULTY_LABELS[diff].toUpperCase()} HOSTILES · Rearm ring deployed`);
    }
  }

  return {
    power,
    ...wEvents,
    ...sEvents,
    ringPassed,
    rearmed,
    phaseChanged: mission.phase !== phaseBefore,
  };
}
