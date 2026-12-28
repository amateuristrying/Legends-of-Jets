import { DIFFICULTY_LABELS } from '../../shared/combat-rules.js';
import { finishCount } from './livery';
import type { GameSettings, KeyBindings, MedalRank, PilotLog } from './types';
import { clamp, maps, planes } from './world';

const SETTINGS_KEY = 'legends-flight-v2';
const LOG_KEY = 'legends-pilot-log-v1';

export const SENSITIVITY_RANGE = { min: 0.5, max: 2, step: 0.1 } as const;
const SPECTRE = 2;
const POLAR = 1;

export const DEFAULT_BINDINGS: KeyBindings = {
  climb: 'w',
  dive: 's',
  left: 'a',
  right: 'd',
  boost: 'shift',
  brake: 'b',
  roll: 'e',
  view: ' ',
  gun: 'g',
  missile: 'm',
  rocket: 'x',
  flare: 'f',
  map: 'r',
};

export const DEFAULT_SETTINGS: GameSettings = {
  botDifficulty: 'auto',
  superpowers: false,
  liveries: { [SPECTRE]: POLAR },
  map: 0,
  atmosphere: 'day',
  night: false,
  plane: SPECTRE,
  quality: 'auto',
  sound: true,
  music: true,
  volume: 0.45,
  musicVolume: 0.35,
  pointer: false,
  mouseAim: false,
  invert: false,
  flightModel: 'arcade',
  sensitivity: 1.0,
  repository: 'https://github.com/amateuristrying/Legends-of-Jets',
  bindings: { ...DEFAULT_BINDINGS },
};

export const DEFAULT_PILOT_LOG: PilotLog = {
  flightSeconds: 0,
  totalKills: 0,
  totalGroundKills: 0,
  totalSorties: 0,
  campaignProgress: {},
  bestTimeTrials: {},
  bestSurvivalWave: 0,
  bestSurvivalKills: 0,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));

export function loadSettings(): GameSettings {
  const result: GameSettings = {
    ...DEFAULT_SETTINGS,
    liveries: { ...DEFAULT_SETTINGS.liveries },
    bindings: { ...DEFAULT_BINDINGS },
  };
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    if (typeof raw.superpowers === 'boolean') result.superpowers = raw.superpowers;
    if (typeof raw.botDifficulty === 'string' && Object.hasOwn(DIFFICULTY_LABELS,raw.botDifficulty)) {
      result.botDifficulty = raw.botDifficulty;
    }
    // Each page load opens on the Polar Spectre. Other aircraft keep their paint.
    if (isRecord(raw.liveries)) {
      for(const plane of planes){
        if (plane.id === SPECTRE) continue;
        const finish=raw.liveries[plane.id];
        if(Number.isInteger(finish) && (finish as number)>=0 && (finish as number)<finishCount) result.liveries[plane.id]=finish as number;
      }
    }
    if (typeof raw.map === 'number' && maps[raw.map]) result.map = raw.map;
    if (['day', 'golden', 'night', 'storm', 'aurora'].includes(raw.atmosphere)) {
      result.atmosphere = raw.atmosphere;
    }
    if (typeof raw.night === 'boolean') result.night = raw.night;
    if (['auto', 480, 640, 800, 1280, 1920].includes(raw.quality)) result.quality = raw.quality;
    if (typeof raw.sound === 'boolean') result.sound = raw.sound;
    if (typeof raw.music === 'boolean') result.music = raw.music;
    if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) result.volume = clamp(raw.volume, 0, 1);
    if (typeof raw.musicVolume === 'number' && Number.isFinite(raw.musicVolume)) result.musicVolume = clamp(raw.musicVolume, 0, 1);
    if (typeof raw.pointer === 'boolean') result.pointer = raw.pointer;
    if (typeof raw.mouseAim === 'boolean') result.mouseAim = raw.mouseAim;
    if (typeof raw.invert === 'boolean') result.invert = raw.invert;
    if (raw.flightModel === 'arcade' || raw.flightModel === 'sim-lite') {
      result.flightModel = raw.flightModel;
    }
    if (typeof raw.sensitivity === 'number' && Number.isFinite(raw.sensitivity)) result.sensitivity = clamp(raw.sensitivity, SENSITIVITY_RANGE.min, SENSITIVITY_RANGE.max);
    if (typeof raw.repository === 'string') result.repository = raw.repository;
    if (isRecord(raw.bindings)) {
      for (const k of Object.keys(DEFAULT_BINDINGS) as Array<keyof KeyBindings>) {
        if (typeof raw.bindings[k] === 'string' && raw.bindings[k].length > 0) {
          result.bindings[k] = raw.bindings[k].toLowerCase();
        }
      }
    }
  } catch {
    /* localStorage unavailable */
  }
  return result;
}

export function saveSettings(settings: GameSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* ignore quota/privacy errors */
  }
}

export function loadPilotLog(): PilotLog {
  const result: PilotLog = {
    ...DEFAULT_PILOT_LOG,
    campaignProgress: {},
    bestTimeTrials: {},
  };
  try {
    const raw = JSON.parse(localStorage.getItem(LOG_KEY) || '{}');
    if (raw.missileLessonSeen === true) result.missileLessonSeen = true;
    if (typeof raw.flightSeconds === 'number' && Number.isFinite(raw.flightSeconds)) result.flightSeconds = raw.flightSeconds;
    if (typeof raw.totalKills === 'number' && Number.isFinite(raw.totalKills)) result.totalKills = raw.totalKills;
    if (typeof raw.totalGroundKills === 'number' && Number.isFinite(raw.totalGroundKills)) result.totalGroundKills = raw.totalGroundKills;
    if (typeof raw.totalSorties === 'number' && Number.isFinite(raw.totalSorties)) result.totalSorties = raw.totalSorties;
    if (isRecord(raw.campaignProgress)) {
      result.campaignProgress = raw.campaignProgress as PilotLog['campaignProgress'];
    }
    if (isRecord(raw.bestTimeTrials)) {
      result.bestTimeTrials = raw.bestTimeTrials as PilotLog['bestTimeTrials'];
    }
    if (isRecord(raw.poweredTrials) && isRecord(raw.poweredTrials.bestTimeTrials)) {
      result.poweredTrials = raw.poweredTrials as PilotLog['poweredTrials'];
    }
    if (isRecord(raw.bestSplits)) result.bestSplits = raw.bestSplits as PilotLog['bestSplits'];
    if (typeof raw.bestSurvivalWave === 'number' && Number.isFinite(raw.bestSurvivalWave)) result.bestSurvivalWave = raw.bestSurvivalWave;
    if (typeof raw.bestSurvivalKills === 'number' && Number.isFinite(raw.bestSurvivalKills)) result.bestSurvivalKills = raw.bestSurvivalKills;
  } catch {
    /* localStorage unavailable */
  }
  return result;
}

export function savePilotLog(log: PilotLog): void {
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(log));
  } catch {
    /* ignore */
  }
}

export function resetPilotLog(): PilotLog {
  const fresh: PilotLog = {
    ...DEFAULT_PILOT_LOG,
    campaignProgress: {},
    bestTimeTrials: {},
  };
  savePilotLog(fresh);
  return fresh;
}

const RANK_SCORE: Record<MedalRank, number> = { S: 4, A: 3, B: 2, C: 1 };

export function recordCampaignClear(
  log: PilotLog,
  levelId: number,
  elapsedSec: number,
  rank: MedalRank
): PilotLog {
  const prev = log.campaignProgress[levelId];
  const updated: PilotLog = {
    ...log,
    campaignProgress: {
      ...log.campaignProgress,
      [levelId]: {
        completed: true,
        bestTime: prev ? Math.min(prev.bestTime, elapsedSec) : elapsedSec,
        rank: prev && RANK_SCORE[prev.rank] > RANK_SCORE[rank] ? prev.rank : rank,
      },
    },
  };
  savePilotLog(updated);
  return updated;
}

export function countClearedLevels(log: PilotLog): number {
  return Object.values(log.campaignProgress).filter((r) => r.completed).length;
}

export function isPlaneUnlocked(planeId: number, log: PilotLog): boolean {
  const spec = planes[planeId];
  if (!spec || !spec.unlockRequirement) return true;
  const req = spec.unlockRequirement;
  const cleared = countClearedLevels(log);
  if (req.minCampaignCleared !== undefined && cleared >= req.minCampaignCleared) return true;
  if (req.minTotalKills !== undefined && log.totalKills >= req.minTotalKills) return true;
  return false;
}

export function findNewlyUnlockedPlanes(before: PilotLog, after: PilotLog): number[] {
  return planes
    .filter((p) => !isPlaneUnlocked(p.id, before) && isPlaneUnlocked(p.id, after))
    .map((p) => p.id);
}

export function trialRecords(log: PilotLog, powered: boolean): NonNullable<PilotLog['poweredTrials']> {
  return powered ? log.poweredTrials ?? { bestTimeTrials: {} } : log;
}

export function recordTrial(log: PilotLog, course: import('./types').TrialCourse, splits: number[], powered = false): PilotLog {
  const time = splits.at(-1);
  const records = trialRecords(log, powered);
  if (!time || time >= (records.bestTimeTrials[course] ?? Infinity)) return log;
  const updated = {
    bestTimeTrials: { ...records.bestTimeTrials, [course]: time },
    bestSplits: { ...records.bestSplits, [course]: [...splits] },
  };
  return powered ? { ...log, poweredTrials: updated } : { ...log, ...updated };
}
