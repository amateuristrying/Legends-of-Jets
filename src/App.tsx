import { hangarDusk } from './engine/lighting';
import { FlightHelp } from './components/FlightHelp';
import { FlightResolution } from './engine/resolution';
import { PhotoMode } from './components/PhotoMode';
import { drawFlightCues } from './engine/instruments';
import { TouchControls } from './components/TouchControls';
import { battleSpawn, CREW_RESCUE_SECONDS, DIFFICULTY_LABELS, STARTING_AMMO } from '../shared/combat-rules.js';
import { RegionChart } from './components/RegionChart';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AtmospherePreset,
  BotDifficulty,
  ControlInput,
  FlightState,
  GameMode,
  GameSettings,
  MissionState,
  PilotLog,
  SkirmishConfig,
  TrialCourse,
  Vec3,
} from './engine/types';
import {
  centralRefuelPosition,
  clamp,
  GLACIER_VAULT,
  height,
  maps,
  nearbyRefuelStations,
  planes,
  pruneTrail,
  recordTrailSample,
  resetTerrainDamage,
  solidAt,
  VOLCANO,
  wingtipPositions,
} from './engine/world';
import { cameraAt, Renderer, type CameraState, type RenderObject, type RenderTrail, type TrailSample } from './engine/renderer';
import {
  FullscreenButton,
  FullscreenOptions,
  rememberFullscreenGuide,
  RotateScreen,
  showInitialFullscreenGuide,
  useLandscape,
} from './components/DisplayMode';
import { POWER_NAMES, POWERS, POWER_DURATION } from './engine/powers';
import { rescueShot } from './engine/rescue';
import { RESCUE_DURATION, interpolateFlight, newFlight, SIM_STEP, stepFlight, views } from './engine/flight';
import { advanceFlightCamera, sampleFlightCamera, photoCamera, DEFAULT_PHOTO } from './engine/flight-camera';
import { drawCockpit } from './engine/cockpit';
import { drawCombatHud, Radar } from './engine/radar';
import { BOSS_PROFILE_LABELS, missileWarning } from './engine/combat';
import { CAMPAIGN_LEVELS, getCampaignLevel, RELAYS, relayPosition } from './engine/campaign';
import { createMission, hasApproach, lessonFrame, selectRelay, stepMission, gateYaw, SKYLINE_START } from './engine/modes';
import { TacticalAudio } from './engine/audio';
import { Soundtrack } from './engine/soundtrack';
import {
  findNewlyUnlockedPlanes,
  isPlaneUnlocked,
  loadPilotLog,
  loadSettings,
  recordCampaignClear,
  recordTrial,
  trialRecords,
  resetPilotLog,
  savePilotLog,
  saveSettings,
} from './engine/storage';
import { CrewClient, type CrewSnapshot } from './engine/crew';
import { CREW_STEP, CrewPrediction, CrewTimeline, sampleCrewEntities, sampleCrewPilot } from './engine/crew-sync';
import { Hangar, modeNames } from './components/Hangar';
import { GameLoading, useGameMotion } from './components/game-motion';
import { CampaignModal } from './components/CampaignModal';
import { CrewModal } from './components/CrewModal';
import { SettingsModal } from './components/SettingsModal';
import { PilotLogModal } from './components/PilotLogModal';

const RETRY_SECONDS = RESCUE_DURATION * .48;
type ModalId =
  | null
  | 'maps'
  | 'planes'
  | 'settings'
  | 'campaign'
  | 'help'
  | 'fullscreen'
  | 'skirmish'
  | 'powers'
  | 'timetrial'
  | 'pilotlog'
  | 'crew'
  | 'pause'
  | 'photo'
  | 'debrief'
  | 'crew-results';

interface HudSnapshot {
  speed: number;
  altitude: number;
  clearance: number;
  groundPct: number;
  altPct: number;
  hull: number;
  maxHull: number;
  dead: boolean;
  rescue?: number;
  powers?: FlightState['powers'];
  stalling: boolean;
  fuelPct: number;
  fuelBurnRate: number;
  lowFuel: boolean;
  flameout: boolean;
  heat: number;
  overheated: boolean;
  missiles: number;
  maxMissiles: number;
  rockets: number;
  locked: boolean;
  flareText: string;
  flaresLeft: number;
  kills: number;
  hostilesLeft: number;
  missileAlert: boolean;
  lesson?: MissionState['lesson'];
  objective: string;
  radio: string;
  phase: MissionState['phase'];
  chosenRelay: string | null;
  killFeed: MissionState['killFeed'];
  timeLimit: number | null;
  crewClock?: string;
  crewScore?: string;
  crewOutside?: number | null;
  crewConnected: boolean;
  pingMs: number | null;
  boss: { name: string; hp: number; maxHp: number; profileLabel?: string; overdrive?: boolean } | null;
}

const INITIAL_HUD: HudSnapshot = {
  speed: 0,
  altitude: 0,
  clearance: 0,
  groundPct: 0,
  altPct: 0,
  hull: 100,
  maxHull: 100,
  dead: false,
  stalling: false,
  fuelPct: 100,
  fuelBurnRate: 1,
  lowFuel: false,
  flameout: false,
  heat: 0,
  overheated: false,
  ...STARTING_AMMO,
  maxMissiles: planes[0].missiles,
  locked: false,
  flareText: 'READY',
  flaresLeft: 4,
  kills: 0,
  hostilesLeft: 0,
  missileAlert: false,
  objective: '',
  radio: '',
  phase: 'free-flight',
  chosenRelay: null,
  killFeed: [],
  timeLimit: null,
  crewConnected: true,
  pingMs: null,
  boss: null,
};

function formatBindingKey(key: string): string {
  if (key === ' ') return 'Space';
  if (key === 'shift') return 'Shift';
  if (key === 'control') return 'Ctrl';
  if (key.startsWith('arrow')) return key.slice(5).replace(/^\w/, (c) => c.toUpperCase());
  return key.length === 1 ? key.toUpperCase() : key.replace(/^\w/, (c) => c.toUpperCase());
}

function buildFlightHelpText(s: GameSettings, hasGamepad: boolean): string {
  const b = s.bindings;
  const moveKeys = `${formatBindingKey(b.climb)}${formatBindingKey(b.left)}${formatBindingKey(b.dive)}${formatBindingKey(b.right)}`;
  const steer = s.mouseAim
    ? `Mouse-Aim + ${moveKeys} steer`
    : s.pointer
      ? `Pointer + ${moveKeys} steer`
      : hasGamepad
        ? `Stick / ${moveKeys} fly`
        : `${moveKeys} fly`;
  const boost = hasGamepad ? `${formatBindingKey(b.boost)}/RT` : formatBindingKey(b.boost);
  const brake = hasGamepad ? `${formatBindingKey(b.brake)}/LT` : formatBindingKey(b.brake);
  const gun = hasGamepad ? `${formatBindingKey(b.gun)}/LMB/A` : `${formatBindingKey(b.gun)}/LMB`;
  const missile = hasGamepad ? `${formatBindingKey(b.missile)}/B` : formatBindingKey(b.missile);
  const rocket = hasGamepad ? `${formatBindingKey(b.rocket)}/RMB/RB` : `${formatBindingKey(b.rocket)}/RMB`;
  const flare = hasGamepad ? `${formatBindingKey(b.flare)}/X` : formatBindingKey(b.flare);
  return `${steer} · ${boost} boost · ${brake} brake · ${formatBindingKey(b.roll)} roll · ${formatBindingKey(b.view)} view · ${gun} gun · ${missile} missile · ${rocket} rocket · ${flare} flare · ${formatBindingKey(b.map)} map`;
}

function activeGamepad() {
  try {
    return navigator.getGamepads?.().find(pad=>pad?.connected);
  } catch {
    // Embedded previews can disable the gamepad permission.
    return undefined;
  }
}

export const App: React.FC = () => {
  const blocked = useLandscape();
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const pickupRemaining = useRef(0);
  const uiRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const radarCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [settings, setSettings] = useState<GameSettings>(() => loadSettings());
  const [pilotLog, setPilotLog] = useState<PilotLog>(() => loadPilotLog());
  const [scene, setScene] = useState<'hangar' | 'flight'>('hangar');
  const [modeIndex, setModeIndex] = useState(0);
  const [playOnRotate, setPlayOnRotate] = useState(false);
  const orbit = useRef(0);
  const alpine = useRef<HTMLDivElement>(null);
  const photo = useRef({...DEFAULT_PHOTO});
  const savePhoto = useRef(false);
  const stick = useRef<[number,number]>([0,0]);
  const [needsMusicTap, setNeedsMusicTap] = useState(false);
  const lastAudio = useRef({sound:true,music:true});
  const [modal, setModal] = useState<ModalId>(() => showInitialFullscreenGuide() ? 'fullscreen' : null);
  const [loading, setLoading] = useState(true);
  const [loadStatus, setLoadStatus] = useState('Preparing terrain and aircraft…');
  const [loadProgress, setLoadProgress] = useState(0);
  const [toastMsg, setToastMsg] = useState<string>('');
  const [mapVisible, setMapVisible] = useState(true);
  const [viewIndex, setViewIndex] = useState(0);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [trialCount,setTrialCount] = useState(0);
  const trialReady = useRef(0);
  const [newlyUnlockedPlanes, setNewlyUnlockedPlanes] = useState<number[]>([]);
  const [hasGamepad, setHasGamepad] = useState(()=>Boolean(activeGamepad()));
  const [skirmishCfg, setSkirmishCfg] = useState<SkirmishConfig>({
    map: 0,
    atmosphere: 'day',
    difficulty: 'veteran',
    preset: '2v2',
  });

  useGameMotion(uiRef, scene, modal, loading, settings.plane);

  // Mutable simulation refs for zero-overhead 120Hz loop
  const settingsRef = useRef(settings);
  const pilotLogRef = useRef(pilotLog);
  const sceneStateRef = useRef(scene);
  const modalRef = useRef(modal);
  const mapVisibleRef = useRef(mapVisible);
  const viewRef = useRef(viewIndex);

  settingsRef.current = settings;
  pilotLogRef.current = pilotLog;
  sceneStateRef.current = scene;
  modalRef.current = modal;
  mapVisibleRef.current = mapVisible;
  viewRef.current = viewIndex;

  const rendererRef = useRef<Renderer | null>(null);
  const radarRef = useRef<Radar | null>(null);
  const audioRef = useRef<TacticalAudio | null>(null);
  const musicRef = useRef<Soundtrack | null>(null);
  const crewRef = useRef<CrewClient | null>(null);
  if (!crewRef.current) crewRef.current = new CrewClient();

  const flightRef = useRef<FlightState>(newFlight(0));
  const prevFlightRef = useRef<FlightState>(newFlight(0));
  const missionRef = useRef<MissionState | null>(null);
  const trailRef = useRef<TrailSample[]>([]);
  const lastTrailRef = useRef(-1);
  const simTimeRef = useRef(0);
  const keysRef = useRef<Set<string>>(new Set());
  const pressedRef = useRef<Set<string>>(new Set());
  const prevPadButtonsRef = useRef({ missile: false, rocket: false, flare: false, roll: false, view: false });
  const rollQueuedRef = useRef(false);
  const pointerRef = useRef<[number, number] | null>(null);

  const cameraProgressRef = useRef<number | null>(null);

  // Crew sync refs
  const crewLatestRef = useRef<CrewSnapshot | null>(null);
  const crewTimelineRef = useRef(new CrewTimeline());
  const crewPredictionRef = useRef(new CrewPrediction());
  const crewSyncedRef = useRef<CrewSnapshot | null>(null);
  const crewReceivedRef = useRef(0);
  const crewIdRef = useRef<string | null>(null);
  const crewConnectedRef = useRef(true);

  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 2600);
  }, []);
  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  const updateSettings = useCallback((patch: Partial<GameSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const activateAudio = useCallback((fromGesture = true, prepareOnly = false) => {
    if ((blockedRef.current && !prepareOnly) || document.hidden) return;
    const music = musicRef.current;
    if (!prepareOnly) music?.sync();
    if (!settingsRef.current.sound && !music?.needsGain && !audioRef.current) return;
    try {
      const audio = (audioRef.current ??= new TacticalAudio());
      audio.resume(fromGesture);
      // Leave the streaming element independent while Web Audio is blocked.
      if (!prepareOnly && audio.context.state === 'running') music?.connectVolume(audio.context);
    } catch {
      /* audio optional */
    }
  }, []);

  // Start before the first terrain frame. Rotation and visibility changes don't
  // always count as interaction, so also retry on the first real tap or key.
  React.useLayoutEffect(() => {
    const element = document.querySelector<HTMLAudioElement>('#soundtrack');
    if (!element) return;
    const music = (musicRef.current ??= new Soundtrack(element, setNeedsMusicTap));
    const onGesture = (event: Event) => {
      // Let the speaker's click handler unlock OR mute, never both in one tap.
      if (event.target instanceof Element && event.target.closest('[data-audio-toggle]')) return;
      activateAudio(event.type !== 'pointerdown' || (event as PointerEvent).pointerType !== 'touch');
    };
    const recover = () => {
      music.sync();
      if (!document.hidden && !blockedRef.current) audioRef.current?.resume();
    };
    const onPageHide = (event: PageTransitionEvent) => {
      music.pause();
      if (event.persisted) {
        if (audioRef.current?.context.state === 'running') {
          void audioRef.current.context.suspend().catch(() => {});
        }
      } else {
        audioRef.current?.dispose();
        audioRef.current = null;
      }
    };
    document.addEventListener('visibilitychange', recover);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', recover);
    window.addEventListener('focus', recover);
    const gestures = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'];
    for (const event of gestures) window.addEventListener(event, onGesture, { capture: true, passive: true });
    return () => {
      for (const event of gestures) window.removeEventListener(event, onGesture, true);
      document.removeEventListener('visibilitychange', recover);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', recover);
      window.removeEventListener('focus', recover);
      music.pause();
      // Suspend rather than close so StrictMode remounts reuse the context connected to musicRef.
      if (audioRef.current?.context.state === 'running') {
        void audioRef.current.context.suspend().catch(() => {});
      }
    };
  }, [activateAudio]);

  React.useLayoutEffect(() => {
    musicRef.current?.update(settingsRef.current, scene === 'flight', blocked);
    if (!blocked && !document.hidden && (settings.sound || settings.music)) audioRef.current?.resume();
  }, [blocked, scene, settings.music, settings.musicVolume, settings.sound]);

  const activeMap = useCallback((): number => {
    const m = missionRef.current;
    if (sceneStateRef.current === 'flight' && m) {
      if (m.mode === 'crew' && crewLatestRef.current) return crewLatestRef.current.rules.map;
      if (m.mode === 'story' && m.level) return m.level.map;
      if (m.skirmishConfig) return m.skirmishConfig.map;
      if (m.mode === 'endless' && m.flightRegion !== undefined) return m.flightRegion;
      if (m.mode === 'timetrial') return m.timeTrialCourse === 'glacier' ? 1 : 0;
    }
    return settingsRef.current.map;
  }, []);

  const activeAtmosphere = useCallback((): AtmospherePreset => {
    const m = missionRef.current;
    if (sceneStateRef.current === 'flight' && m) {
      if (m.mode === 'crew' && crewLatestRef.current) {
        return crewLatestRef.current.rules.night ? 'night' : 'day';
      }
      if (m.mode === 'story' && m.level) return m.level.atmosphere;
      if (m.skirmishConfig) return m.skirmishConfig.atmosphere;
    }
    return settingsRef.current.atmosphere;
  }, []);

  const launchMode = useCallback(
    (
      mode: GameMode,
      opts?: {
        river?: boolean;
        caldera?: boolean;
        glacier?: boolean;
        levelId?: number;
        skirmish?: SkirmishConfig;
        timeTrialCourse?: TrialCourse;
      }
    ) => {
      if (!rendererRef.current) return;
      pickupRemaining.current = modalRef.current === 'debrief' && missionRef.current?.mode === mode &&
        flightRef.current.death > 0 ? RETRY_SECONDS : 0;
      setModal(null);
      if (mode !== 'crew') crewRef.current?.disconnect();
      activateAudio();

      const lvl = mode === 'story' ? getCampaignLevel(opts?.levelId ?? 1) : undefined;
      const map =
        mode === 'crew' && crewLatestRef.current
          ? crewLatestRef.current.rules.map
          : mode === 'story' && lvl
            ? lvl.map
            : (mode === 'skirmish' || mode === 'powers') && opts?.skirmish
              ? opts.skirmish.map
              : mode === 'timetrial'
                ? opts?.timeTrialCourse === 'glacier'
                  ? 1
                  : 0
                : opts?.river ? 2 : opts?.glacier
                  ? 1
                  : opts?.caldera
                    ? 0
                    : settingsRef.current.map;

      resetTerrainDamage();

      let position: Vec3;
      const entry = hasApproach(mode, lvl) && mode !== 'crew' ? battleSpawn(map, 0) : null;
      if (entry) {
        position = entry.pos;
      } else if (mode === 'story' && lvl) {
        position = [...lvl.spawnPos] as Vec3;
      } else if (opts?.timeTrialCourse === 'skyline') {
        position = [...SKYLINE_START];
      } else if (opts?.caldera || opts?.timeTrialCourse === 'caldera') {
        position = [VOLCANO.x, VOLCANO.tunnelAltitude, VOLCANO.z - 436];
      } else if (opts?.glacier || opts?.timeTrialCourse === 'glacier') {
        position = [GLACIER_VAULT.x, GLACIER_VAULT.tunnelAltitude, GLACIER_VAULT.z - 420];
      } else if (opts?.river) {
        position = [-240, 85, -1300];
      } else {
        position = map === 2 ? [-236, 370, -1430] : map === 0 ? [0, 560, -1460] : [-290, 580, -1050];
      }

      rendererRef.current.prepare(map, position[0], position[2]);
      const ownCrew =
        mode === 'crew' && crewLatestRef.current
          ? crewLatestRef.current.pilots.find((p) => p.id === crewIdRef.current)
          : null;

      const ownSpec = ownCrew ? (planes[ownCrew.flight.type] ?? planes[0]) : null;
      const crewFuelCap = ownSpec ? ownSpec.fuelCapacity : 240;
      const crewHullCap = ownCrew?.flight.maxHull ?? ownSpec?.hull ?? 100;
      const f = ownCrew
        ? {
            ...ownCrew.flight,
            maxHull: crewHullCap,
            fuel: ownCrew.flight.fuel ?? crewFuelCap,
            maxFuel: ownCrew.flight.maxFuel ?? crewFuelCap,
            fuelBurnRate: ownCrew.flight.fuelBurnRate ?? 1,
            lowFuel: ownCrew.flight.lowFuel ?? false,
            flameout: ownCrew.flight.flameout ?? false,
            stalling: ownCrew.flight.stalling ?? false,
            gLoad: ownCrew.flight.gLoad ?? 1,
          }
        : newFlight(settingsRef.current.plane, position);
      if (entry) f.yaw = entry.yaw;
      flightRef.current = f;
      prevFlightRef.current = { ...f, pos: [...f.pos] as Vec3 };
      setNewlyUnlockedPlanes([]);

      const m = createMission(mode, f, {
        teachEvade: !pilotLogRef.current.missileLessonSeen,
        superpowers: mode === 'crew' ? crewLatestRef.current?.rules.superpowers : settingsRef.current.superpowers,
        botDifficulty: mode === 'crew' ? crewLatestRef.current?.rules.difficulty : settingsRef.current.botDifficulty,
        levelId: opts?.levelId,
        skirmish: opts?.skirmish,
        timeTrialCourse: opts?.timeTrialCourse,
        map,
      });
      m.flightRegion = map;
      m.routeStart = opts?.river ? 'river' : opts?.caldera ? 'caldera' : opts?.glacier ? 'glacier' : undefined;
      if(m.timeTrialCourse) {
        const records = trialRecords(pilotLogRef.current, Boolean(m.powerGates));
        m.trialBest = records.bestTimeTrials[m.timeTrialCourse];
        m.trialBestSplits = records.bestSplits?.[m.timeTrialCourse];
      }
      if (opts?.river) {
        m.message = 'ALDER RIVER • Fly under the bridge, then bank right with the river';
      } else if (opts?.caldera) {
        m.message = 'ASHMOUTH CALDERA • Enter at 137 m · B airbrake · Four cardinal exits';
      } else if (opts?.glacier) {
        m.message = 'GLACIER VAULT • Enter at 124 m · Four crystalline tunnels + skylight';
      }
      missionRef.current = m;
      crewSyncedRef.current = null;
      crewPredictionRef.current.reset();
      simTimeRef.current = 0;
      trialReady.current = mode === 'timetrial' ? 2.4 : 0;
      setTrialCount(Math.ceil(trialReady.current/.8));
      trailRef.current = [];
      lastTrailRef.current = -1;
      keysRef.current.clear();
      pressedRef.current.clear();
      rollQueuedRef.current = false;
      pointerRef.current = null;
      stick.current = [0,0];
      radarRef.current?.reset();
      cameraProgressRef.current = 0;
      setViewIndex(0);
      setMapVisible(true);
      setScene('flight');

      setPilotLog((prev) => {
        const next = { ...prev, totalSorties: prev.totalSorties + 1 };
        savePilotLog(next);
        return next;
      });
    },
    [activateAudio]
  );

  const relaunchMission = useCallback(
    (m: MissionState) => {
      launchMode(m.mode, {
        levelId: m.levelId,
        skirmish: m.skirmishConfig,
        timeTrialCourse: m.timeTrialCourse,
        caldera: m.routeStart === 'caldera',
        glacier: m.routeStart === 'glacier',
        river: m.routeStart === 'river',
      });
    },
    [launchMode]
  );

  const openPanel = useCallback((panel: ModalId) => {
    if (panel === 'skirmish' || panel === 'powers') {
      const { map, atmosphere, botDifficulty } = settingsRef.current;
      setSkirmishCfg(prev => ({
        ...prev, map, atmosphere,
        difficulty: botDifficulty === 'auto' ? 'veteran' : botDifficulty,
      }));
    }
    setModal(panel);
  }, []);

  const playSelected = useCallback(() => {
    switch (modeNames[modeIndex]) {
      case 'Survival': return launchMode('survival');
      case 'Free Flight': return launchMode('endless');
      case 'Superpowers': return openPanel('powers');
      case 'Time Trials': return openPanel('timetrial');
      case 'Team Battle': return openPanel('skirmish');
    }
  }, [modeIndex, launchMode, openPanel]);

  // A portrait launch is a single intent. Only consume it after the renderer
  // has drawn its first landscape frame, never when returning to a live match.
  useEffect(() => {
    if (!playOnRotate || blocked || loading || modal === 'fullscreen') return;
    setPlayOnRotate(false);
    if (scene === 'hangar' && !modal) playSelected();
  }, [playOnRotate, blocked, loading, scene, modal, playSelected]);

  const returnToHangar = useCallback((keepLobby = false) => {
    trailRef.current = [];
    lastTrailRef.current = -1;
    resetTerrainDamage();
    setNewlyUnlockedPlanes([]);
    setScene('hangar');
    if (!keepLobby) crewRef.current?.disconnect();
    setModal(null);
  }, []);

  useEffect(() => {
    const syncPad = () => {
      setHasGamepad(Boolean(activeGamepad()));
    };
    window.addEventListener('gamepadconnected', syncPad);
    window.addEventListener('gamepaddisconnected', syncPad);
    return () => {
      window.removeEventListener('gamepadconnected', syncPad);
      window.removeEventListener('gamepaddisconnected', syncPad);
    };
  }, []);

  // Instantiate Radar when flight HUD mounts #radar and dispose cleanly on hangar return
  useEffect(() => {
    if (scene !== 'flight' || !radarCanvasRef.current) {
      radarRef.current?.dispose();
      radarRef.current = null;
      return;
    }
    const radar = new Radar(radarCanvasRef.current);
    radarRef.current = radar;
    return () => {
      radar.dispose();
      if (radarRef.current === radar) radarRef.current = null;
    };
  }, [scene]);

  const cycleView = useCallback(() => {
    if (sceneStateRef.current !== 'flight' || modalRef.current) return;
    setViewIndex((v) => (v + 1) % views.length);
  }, []);

  useEffect(() => crewRef.current!.startPresence(), []);

  // Wire Crew WebSocket callbacks
  useEffect(() => {
    const crew = crewRef.current!;
    crew.onFrame = (snapshot, id) => {
      if (!id || !snapshot.pilots.some((p) => p.id === id)) return;
      const previous = crewLatestRef.current;
      const isNew =
        !previous ||
        previous.matchId !== snapshot.matchId ||
        (previous.phase === 'finished' && snapshot.phase === 'playing') ||
        sceneStateRef.current !== 'flight' ||
        missionRef.current?.mode !== 'crew';
      if (!isNew && previous && snapshot.sequence <= previous.sequence) return;
      if (isNew && snapshot.phase === 'playing') crewTimelineRef.current.reset();
      crewIdRef.current = id;
      crewLatestRef.current = snapshot;
      const received = performance.now();
      crewReceivedRef.current = received;
      crewTimelineRef.current.push(snapshot, received / 1000);
      if (snapshot.phase === 'playing' && isNew) launchMode('crew');
    };
    crew.onConnection = (ok) => {
      crewConnectedRef.current = ok;
      if (!ok) crewPredictionRef.current.clearPending();
    };
    crew.onClosed = (reason) => {
      if (sceneStateRef.current === 'flight' && missionRef.current?.mode === 'crew') {
        returnToHangar();
      }
      showToast(reason);
    };
    return () => {
      crew.onFrame = undefined;
      crew.onConnection = undefined;
      crew.onClosed = undefined;
    };
  }, [launchMode, returnToHangar, showToast]);

  useEffect(()=>{
    if (!modal && !blocked && !hud.dead) return;
    pointerRef.current=null;
    keysRef.current.clear();
    pressedRef.current.clear();
    rollQueuedRef.current=false;
    stick.current=[0,0];
    const prevPad = prevPadButtonsRef.current;
    prevPad.missile = prevPad.rocket = prevPad.flare = prevPad.roll = prevPad.view = false;
  },[modal,blocked,hud.dead]);

  // Input listeners (customizable keys + mouse-aim + pointer + failed debrief Space retry)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (blockedRef.current) return;
      const targetEl = e.target as HTMLElement | null;
      const isTyping = Boolean(
        targetEl &&
          (targetEl.tagName === 'INPUT' ||
            targetEl.tagName === 'TEXTAREA' ||
            targetEl.tagName === 'SELECT' ||
            targetEl.isContentEditable)
      );
      if (
        modalRef.current === 'debrief' &&
        missionRef.current?.phase === 'failed' &&
        !isTyping &&
        (e.code === 'Space' || e.key === ' ') &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        if (!e.repeat) {
          relaunchMission(missionRef.current);
        }
        return;
      }
      if (modalRef.current === 'photo' && e.key === 'Escape') {
        if (!e.repeat) setModal('pause');
        return;
      }
      if (modalRef.current || sceneStateRef.current !== 'flight') return;
      const key = e.key.toLowerCase();
      if (key === 'escape') {
        if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat) setModal('pause');
        return;
      }
      const b = settingsRef.current.bindings;
      const handled = new Set([
        ...Object.values(b),
        'arrowup',
        'arrowdown',
        'arrowleft',
        'arrowright',
        '1',
        '2',
        '3',
      ]);
      if (!handled.has(key)) return;
      const boundModifier =
        (key === 'control' && e.ctrlKey && !e.altKey && !e.metaKey) ||
        (key === 'alt' && e.altKey && !e.ctrlKey && !e.metaKey) ||
        (key === 'meta' && e.metaKey && !e.ctrlKey && !e.altKey);
      if ((e.metaKey || e.ctrlKey || e.altKey) && !boundModifier) return;
      e.preventDefault();
      keysRef.current.add(key);
      if (e.repeat) return;
      if (key === b.view) cycleView();
      if (key === b.roll) rollQueuedRef.current = true;
      if (key === b.map) setMapVisible((v) => !v);
      if (key === b.missile) pressedRef.current.add('missile');
      if (key === b.rocket) pressedRef.current.add('rocket');
      if (key === b.flare) pressedRef.current.add('flare');
      if ((key === '1' || key === '2' || key === '3') && missionRef.current) {
        selectRelay(missionRef.current, RELAYS[Number(key) - 1].id);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => keysRef.current.delete(e.key.toLowerCase());
    const onBlur = () => {
      if (sceneStateRef.current === 'flight' && !modalRef.current && missionRef.current?.mode !== 'crew') setModal('pause');
      stick.current = [0,0];
      keysRef.current.clear();
      pressedRef.current.clear();
      pointerRef.current = null;
      rollQueuedRef.current = false;
    };
    const onPointerDown = (e: PointerEvent) => {
      if (blockedRef.current || modalRef.current || sceneStateRef.current !== 'flight' || e.pointerType !== 'mouse') return;
      if (e.target instanceof Element && e.target.closest('button,#minimap,#touch')) return;
      if (e.button === 0) keysRef.current.add('mouse-fire');
      if (e.button === 2) pressedRef.current.add('rocket');
    };
    const onPointerUp = (e: PointerEvent) => {
      if (e.button === 0) keysRef.current.delete('mouse-fire');
    };
    const onPointerMove = (e: PointerEvent) => {
      if (
        !blockedRef.current && sceneStateRef.current === 'flight' && !modalRef.current &&
        (settingsRef.current.pointer || settingsRef.current.mouseAim) &&
        e.pointerType === 'mouse'
      ) {
        pointerRef.current = [
          clamp((e.clientX / innerWidth - 0.5) * 2.6, -1, 1),
          clamp((0.5 - e.clientY / innerHeight) * 2.6, -1, 1),
        ];
      }
    };
    const onContext = (e: MouseEvent) => {
      if (sceneStateRef.current === 'flight') e.preventDefault();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('contextmenu', onContext);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('contextmenu', onContext);
    };
  }, [cycleView, relaunchMission]);

  // Main WebGL2 + 120Hz simulation loop
  useEffect(() => {
    const canvas = sceneRef.current;
    const overlay = overlayRef.current;
    if (!canvas || !overlay) return;
    const ctx = overlay.getContext('2d')!;

    const preview = { angle: 0, time: 0, plane:settingsRef.current.plane, transition:0 };
    let cancelled = false;
    let modelsLoaded = false;
    let safetyTimer: number | undefined;
    const clearSafetyTimer = () => {
      if (safetyTimer !== undefined) {
        window.clearTimeout(safetyTimer);
        safetyTimer = undefined;
      }
    };
    const armSafetyTimer = () => {
      clearSafetyTimer();
      safetyTimer = window.setTimeout(() => {
        safetyTimer = undefined;
        if (cancelled) return;
        modelsLoaded = true;
        setLoadProgress(100);
        setLoading(false);
      }, 8000);
    };
    const onProgress = (pct: number, status: string) => {
      if (cancelled) return;
      setLoadProgress((prev) => (pct > prev ? pct : prev));
      setLoadStatus(status);
    };
    const attachRenderer = (renderer: Renderer) => {
      rendererRef.current = renderer;
      armSafetyTimer();
      renderer.modelsReady.finally(() => {
        if (cancelled || rendererRef.current !== renderer) return;
        clearSafetyTimer();
        modelsLoaded = true;
        setLoadProgress(100);
        if (drewFirstFrame) setLoading(false);
      });
    };
    const initRenderer = () => {
      if (cancelled || rendererRef.current) return;
      try {
        attachRenderer(new Renderer(canvas, onProgress));
      } catch (error) {
        console.error(error);
        if (!cancelled) setLoadStatus('WebGL2 could not start. Enable hardware acceleration in your browser.');
      }
    };
    let bootFrame = 0;
    if (!rendererRef.current) {
      // Yield one frame so the loading UI visibly paints initial progress before synchronous GL shader compile.
      onProgress(6, 'Starting WebGL2 engine…');
      bootFrame = requestAnimationFrame(() => {
        bootFrame = 0;
        initRenderer();
      });
    } else {
      modelsLoaded = true;
      setLoadProgress(100);
    }

    let rafId = 0;
    let lastTime: number | undefined;
    let lastRescue = -1;
    const autoResolution = new FlightResolution();
    let accumulator = 0;
    let crewAccumulator = 0;
    let hudTimer = -1;
    let radarTimer = 0;
    let logAccumulator = 0;
    let drewFirstFrame = false;
    let overlayVisible = false;
    // WebGL resources become invalid when a mobile OS reclaims the graphics context.
    const onContextLost = (event: Event) => {
      event.preventDefault();
      clearSafetyTimer();
      rendererRef.current?.dispose();
      rendererRef.current = null;
      drewFirstFrame = false;
      modelsLoaded = false;
      savePhoto.current = false;
      if (sceneStateRef.current === 'flight' && !modalRef.current && missionRef.current?.mode !== 'crew') {
        setModal('pause');
      }
      setLoadProgress(0);
      setLoadStatus('Waiting for graphics to reconnect…');
      setLoading(true);
    };
    const onContextRestored = () => {
      if (cancelled) return;
      try {
        modelsLoaded = false;
        attachRenderer(new Renderer(canvas, onProgress));
        lastTime = undefined;
        accumulator = 0;
        crewAccumulator = 0;
        setLoadStatus('Restoring aircraft and terrain…');
      } catch (error) {
        console.error(error);
        setLoadStatus('Graphics could not reconnect. Reload the page to try again.');
      }
    };
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const prevPadButtons = prevPadButtonsRef.current;

    const sampleInput = (): ControlInput => {
      const b = settingsRef.current.bindings;
      const ks = keysRef.current;
      const held = (...names: string[]) => Number(names.some((n) => ks.has(n)));
      let turn = held(b.right, 'arrowright') - held(b.left, 'arrowleft');
      let pitch = held(b.climb, 'arrowup') - held(b.dive, 'arrowdown');
      let boost = Boolean(held(b.boost, 'touch-boost'));
      let brake = Boolean(held(b.brake, 'touch-brake'));
      let fire = Boolean(held(b.gun, 'mouse-fire', 'touch-gun'));
      let missile = pressedRef.current.has('missile');
      let rocket = pressedRef.current.has('rocket');
      let flare = pressedRef.current.has('flare');
      let roll = rollQueuedRef.current;

      // Gamepad API support
      const pad = activeGamepad();
      if (pad) {
        const dz = (v: number) => (Math.abs(v) > 0.14 ? v : 0);
        if (!turn) turn = dz(pad.axes[0] ?? 0);
        if (!pitch) pitch = dz(-(pad.axes[1] ?? 0));
        if (pad.buttons[7]?.pressed) boost = true; // RT
        if (pad.buttons[6]?.pressed) brake = true; // LT
        if (pad.buttons[0]?.pressed) fire = true; // A / Cross
        const mNow = Boolean(pad.buttons[1]?.pressed);
        const fNow = Boolean(pad.buttons[2]?.pressed);
        const rNow = Boolean(pad.buttons[3]?.pressed);
        const rktNow = Boolean(pad.buttons[5]?.pressed);
        const vNow = Boolean(pad.buttons[4]?.pressed);
        if (mNow && !prevPadButtons.missile) missile = true;
        if (fNow && !prevPadButtons.flare) flare = true;
        if (rNow && !prevPadButtons.roll) roll = true;
        if (rktNow && !prevPadButtons.rocket) rocket = true;
        if (vNow && !prevPadButtons.view) cycleView();
        prevPadButtons.missile = mNow;
        prevPadButtons.flare = fNow;
        prevPadButtons.roll = rNow;
        prevPadButtons.rocket = rktNow;
        prevPadButtons.view = vNow;
      }

      const deadzone = (v: number) => (Math.abs(v) > 0.06 ? v : 0);
      const steer =
        (settingsRef.current.pointer || settingsRef.current.mouseAim) && pointerRef.current
          ? pointerRef.current
          : ([0, 0] as [number, number]);

      const sens = settingsRef.current.sensitivity;
      rollQueuedRef.current = false;
      pressedRef.current.clear();

      return {
        turn: clamp((turn || stick.current[0] || deadzone(steer[0])) * sens, -1, 1),
        pitch: clamp(
          (pitch || stick.current[1] || deadzone(steer[1])) * (settingsRef.current.invert ? -1 : 1) * sens,
          -1,
          1
        ),
        boost,
        brake,
        roll,
        fire,
        missile,
        rocket,
        flare,
      };
    };

    const rememberPlayerTrail = (f: FlightState, t: number) => {
      if (f.death > 0) {
        pruneTrail(trailRef.current, t);
        return;
      }
      lastTrailRef.current = recordTrailSample(
        trailRef.current,
        lastTrailRef.current,
        f.pos,
        f.type,
        f.yaw,
        f.pitch,
        f.roll,
        t,
        0.045
      );
    };

    const frame = (timestamp: number) => {
      rafId = requestAnimationFrame(frame);
      if (blockedRef.current) {
        lastTime = undefined;
        audioRef.current?.update(null, false, settingsRef.current, {hasLock:false, agl:100});
        return;
      }
      const composing = modalRef.current === 'photo';
      const inHangar = sceneStateRef.current === 'hangar';
      if (!composing && modalRef.current && lastTime !== undefined && timestamp - lastTime < 48) return;
      const frameDuration = lastTime === undefined ? 0 : (timestamp - lastTime) / 1000;
      const dt = Math.min(0.1, frameDuration);
      lastTime = timestamp;
      const time = timestamp / 1000;
      const r = rendererRef.current;
      if (!r) return;

      const curMap = activeMap();
      const curAtmo = activeAtmosphere();
      let pose: FlightState | null = null;
      let camera: CameraState;
      let objects: RenderObject[] = [];
      const allTrails: RenderTrail[] = [];
      let cockpitOpacity = 0;
      let rescueProgress: number | null = null;
      let aglClearance = 100;

      if (sceneStateRef.current === 'flight' && missionRef.current) {
        const m = missionRef.current;
        const f = flightRef.current;
        const lockView = { cockpit: viewRef.current === 1, aspect: clamp(innerWidth / innerHeight, 0.4, 3) };

        // In single-life modes, hold under the canopy until the player retries.
        if (pickupRemaining.current > 0) {
          if (!modalRef.current) pickupRemaining.current = Math.max(0, pickupRemaining.current - dt);
        } else if (m.phase === 'failed' && f.death > 0) {
          if (!modalRef.current) {
            f.death = Math.max(RETRY_SECONDS, f.death - dt);
            if (f.death <= RETRY_SECONDS) setModal('debrief');
          }
        } else if (!modalRef.current && trialReady.current>0) {
          const previous = Math.ceil(trialReady.current/.8);
          trialReady.current = Math.max(0,trialReady.current-dt);
          const next = Math.ceil(trialReady.current/.8);
          if (next !== previous) setTrialCount(next);
        } else if (!modalRef.current) {
          logAccumulator += dt;
          if (logAccumulator >= 5) {
            const addSec = logAccumulator;
            logAccumulator = 0;
            setPilotLog((prev) => {
              const next = { ...prev, flightSeconds: prev.flightSeconds + addSec };
              savePilotLog(next);
              return next;
            });
          }

          if (m.mode === 'crew' && crewLatestRef.current && crewIdRef.current) {
            const snap = crewLatestRef.current;
            const own = snap.pilots.find((p) => p.id === crewIdRef.current);
            const timeline = crewTimelineRef.current.sample(time);
            if (own && timeline) {
              m.hitMarker = Math.max(0, m.hitMarker - dt);
              const prediction = crewPredictionRef.current;
              const synced = crewSyncedRef.current;
              if (synced !== snap) {
                const prior = synced?.pilots.find((p) => p.id === own.id);
                if (prior && own.deaths === prior.deaths && !own.flight.death) {
                  const audio = audioRef.current;
                  if (own.arms.heat > prior.arms.heat) audio?.feedback('gun',settingsRef.current);
                  if (own.arms.missiles < prior.arms.missiles) audio?.feedback('missile',settingsRef.current);
                  if (own.arms.rockets < prior.arms.rockets) audio?.feedback('rocket',settingsRef.current);
                }
                if (prior && own.hits > prior.hits) {
                  m.hitMarker = 0.22;
                  audioRef.current?.feedback('hit', settingsRef.current);
                }
                if (own.pickup && own.pickup.at !== m.pickup?.at && snap.time - own.pickup.at < .5) {
                  audioRef.current?.playSample('pass', settingsRef.current, 1.45, .78);
                }
                m.pickup = own.pickup;
                own.powerReadyAt?.forEach((readyAt,index) => {
                  const gate = m.powerGates?.[index];
                  if (gate) gate.readyAt = readyAt;
                });
                own.rearmCooldowns?.forEach((seconds, index) => {
                  const ring = m.rearmRings[index];
                  if (ring) ring.readyAt = snap.time + seconds;
                });
                const respawned = own.flight.recovered || (f.death > 0 && own.flight.death <= 0) ||
                  (prior !== undefined && own.deaths !== prior.deaths && own.flight.death <= 0);
                const discontinuity = !synced || respawned || (f.death > 0) !== (own.flight.death > 0);
                const corrected = prediction.reconcile(f, own.flight, own.inputAck ?? Infinity, curMap, discontinuity);
                Object.assign(f, corrected, { powers: corrected.powers });
                prevFlightRef.current = { ...f };
                if (discontinuity) crewAccumulator = 0;
                if (respawned) {
                  trailRef.current = [];
                  lastTrailRef.current = -1;
                  cameraProgressRef.current = null;
                }
                crewSyncedRef.current = snap;
              }
              const contacts = timeline.from.pilots
                .filter((p) => p.id !== own.id && p.flight.death <= 0 &&
                  (p.team === own.team || !p.flight.powers?.cloak))
                .map((p) => {
                  const fp = sampleCrewPilot(p, timeline);
                  const friendly = p.team === own.team;
                  return {
                    id: p.id,
                    name: p.name,
                    type: fp.type,
                    pos: fp.pos,
                    yaw: fp.yaw,
                    pitch: fp.pitch,
                    roll: fp.roll,
                    bank: fp.bank,
                    speed: fp.speed,
                    boost: fp.powers?.turbo && fp.boost > .5 ? 2.65 : fp.boost,
                    friendly,
                    tint: fp.powers?.shield ? POWERS.shield.tint : friendly ? ([0.2, 0.72, 0.86] as Vec3) : ([0.86, 0.23, 0.21] as Vec3),
                    index: 0,
                    hp: fp.hull,
                    maxHp: fp.maxHull ?? (planes[fp.type]?.hull ?? 100),
                    fire: 0,
                    gunBurst: 0,
                    flareCooldown: 0,
                    missiles: 0,
                    difficulty: 'standard' as const,
                    trail: [],
                    lastTrailTime: 0,
                  };
                });
              m.phase = snap.phase === 'finished' ? 'crew-finished' : 'crew-playing';
              m.allies = contacts.filter((c) => c.friendly);
              m.enemies = contacts.filter((c) => !c.friendly);
              m.target = contacts.find((c) => c.id === own.target) ?? null;
              m.lockProgress = own.lockProgress ?? (m.target ? 1 : 0);
              m.time = snap.time;
              m.arms = { ...m.arms, ...own.arms };
              m.kills = own.points;
              m.message = own.message;
              m.incoming = own.incoming;
              m.arena = snap.arena;
              m.outside = own.outside;
              m.score = [snap.score[own.team], snap.score[1 - own.team]];
              m.remaining = Math.max(0, snap.remaining - clamp((timestamp - crewReceivedRef.current) / 1000, 0, 0.5));
              m.shots = sampleCrewEntities(timeline.from.shots, timeline.to.shots, timeline).map((s) => ({
                kind: s.kind === 'missile' && s.fromTeam !== own.team ? 'enemyMissile' : s.kind,
                pos: s.pos,
                velocity: [0, 0, 0],
                life: 1,
                size: s.size,
                damage: 0,
              }));
              m.effects = sampleCrewEntities(timeline.from.effects, timeline.to.effects, timeline).map((e) => ({
                kind: e.kind,
                pos: e.pos,
                velocity: [0, 0, 0],
                life: 1,
                size: e.size,
              }));
              if (snap.phase === 'playing') {
                if (crewConnectedRef.current && timestamp - crewReceivedRef.current < 450) {
                  crewAccumulator += dt;
                  while (crewAccumulator >= CREW_STEP) {
                    const cmd = sampleInput();
                    const sequence = crewRef.current!.sendControls(cmd, snap.matchId, lockView);
                    prevFlightRef.current = { ...f };
                    Object.assign(f, prediction.step(f, cmd, curMap, sequence));
                    simTimeRef.current += CREW_STEP;
                    rememberPlayerTrail(f, simTimeRef.current);
                    crewAccumulator -= CREW_STEP;
                  }
                }
              } else if (snap.phase === 'finished' && !modalRef.current) {
                setModal('crew-results');
              }
            }
          } else {
            accumulator += lessonFrame(m, dt);
            while (accumulator >= SIM_STEP) {
              prevFlightRef.current = { ...f, pos: [...f.pos] as Vec3 };
              const cmd = sampleInput();
              const warningBefore = missileWarning(m, f);
              const lessonBefore = m.lesson;
              const wingmen = m.allies.length;
              const formation = m.phase === 'ambush' && !m.intro?.launched;
              stepFlight(f, formation ? {} : cmd, curMap, SIM_STEP, settingsRef.current.flightModel);
              const ev = stepMission(m, f, cmd, curMap, SIM_STEP, lockView, prevFlightRef.current.pos);

              if (lessonBefore && !m.lesson && m.phase === 'combat') {
                setPilotLog(prev => {
                  const next = { ...prev, missileLessonSeen: true };
                  savePilotLog(next);
                  return next;
                });
              }
              const aud = audioRef.current;
              if (aud) {
                if (formation && m.allies.length < wingmen) aud.feedback('boom', settingsRef.current);
                if (ev.firedGun) aud.feedback('gun', settingsRef.current);
                if (ev.firedMissile) aud.feedback('missile', settingsRef.current);
                if (ev.firedRocket) aud.feedback('rocket', settingsRef.current);
                if (ev.firedFlare) aud.feedback('flare', settingsRef.current);
                if (ev.hitEnemy || ev.hitPlayer) aud.feedback('hit', settingsRef.current);
                if (ev.killedEnemy) aud.feedback('kill', settingsRef.current);
                if (ev.power) aud.playSample('pass', settingsRef.current, 1.45, .78);
                if (ev.ringPassed) aud.feedback('ring', settingsRef.current);
                if (ev.rearmed) aud.feedback('restored', settingsRef.current);
                if (!warningBefore && missileWarning(m, f)) aud.feedback('incoming', settingsRef.current);
                if (ev.phaseChanged && m.phase === 'jammed') aud.feedback('jammed', settingsRef.current);
                if (ev.phaseChanged && m.signal) aud.feedback('restored', settingsRef.current);
              }

              if (ev.airKillsDelta > 0 || ev.groundKillsDelta > 0 || (m.mode === 'survival' && ev.phaseChanged)) {
                setPilotLog((prev) => {
                  const next = {
                    ...prev,
                    totalKills: prev.totalKills + ev.airKillsDelta,
                    totalGroundKills: prev.totalGroundKills + ev.groundKillsDelta,
                    bestSurvivalWave:
                      m.mode === 'survival' ? Math.max(prev.bestSurvivalWave, m.wave) : prev.bestSurvivalWave,
                    bestSurvivalKills:
                      m.mode === 'survival' ? Math.max(prev.bestSurvivalKills, m.kills) : prev.bestSurvivalKills,
                  };
                  const unlockedNow = findNewlyUnlockedPlanes(prev, next);
                  if (unlockedNow.length > 0) {
                    setNewlyUnlockedPlanes((curr) => Array.from(new Set([...curr, ...unlockedNow])));
                  }
                  savePilotLog(next);
                  return next;
                });
              }

              if (ev.phaseChanged && (m.phase === 'complete' || m.phase === 'failed')) {
                if (m.phase === 'complete') {
                  if (m.mode === 'story' && m.levelId) {
                    setPilotLog((prev) => {
                      const next = recordCampaignClear(prev, m.levelId!, m.time, m.rank ?? 'A');
                      const unlockedNow = findNewlyUnlockedPlanes(prev, next);
                      if (unlockedNow.length > 0) {
                        setNewlyUnlockedPlanes((curr) => Array.from(new Set([...curr, ...unlockedNow])));
                      }
                      return next;
                    });
                  } else if (m.mode === 'timetrial' && m.timeTrialCourse) {
                    const course = m.timeTrialCourse;
                    const splits = m.trialSplits ?? [];
                    setPilotLog((prev) => {
                      const next = recordTrial(prev,course,splits,Boolean(m.powerGates));
                      savePilotLog(next);
                      return next;
                    });
                  }
                }
                if (!(m.phase === 'failed' && f.death > 0)) setModal('debrief');
                accumulator = 0;
                break;
              }

              simTimeRef.current += SIM_STEP;
              if (f.recovered) {
                prevFlightRef.current = { ...f, pos: [...f.pos] as Vec3 };
                trailRef.current = [];
                lastTrailRef.current = -1;
                cameraProgressRef.current = null;
              }
              rememberPlayerTrail(f, simTimeRef.current);
              accumulator -= SIM_STEP;
              if (!lessonBefore && m.lesson) {
                accumulator = 0;
                break;
              }
            }
          }
        }

        pose = m.mode === 'crew'
          ? crewPredictionRef.current.smooth(interpolateFlight(prevFlightRef.current, f, crewAccumulator / CREW_STEP), dt)
          : interpolateFlight(prevFlightRef.current, f, accumulator / SIM_STEP);


        const shakeAmt = reducedMotion.matches || modalRef.current ? 0 : m.shake * 2.4;
        const jitter: Vec3 = shakeAmt > 0.05
          ? [(Math.random() - 0.5) * shakeAmt, (Math.random() - 0.5) * shakeAmt, 0]
          : [0, 0, 0];

        const inCockpit = viewRef.current === 1;
        const previousProgress = cameraProgressRef.current;
        const progress = reducedMotion.matches || previousProgress === null
          ? Number(inCockpit)
          : advanceFlightCamera(previousProgress, inCockpit, modalRef.current ? 0 : dt);
        cameraProgressRef.current = progress;
        const view = composing
          ? {...photoCamera(pose,photo.current,curMap,innerWidth/innerHeight), cockpitOpacity:0, exteriorOpacity:1}
          : sampleFlightCamera(pose, progress, curMap, innerWidth / innerHeight, jitter);
        if (!composing && !reducedMotion.matches && progress===0 && trialReady.current>0) {
          const pullback=1+.43*(trialReady.current/2.4)**2;
          view.eye = view.eye.map((value,i)=>view.target[i]+(value-view.target[i])*pullback) as Vec3;
        }
        cockpitOpacity = view.cockpitOpacity;
        camera = cameraAt(view.eye, view.target, view.roll, view.fov);

        // Collect render objects (player, allies, enemies, ground structures, rings, shots, effects)
        if (pose.death <= 0 && view.exteriorOpacity > 0) {
          objects.push({
            ...pose,
            opacity: view.exteriorOpacity * (pose.powers?.cloak ? .24 : 1),
            cloaked: Boolean(pose.powers?.cloak),
            tint: pose.powers?.shield ? POWERS.shield.tint : undefined,
            boost: pose.powers?.turbo && pose.boost > .5 ? 2.65 : pose.boost,
            livery: settingsRef.current.liveries[pose.type],
          });
        }
        objects.push(...m.allies, ...m.enemies, ...m.shots, ...m.effects);

        if (!composing && m.powerGates) {
          for (const gate of m.powerGates) {
            if (gate.readyAt > m.time) continue;
            objects.push({kind:'ring',pos:gate.pos,yaw:gate.yaw,tint:POWERS[gate.power].tint,
              scale:gate.radius/28,size:4.6});
          }
        }

        // 3D Central Volcano Refuel & Rearm Beacon (all maps & modes)
        if (!composing && m.mode !== 'timetrial') {
          objects.push({
            kind: 'refuel',
            pos: centralRefuelPosition(curMap),
            scale: 1,
            size: 3.8,
          });
          // Procedural world aerial refuel outposts (ring + glowing core beacon)
          const readyMap = m.worldRefuelReadyAt;
          for (const station of nearbyRefuelStations(pose.pos[0], pose.pos[2], curMap, 3400)) {
            const ready = (readyMap?.[station.id] ?? 0) <= m.time;
            objects.push({
              kind: 'refuel',
              pos: station.pos,
              scale: ready ? 0.95 : 0.65,
              size: ready ? 3.9 : 2.2,
              opacity: ready ? 1 : 0.35,
            });
            objects.push({
              kind: 'rearm',
              pos: station.pos,
              yaw: station.yaw,
              tint: ready ? [0.24, 1.0, 0.86] : [0.32, 0.48, 0.46],
              scale: station.radius / 28,
              size: ready ? 4.4 : 2.4,
              opacity: ready ? 0.96 : 0.25,
            });
          }
        }
        // 3D Escort Extraction Zone beacon (Level 9)
        if (!composing && m.extractionPos) {
          objects.push({
            kind: 'rearm',
            pos: m.extractionPos,
            scale: 2.2,
            size: 3.8,
          });
        }
        // 3D ground structures (intact or smoking/charred ruins)
        for (const gt of m.groundTargets) {
          objects.push({
            kind: gt.destroyed ? `${gt.kind}_ruin` : gt.kind,
            pos: gt.pos,
            size: gt.destroyed ? 3.2 : 3.6,
          });
        }
        // 3D glowing rings
        for (const [index,ring] of m.rings.entries()) {
          if (composing || ring.passed || (m.phase === 'rings' && index > m.nextRingIndex + 2)) continue;
          const isNext = m.phase !== 'rings' || ring === m.rings[m.nextRingIndex];
          objects.push({
            kind: ring.isRearm ? 'rearm' : 'ring',
            pos: ring.pos,
            yaw: gateYaw(m.rings,index),
            tint: !isNext ? [.92,.98,1] : undefined,
            scale: ring.radius / 28,
            size: isNext ? 4.2 : 2.2,
          });
        }
        for (const ring of composing || m.mode === 'timetrial' ? [] : m.rearmRings) {
          const ready = ring.readyAt <= m.time;
          objects.push({
            kind: 'rearm',
            pos: ring.pos,
            yaw: ring.yaw,
            tint: ready ? undefined : [0.35, 0.5, 0.48],
            scale: ring.radius / 28,
            size: ready ? 4.3 : 2.4,
            opacity: ready ? 1 : 0.26,
          });
        }
        if (m.phase === 'relay') {
          for (const rel of RELAYS) {
            objects.push({ kind: 'relay', pos: relayPosition(rel, curMap), size: 3.8 });
          }
        }

        // Fade the player contrails with the exterior jet during the canopy handoff.
        if (view.exteriorOpacity > 0 && !pose.powers?.cloak) {
          if (pose.death <= 0 && trailRef.current.length >= 1) {
            const liveTips = wingtipPositions(pose.pos, pose.type, pose.yaw, pose.pitch, pose.roll);
            allTrails.push({
              samples: [...trailRef.current, { time: simTimeRef.current, left: liveTips.left, right: liveTips.right }],
              opacity: view.exteriorOpacity,
            });
          } else if (trailRef.current.length >= 2) {
            allTrails.push({ samples: trailRef.current, opacity: view.exteriorOpacity });
          }
        }
        for (const ac of [...m.allies, ...m.enemies]) {
          if (ac.trail.length >= 1) {
            const acTips = wingtipPositions(ac.pos, ac.type, ac.yaw, ac.pitch, ac.roll);
            allTrails.push({
              samples: [...ac.trail, { time: simTimeRef.current, left: acTips.left, right: acTips.right }],
            });
          }
        }

        if (f.death > 0 || pickupRemaining.current > 0) {
          const crew = m.mode === 'crew';
          const duration = crew ? CREW_RESCUE_SECONDS : RESCUE_DURATION;
          const elapsed = crew ? Math.max(0, (timestamp - crewReceivedRef.current)/1000) : 0;
          rescueProgress = clamp(1 - ((pickupRemaining.current || f.death) - elapsed)/duration, 0, 1);
          const shot = rescueShot(f, curMap, innerWidth / innerHeight, rescueProgress,
            settingsRef.current.liveries[f.type] ?? 0, reducedMotion.matches);
          camera = cameraAt(shot.eye, shot.target, 0, shot.fov);
          objects = shot.items;
          allTrails.length = 0;
          cockpitOpacity = 0;
          if (lastRescue < 0) audioRef.current?.feedback('boom', settingsRef.current);
          if (lastRescue < .55 && rescueProgress >= .55) audioRef.current?.playSample('pass', settingsRef.current);
        }
        lastRescue = rescueProgress ?? -1;

        // Clearance calculation
        let ground = Math.max(10, height(pose.pos[0], pose.pos[2], curMap));
        if (ground > pose.pos[1] && !solidAt(pose.pos[0], pose.pos[1], pose.pos[2], curMap)) {
          ground = pose.pos[1];
          while (ground > 10 && !solidAt(pose.pos[0], ground, pose.pos[2], curMap)) ground -= 4;
        }
        aglClearance = Math.max(0, Math.round(pose.pos[1] - ground));

        // Throttled React HUD state update (~20 Hz)
        if (timestamp - hudTimer > 50) {
          hudTimer = timestamp;
          const activeGround = m.groundTargets.filter((g) => !g.destroyed && !g.friendly).length;
          const objText =
            m.mode === 'story' && m.level
              ? `CH ${String(m.level.id).padStart(2, '0')} · ${m.level.title.toUpperCase()} — ${m.level.objectiveLabel}`
              : m.mode === 'powers'
                ? 'WAVE ' + m.wave + '/' + m.maxWaves + ' · HOSTILES ' + m.enemies.length
              : m.mode === 'skirmish'
                ? `TEAM BATTLE ${m.skirmishConfig?.preset.toUpperCase()} · HOSTILES ${m.enemies.length}`
                : m.mode === 'timetrial'
                  ? `TIME TRIAL · RING ${m.nextRingIndex}/${m.rings.length} · ${m.time.toFixed(2)}S`
                  : m.mode === 'survival'
                    ? `SURVIVAL WAVE ${m.wave} · KILLS ${m.kills}`
                    : m.mode === 'crew'
                      ? 'CREW MULTIPLAYER'
                      : 'ENDLESS / FREE FLIGHT';

          const secs = Math.ceil(m.remaining ?? 0);
          const fuelRatio = f.maxFuel > 0 ? clamp(f.fuel / f.maxFuel, 0, 1) : 0;
          const activeBoss = m.enemies.find((e) => e.isBoss && e.hp > 0);
          setHud({
            speed: Math.round(f.speed * 3.6),
            altitude: Math.round(f.pos[1]),
            clearance: aglClearance,
            groundPct: clamp((ground / 920) * 100, 0, 100),
            altPct: clamp((f.pos[1] / 920) * 100, 0, 100),
            hull: Math.round(f.hull),
            maxHull: f.maxHull,
            dead: rescueProgress !== null,
            rescue: rescueProgress ?? undefined,
            powers: f.powers && {...f.powers},
            stalling: f.stalling,
            fuelPct: Math.round(fuelRatio * 100),
            fuelBurnRate: f.fuelBurnRate,
            lowFuel: f.lowFuel,
            flameout: f.flameout,
            heat: m.arms.heat,
            overheated: m.arms.overheated,
            missiles: m.arms.missiles,
            maxMissiles: m.arms.maxMissiles,
            rockets: m.arms.rockets,
            locked: Boolean(m.target) && m.lockProgress >= 1 && m.time >= (m.approachUntil ?? 0),
            flareText: m.arms.flare > 0 ? `${m.arms.flare.toFixed(1)}S` : 'READY',
            flaresLeft: m.arms.flaresLeft,
            kills: m.kills + m.groundKills,
            hostilesLeft: m.enemies.length + activeGround,
            lesson: m.lesson && { ...m.lesson },
            missileAlert:
              (m.mode === 'crew' ? Boolean(m.incoming) : missileWarning(m, f)) && f.death <= 0,
            objective: objText,
            radio: m.pickup && f.powers?.[m.pickup.power] && m.time - m.pickup.at < 2
              ? POWERS[m.pickup.power].name.toUpperCase() + ' • ' + POWER_DURATION + ' SECONDS'
              : m.approachUntil && m.time < m.approachUntil
                ? `APPROACH • Weapons in ${Math.ceil(m.approachUntil - m.time)}s`
                : m.approachUntil && m.time < m.approachUntil + 2.5 ? 'WEAPONS LIVE • Lock within 3 km'
                : m.message,
            phase: m.phase,
            chosenRelay: m.chosenRelay,
            killFeed: [...m.killFeed],
            timeLimit: m.timeLimitRemaining,
            crewClock:
              m.mode === 'crew'
                ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
                : undefined,
            crewScore: m.score ? m.score.join(' : ') : undefined,
            crewOutside: m.outside,
            crewConnected: crewConnectedRef.current,
            pingMs: crewRef.current?.pingMs ?? null,
            boss: activeBoss
              ? {
                  name: activeBoss.name,
                  hp: Math.max(0, Math.round(activeBoss.hp)),
                  maxHp: activeBoss.maxHp,
                  profileLabel: activeBoss.bossProfile
                    ? BOSS_PROFILE_LABELS[activeBoss.bossProfile]
                    : undefined,
                  overdrive: Boolean(activeBoss.bossOverdrive),
                }
              : null,
          });
        }
      } else {
        const aspect = innerWidth / innerHeight;
        const portrait = innerWidth < 720 && innerHeight > innerWidth;
        preview.time += reducedMotion.matches ? 0 : dt;
        const id = settingsRef.current.plane;
        if(preview.plane !== id) {
          preview.plane = id;
          preview.transition = reducedMotion.matches ? 0 : 1;
          preview.angle = orbit.current = 0;
        }
        preview.transition *= Math.exp(-8*dt);
        preview.angle += (orbit.current - preview.angle) * (reducedMotion.matches ? 1 : 1 - Math.exp(-14*dt));
        const angle = 1.04 + preview.angle + .042*Math.sin(preview.time*.46) - preview.transition*.44;
        const distance = (id === 0 ? 42 : 46)*planes[id].size*(1+.15*preview.transition);
        const eye: Vec3 = [-distance*Math.sin(angle), distance*.36, distance*Math.cos(angle)];
        camera = cameraAt(eye, [0,0,0], 0, Math.max(.30, (portrait ? .36 : .498)/aspect));
        objects = [{type:id, livery:settingsRef.current.liveries[id], pos:[0,0,0], roll:.12+.042*Math.sin(preview.time*.69)}];
      }

      const worldTime = inHangar ? preview.time : simTimeRef.current;
      if (inHangar && alpine.current) {
        const dusk = hangarDusk(worldTime).toFixed(3);
        if (alpine.current.style.getPropertyValue('--dusk') !== dusk) alpine.current.style.setProperty('--dusk', dusk);
      }
      const quality = settingsRef.current.quality;
      if (!inHangar && !modalRef.current && quality === 'auto' && simTimeRef.current > 1.5) {
        autoResolution.update(frameDuration, innerWidth * devicePixelRatio);
      }
      r.render(
        camera,
        {
          map: curMap,
          atmosphere: curAtmo,
          showroom: inHangar,
          night: !inHangar && (curAtmo === 'night' || curAtmo === 'aurora'),
        },
        worldTime,
        objects,
        allTrails,
        composing ? 1920 : quality === 'auto' ? autoResolution.width : quality
      );
      if (savePhoto.current) {
        savePhoto.current = false;
        if (composing) canvas.toBlob(blob=>{
          if(!blob) { showToast('Photo capture failed.'); return; }
          const link=document.createElement('a');
          link.download='Legends-of-Jets-'+Date.now()+'.png';
          link.href=URL.createObjectURL(blob);
          link.click();
          window.setTimeout(()=>URL.revokeObjectURL(link.href),30000);
        }, 'image/png');
      }

      const overlayScale = Math.min(2,devicePixelRatio);
      const w = Math.round(innerWidth*overlayScale), h = Math.round(innerHeight*overlayScale);
      if (overlay.width !== w || overlay.height !== h) {
        overlay.width = w;
        overlay.height = h;
      }
      const needsOverlay = Boolean(pose) || curAtmo === 'storm';
      if (needsOverlay || overlayVisible) ctx.clearRect(0, 0, overlay.width, overlay.height);
      overlayVisible = needsOverlay;

      // Storm rain/snow streaks overlay
      if (!composing && !inHangar && curAtmo === 'storm') {
        ctx.strokeStyle = curMap === 1 ? 'rgba(220,245,255,0.28)' : 'rgba(180,210,225,0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < 42; i++) {
          const rx = (i * 97 + worldTime * 420) % overlay.width;
          const ry = (i * 53 + worldTime * 580) % overlay.height;
          ctx.moveTo(rx, ry);
          ctx.lineTo(rx - 4, ry + 11);
        }
        ctx.stroke();
      }

      if (pose && missionRef.current && !composing && rescueProgress === null) {
        // A fixed virtual HUD keeps the reticle and labels readable at all render scales.
        const hudScale = clamp(innerHeight / 500, 1, 1.85) * overlayScale;
        ctx.save();
        ctx.scale(hudScale,hudScale);
        drawFlightCues(ctx,overlay.width/hudScale,overlay.height/hudScale,pose,worldTime,
          !reducedMotion.matches,cockpitOpacity===0);
        drawCockpit(
          ctx,
          overlay.width / hudScale,
          overlay.height / hudScale,
          pose,
          missionRef.current,
          cockpitOpacity,
          aglClearance
        );
        drawCombatHud(
          ctx,
          overlay.width / hudScale,
          overlay.height / hudScale,
          camera,
          pose,
          missionRef.current,
          curMap,
          settingsRef.current.mouseAim ? pointerRef.current : null
        );
        ctx.restore();
        if (missionRef.current.flash > 0) {
          ctx.fillStyle = `rgba(251, 146, 77, ${missionRef.current.flash * 0.3})`;
          ctx.fillRect(0, 0, overlay.width, overlay.height);
        }
        if (missionRef.current.damageFlash > 0) {
          ctx.fillStyle = `rgba(225, 45, 35, ${missionRef.current.damageFlash * 0.36})`;
          ctx.fillRect(0, 0, overlay.width, overlay.height);
        }
        if (
          mapVisibleRef.current &&
          radarRef.current &&
          (!radarRef.current.lastTerrain || timestamp - radarTimer > 65)
        ) {
          radarRef.current.draw(pose, missionRef.current, curMap);
          radarTimer = timestamp;
        }
      }

      audioRef.current?.update(
        sceneStateRef.current === 'flight' && rescueProgress === null ? flightRef.current : null,
        sceneStateRef.current === 'flight' && !modalRef.current,
        settingsRef.current,
        {
          hasLock: Boolean(missionRef.current?.target),
          agl: aglClearance,
        }
      );

      if (!drewFirstFrame) {
        drewFirstFrame = true;
        if (modelsLoaded) {
          setLoadProgress(100);
          setLoading(false);
        }
      }
    };

    rafId = requestAnimationFrame(frame);
    return () => {
      cancelled = true;
      if (bootFrame) cancelAnimationFrame(bootFrame);
      clearSafetyTimer();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      cancelAnimationFrame(rafId);
    };
  }, [activeAtmosphere, activeMap, cycleView, showToast]);

  const showRotate = blocked && modal !== 'fullscreen';
  const onlineFlight = scene === 'flight' && missionRef.current?.mode === 'crew';
  const unlockMusic = needsMusicTap && settings.music && settings.musicVolume > 0;
  const currentPlaneSpec = planes[settings.plane] ?? planes[0];
  const currentMapSpec = maps[settings.map] ?? maps[0];
  const bestTimes = trialRecords(pilotLog, settings.superpowers).bestTimeTrials;

  return (
    <>
    <div ref={uiRef} inert={showRotate} aria-hidden={showRotate || undefined}>
      {scene === 'hangar' && <div ref={alpine} className="alpine" aria-hidden="true"/>}
      <canvas id="scene" ref={sceneRef} aria-label="Flight world" />
      <canvas id="overlay" ref={overlayRef} aria-hidden="true" />
      <GameLoading ready={!loading} status={loadStatus} progress={loadProgress} />

      {scene === 'hangar' && (
        <Hangar
          aircraft={currentPlaneSpec}
          livery={settings.liveries[currentPlaneSpec.id]??0}
          paint={index=>updateSettings({liveries:{...settings.liveries,[currentPlaneSpec.id]:index}})}
          cycle={dir=>{
            const available=planes.filter(plane=>isPlaneUnlocked(plane.id,pilotLog));
            const index=available.findIndex(plane=>plane.id===settings.plane);
            updateSettings({plane:available[(index+dir+available.length)%available.length].id});
            orbit.current=0;
          }}
          rotate={delta=>{orbit.current+=delta;}}
          mode={modeIndex} selectMode={setModeIndex}
          botDifficulty={settings.botDifficulty}
          superpowers={settings.superpowers}
          configure={updateSettings}
          sound={settings.sound || settings.music}
          unlockMusic={unlockMusic}
          notify={showToast}
          toggleSound={()=>{
            if (unlockMusic) return activateAudio();
            if(settings.sound || settings.music){
              lastAudio.current={sound:settings.sound,music:settings.music};
              updateSettings({sound:false,music:false});
            } else updateSettings(lastAudio.current);
          }}
          map={currentMapSpec.name}
          atmosphere={settings.atmosphere}
          inactive={loading || Boolean(modal)}
          open={openPanel}
          play={playSelected}
        />
      )}

      {scene === 'flight' && (
        <section id="hud" className={hud.dead ? 'rescuing' : undefined} hidden={modal==='photo'} inert={Boolean(modal)}>
          <div className="hud-top">
            <div className="brand">
              LEGENDS <span>OF</span> JETS
              <small>
                {maps[activeMap()].name.toUpperCase()} / {activeAtmosphere().toUpperCase()}
              </small>
            </div>
            <div className="hud-actions">
              <FullscreenButton notify={showToast} onOptions={() => setModal('fullscreen')} />
              <button
                aria-expanded={mapVisible}
                onClick={() => setMapVisible((v) => !v)}
              >
                MAP <kbd>{settings.bindings.map.toUpperCase()}</kbd>
              </button>
              <button onClick={cycleView}>{views[viewIndex].toUpperCase()}</button>
              <button onClick={() => setModal('pause')}>
                PAUSE <kbd>ESC</kbd>
              </button>
            </div>
          </div>

          <div id="minimap" hidden={!mapVisible}>
            <canvas
              id="radar"
              ref={radarCanvasRef}
              width={192}
              height={192}
              onClick={(e) => {
                if (missionRef.current && radarRef.current) {
                  selectRelay(missionRef.current, radarRef.current.pick(e.nativeEvent));
                }
              }}
            />
            <div className="radar-label">
              <span>TACTICAL MAP</span>
              <b id="radar-count">
                {missionRef.current?.mode === 'timetrial' ? 'CIRCUIT' :
                  `${hud.hostilesLeft} HOSTILE${hud.hostilesLeft === 1 ? '' : 'S'}`}
              </b>
            </div>
          </div>

          <div id="mission-hud">
            <div id="objective">
              {hud.objective}
              {hud.timeLimit !== null ? ` · ${Math.ceil(hud.timeLimit)}S LEFT` : ''}
            </div>
            <p id="radio-line" role="status">
              {hud.radio}
            </p>
            {hud.phase === 'relay' && (
              <div id="relay-options">
                {RELAYS.map((rel, idx) => (
                  <button
                    key={rel.id}
                    className={hud.chosenRelay === rel.id ? 'chosen' : ''}
                    onClick={() => missionRef.current && selectRelay(missionRef.current, rel.id)}
                  >
                    <b>
                      {idx + 1} / {rel.id}
                    </b>{' '}
                    {rel.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {trialCount>0 && <div className="ready-lights" role="status">
            <span>Get ready</span>
            <b key={trialCount}>{trialCount}</b>
            <div>{[3,2,1].map(n=><i key={n} className={n>=trialCount?'on':''}/>)}</div>
          </div>}
          {hud.killFeed.length > 0 && (
            <div id="killfeed">
              {hud.killFeed.map((item) => (
                <div key={item.id} style={{ color: item.color }}>
                  {item.text}
                </div>
              ))}
            </div>
          )}

          {hud.boss && (
            <div id="boss-hud" className={hud.boss.overdrive ? 'overdrive' : ''}>
              <div className="boss-head">
                <span>
                  ACE · {hud.boss.name}
                  {hud.boss.profileLabel ? ` (${hud.boss.profileLabel})` : ''}
                </span>
                <b>
                  {hud.boss.hp} / {hud.boss.maxHp}
                </b>
              </div>
              <div className="boss-bar">
                <i style={{ width: `${clamp((hud.boss.hp / Math.max(1, hud.boss.maxHp)) * 100, 0, 100)}%` }} />
              </div>
            </div>
          )}

          {missionRef.current?.mode === 'crew' && (
            <div id="crew-match-hud">
              <div className="crew-match-score">
                <span style={{ marginRight: 10, color: '#a5cbd1' }}>{hud.crewClock}</span>
                <strong>{hud.crewScore}</strong>
                {hud.pingMs !== null && (
                  <span style={{ marginLeft: 10, fontSize: 10, color: '#87f4ce' }}>
                    {hud.pingMs}ms
                  </span>
                )}
              </div>
              {hud.crewOutside !== null && hud.crewOutside !== undefined && !hud.dead && (
                <div id="crew-boundary">RETURN TO ARENA · {Math.ceil(hud.crewOutside)}s</div>
              )}
              {!hud.crewConnected && <div id="crew-connection">RECONNECTING</div>}
            </div>
          )}

          <div id="altimeter" className={hud.clearance < 32 ? 'low' : ''}>
            <div>ALTITUDE</div>
            <strong>{hud.altitude}</strong>
            <small>M ASL</small>
            <div className="altitude-track">
              <i id="altitude-band" style={{ height: `${hud.groundPct}%` }} />
              <i id="altitude-needle" style={{ bottom: `${hud.altPct}%` }} />
            </div>
            <small>{hud.clearance} M AGL</small>
          </div>

          <div id="flight-stats">
            <span>
              <b>{hud.speed}</b> KM/H
            </span>
            <span>
              HULL{' '}
              <b style={{ color: hud.hull < hud.maxHull * 0.35 ? '#ff7762' : '#fff' }}>
                {Math.round((hud.hull / Math.max(1, hud.maxHull)) * 100)}%
              </b>
            </span>
            <span
              className={`fuel-stat ${
                hud.lowFuel ? 'fuel-bingo' : hud.fuelPct < 40 ? 'fuel-warn' : 'fuel-ok'
              }`}
            >
              FUEL
              <span className="fuel-bar" aria-label={`Fuel ${hud.fuelPct}%`}>
                <i className="fuel-fill" style={{ width: `${hud.fuelPct}%` }} />
              </span>
              <b>{hud.fuelPct}%</b>
            </span>
          </div>

          {missionRef.current?.mode !== 'timetrial' && <div id="arsenal" className={hud.overheated || hud.heat >= 0.76 ? 'overheated' : ''}>
            <div>
              <span>
                GUN <b>∞</b>
              </span>
              <meter id="heat" min={0} max={1} low={0.35} high={0.82} optimum={0} value={hud.heat} />
            </div>
            <div className={hud.missiles === 0 ? 'ammo-empty' : ''} aria-label={`${hud.missiles} of ${hud.maxMissiles} missiles remaining`}>
              MSL <b>{hud.missiles}/{hud.maxMissiles}</b>
              <span className="missile-rack" aria-hidden="true">
                {Array.from({ length: hud.maxMissiles }, (_, index) =>
                  <i key={index} className={index < hud.missiles ? 'loaded' : ''} />)}
              </span>
            </div>
            <div>
              RKT <b>{hud.rockets}</b>
            </div>
            <div>
              FLR <b>{hud.flaresLeft}</b> ({hud.flareText})
            </div>
            <div>
              DOWN <b>{hud.kills}</b>
            </div>
          </div>}

          {hud.lesson && hud.missileAlert && (
            <div className="evasion-lesson" role="status" data-close={hud.lesson.range <= 640 || undefined}>
              <small>MISSILE INBOUND · {Math.round(hud.lesson.range)} M</small>
              {hud.lesson.range > 640 ? (
                <>
                  <strong>Bank left or right</strong>
                  <span>Keep turning. Wait for the flare cue.</span>
                </>
              ) : (
                <>
                  <strong className="touch-cue">Tap Flare now</strong>
                  <strong className="key-cue">Press {formatBindingKey(settings.bindings.flare)} now</strong>
                  <span>Keep turning until the missile passes.</span>
                </>
              )}
              <i style={{ width: Math.min(100, hud.lesson.range / 16) + '%' }} />
            </div>
          )}
          {hud.missileAlert && !hud.lesson && (
            <div id="missile-warning" role="alert">
              MISSILE INBOUND
              <span>
                {formatBindingKey(settings.bindings.flare).toUpperCase()} FLARE ·{' '}
                {formatBindingKey(settings.bindings.boost).toUpperCase()} + HARD TURN TO EVADE
              </span>
            </div>
          )}

          {hud.stalling && !hud.dead && !hud.missileAlert && (
            <div id="missile-warning" role="alert">
              STALL WARNING
              <span>PITCH DOWN OR ENGAGE AFTERBURNER</span>
            </div>
          )}

          {(hud.flameout || hud.lowFuel) && !hud.dead && !hud.missileAlert && !hud.stalling && (
            <div id="missile-warning" role="alert">
              {hud.flameout ? 'ENGINE FLAMEOUT' : 'BINGO FUEL'}
              <span>
                {hud.flameout
                  ? 'NO THRUST · GLIDE TO THE NEAREST REFUEL STATION'
                  : 'FUEL BELOW 20% · FLY THROUGH THE NEAREST REFUEL STATION'}
              </span>
            </div>
          )}

          <div id="flight-help">{missionRef.current?.mode === 'timetrial'
            ? buildFlightHelpText(settings, hasGamepad).split(' · ').slice(0,5).join(' · ')
            : buildFlightHelpText(settings, hasGamepad)}</div>

          {hud.powers && <div className="power-hud">
            {POWER_NAMES.map(key => {
              const remaining = hud.powers?.[key] ?? 0;
              if (!remaining) return null;
              return <div key={key} style={{color:POWERS[key].color}}>
                {POWERS[key].name} <b>{(Math.ceil(remaining * 10)/10).toFixed(1)}s</b>
                <i style={{transform:'scaleX(' + remaining/POWER_DURATION + ')'}}/>
              </div>;
            })}
          </div>}
          {hud.rescue !== undefined && (
            <div id="respawn" role="status">
              <span>PILOT RECOVERY</span>
              <strong>{hud.rescue < .21 ? 'Ejecting' : hud.rescue < .54 ? 'Canopy open' :
                hud.rescue < .81 ? 'Recovery jet inbound' : 'Strap in'}</strong>
            </div>
          )}

          <TouchControls
            race={missionRef.current?.mode === 'timetrial'}
            inactive={blocked || Boolean(modal) || hud.dead}
            rockets={hud.rockets}
            missiles={hud.missiles}
            locked={hud.locked}
            flareCue={Boolean(hud.lesson && hud.lesson.range <= 640)}
            flareReady={hud.flaresLeft > 0 && hud.flareText === 'READY'}
            heat={hud.heat}
            overheated={hud.overheated}
            steer={(x,y)=>{stick.current=[x,y];}}
            hold={(action,down)=>{
              const key='touch-'+action;
              if(down) keysRef.current.add(key);
              else keysRef.current.delete(key);
            }}
            press={action=>{
              if(action==='roll')rollQueuedRef.current=true;
              else pressedRef.current.add(action);
            }}
          />
        </section>
      )}

      {/* ==================== MODALS ==================== */}
      {modal === 'fullscreen' && (
        <FullscreenOptions online={onlineFlight} close={() => {
          rememberFullscreenGuide();
          setModal(null);
        }} />
      )}
      {modal === 'help' && <FlightHelp settings={settings} close={() => setModal(null)} />}
      {modal === 'campaign' && (
        <CampaignModal
          settings={settings}
          pilotLog={pilotLog}
          onLaunchLevel={(id) => launchMode('story', { levelId: id })}
          onClose={() => setModal(null)}
        />
      )}

      {modal === 'settings' && (
        <SettingsModal
          settings={settings}
          onUpdate={updateSettings}
          onResetProgress={() => {
            const fresh = resetPilotLog();
            setPilotLog(fresh);
            setNewlyUnlockedPlanes([]);
            setSettings((prev) => {
              if (isPlaneUnlocked(prev.plane, fresh)) return prev;
              const next = { ...prev, plane: 0 };
              saveSettings(next);
              return next;
            });
            showToast('Pilot log, campaign progress, and unlocks reset.');
          }}
          onClose={() => setModal(scene === 'flight' ? 'pause' : null)}
        />
      )}

      {modal === 'pilotlog' && (
        <PilotLogModal pilotLog={pilotLog} onClose={() => setModal(null)} />
      )}

      {modal === 'crew' && (
        <CrewModal
          defaults={settings}
          crew={crewRef.current!}
          currentPlane={settings.plane}
          pilotLog={pilotLog}
          onChangePlane={(p) => updateSettings({ plane: p })}
          onActivateAudio={activateAudio}
          onClose={() => setModal(null)}
        />
      )}

      {modal === 'maps' && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <button className="close-btn" aria-label="Close dialog" onClick={() => setModal(null)}>
              ×
            </button>
            <span className="eyebrow">FLIGHT REGIONS</span>
            <h2>Choose a Map &amp; Weather</h2>
            <div className="row">
              <label>Atmosphere</label>
              <div className="segmented">
                {(['day', 'golden', 'night', 'storm', 'aurora'] as AtmospherePreset[]).map((a) => (
                  <button
                    key={a}
                    className={settings.atmosphere === a ? 'active' : ''}
                    onClick={() => updateSettings({ atmosphere: a, night: a === 'night' || a === 'aurora' })}
                  >
                    {a.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <div className="cards regions">
              {maps.map((m) => (
                <button
                  key={m.id}
                  className={`card ${settings.map === m.id ? 'selected' : ''}`}
                  onClick={() => updateSettings({ map: m.id })}
                >
                  <small>{m.region}</small>
                  <h3>{m.name}</h3>
                  <RegionChart map={m.id} />
                  <p>{m.description}</p>
                </button>
              ))}
            </div>
            <div className="btn-row">
              <button className="primary" onClick={() => setModal(null)}>
                Done
              </button>
              <button className="secondary" onClick={() => launchMode('endless', { caldera: true })}>
                Launch Ashmouth Caldera Run
              </button>
              <button className="secondary" onClick={() => launchMode('endless', { glacier: true })}>
                Launch Glacier Vault Run
              </button>
              <button className="secondary" onClick={() => launchMode('endless', { river: true })}>
                Launch Alder River Run
              </button>
            </div>
          </div>
        </div>
      )}

      {modal === 'planes' && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <button className="close-btn" aria-label="Close dialog" onClick={() => setModal(null)}>
              ×
            </button>
            <span className="eyebrow">HANGAR · 5 AIRFRAMES</span>
            <h2>Choose an Aircraft</h2>
            <div className="cards planes">
              {planes.map((p) => {
                const unlocked = isPlaneUnlocked(p.id, pilotLog);
                return (
                  <button
                    key={p.id}
                    className={`card ${settings.plane === p.id ? 'selected' : ''} ${!unlocked ? 'locked' : ''}`}
                    onClick={() => {
                      if (!unlocked) {
                        showToast(`Locked: ${p.unlockRequirement?.label}`);
                        return;
                      }
                      updateSettings({ plane: p.id });
                    }}
                  >
                    <div className={`plane-art p${p.id}`} />
                    <small>{unlocked ? p.role : 'LOCKED'}</small>
                    <h3>{p.name}</h3>
                    <p>{unlocked ? p.description : p.unlockRequirement?.label}</p>
                    <div className="stat-bars">
                      <div className="stat-bar">
                        <span>SPD</span>
                        <i>
                          <b style={{ width: `${(p.speed / 135) * 100}%` }} />
                        </i>
                        <span>{p.speed}</span>
                      </div>
                      <div className="stat-bar">
                        <span>TURN</span>
                        <i>
                          <b style={{ width: `${(p.turn / 1.4) * 100}%` }} />
                        </i>
                        <span>{Math.round(p.turn * 100)}</span>
                      </div>
                      <div className="stat-bar">
                        <span title="Maximum missiles and rockets after rearming">MAX</span>
                        <i>
                          <b style={{ width: `${((p.missiles + p.rockets) / 18) * 100}%` }} />
                        </i>
                        <span>
                          {p.missiles}M/{p.rockets}R
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
            <button className="primary" onClick={() => setModal(null)}>
              Confirm Aircraft
            </button>
          </div>
        </div>
      )}

      {(modal === 'skirmish' || modal === 'powers') && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <button className="close-btn" aria-label="Close dialog" onClick={() => setModal(null)}>
              ×
            </button>
            <span className="eyebrow">{modal === 'powers' ? 'THREE WAVES • WEAPONS RELOAD EACH WAVE' : 'FLY SOLO OR WITH AI WINGMEN'}</span>
            <h2>{modal === 'powers' ? 'Superpowers' : 'Team Battle'}</h2>
            {(modal === 'powers' || settings.superpowers) && <div className="power-guide">
              <p>Fly through a hoop for seven seconds of power. Combine different colors.</p>
              {POWER_NAMES.map(key => <div key={key}>
                <b style={{color:POWERS[key].color}}>{POWERS[key].name}</b>
                <span>{POWERS[key].hint}</span>
              </div>)}
            </div>}
            <div className="row">
              <label>Matchup</label>
              <div className="segmented">
                {(['1v1', '1v3', '2v2', '3v3'] as const).map((p) => (
                  <button
                    key={p}
                    className={skirmishCfg.preset === p ? 'active' : ''}
                    onClick={() => setSkirmishCfg({ ...skirmishCfg, preset: p })}
                  >
                    {p.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <div className="row">
              <label>Bot Difficulty</label>
              <div className="segmented">
                {(Object.keys(DIFFICULTY_LABELS) as BotDifficulty[]).map((d) => (
                  <button
                    key={d}
                    aria-pressed={skirmishCfg.difficulty === d}
                    className={skirmishCfg.difficulty === d ? 'active' : ''}
                    onClick={() => {
                      setSkirmishCfg({ ...skirmishCfg, difficulty: d });
                      updateSettings({botDifficulty:d});
                    }}
                  >
                    {DIFFICULTY_LABELS[d]}
                  </button>
                ))}
              </div>
            </div>
            <div className="row">
              <label>Map</label>
              <div className="segmented">
                {maps.map((m) => (
                  <button
                    key={m.id}
                    className={skirmishCfg.map === m.id ? 'active' : ''}
                    onClick={() => setSkirmishCfg({ ...skirmishCfg, map: m.id })}
                  >
                    {m.name}
                  </button>
                ))}
              </div>
            </div>
            <div className="row">
              <label>Atmosphere</label>
              <div className="segmented">
                {(['day', 'golden', 'night', 'storm', 'aurora'] as AtmospherePreset[]).map((a) => (
                  <button
                    key={a}
                    className={skirmishCfg.atmosphere === a ? 'active' : ''}
                    onClick={() => setSkirmishCfg({ ...skirmishCfg, atmosphere: a })}
                  >
                    {a.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            {modal === 'skirmish' && <button className="secondary crew-link" onClick={() => setModal('crew')}>Play with friends in Crew</button>}
            <button className="primary start-dogfight" onClick={() => launchMode(modal, { skirmish: skirmishCfg })}>
              Launch {modal === 'powers' ? 'Superpowers' : 'Team Battle'}
            </button>
          </div>
        </div>
      )}

      {modal === 'timetrial' && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <button className="close-btn" aria-label="Close dialog" onClick={() => setModal(null)}>
              ×
            </button>
            <span className="eyebrow">PRECISION RING COURSES</span>
            <h2>Time Trials</h2>
            {settings.superpowers && <p className="trial-power-note">Superpowers on · Powered times and splits are saved separately.</p>}
            <div className="cards courses">
              <div className="card">
                <div className="map-art sky" />
                <small>EMBER CANYON · 10 GATES · BEGINNER</small>
                <h3>Skyline Sprint</h3>
                <p>Learn to bank and climb above the caldera. Best{' '}
                  {bestTimes.skyline ? bestTimes.skyline.toFixed(2)+'s' : '—'}
                </p>
                <button className="primary" onClick={()=>launchMode('timetrial',{timeTrialCourse:'skyline'})}>Run Skyline Sprint</button>
              </div>
              <div className="card">
                <div className="map-art" />
                <small>EMBER CANYON · 8 VOLCANIC RINGS</small>
                <h3>Ashmouth Caldera Circuit</h3>
                <p>
                  Enter at 137m ASL and thread all four volcanic tunnels. Best:{' '}
                  {bestTimes.caldera ? `${bestTimes.caldera.toFixed(1)}s` : 'Unset'}
                </p>
                <button
                  className="primary"
                  onClick={() => launchMode('timetrial', { timeTrialCourse: 'caldera' })}
                >
                  Run Caldera Circuit
                </button>
              </div>
              <div className="card">
                <div className="map-art ice" />
                <small>FROSTLINE REACH · 8 ARCTIC RINGS</small>
                <h3>Glacier Vault Circuit</h3>
                <p>
                  Enter at 124m ASL and carve through the crystalline ice cavern. Best:{' '}
                  {bestTimes.glacier ? `${bestTimes.glacier.toFixed(1)}s` : 'Unset'}
                </p>
                <button
                  className="primary"
                  onClick={() => launchMode('timetrial', { timeTrialCourse: 'glacier' })}
                >
                  Run Glacier Circuit
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {modal === 'photo' && (
        <PhotoMode pose={photo} save={()=>{savePhoto.current=true;}} close={()=>setModal('pause')}/>
      )}

      {modal === 'pause' && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <button className="close-btn" aria-label="Close dialog" onClick={() => setModal(null)}>
              ×
            </button>
            <span className="eyebrow">{missionRef.current?.mode === 'skirmish' ? 'TEAM BATTLE' : missionRef.current?.mode.toUpperCase()}</span>
            <h2>Flight Paused</h2>
            <p>{buildFlightHelpText(settings, hasGamepad)}.</p>
            <div className="btn-row">
              <button className="primary" onClick={() => setModal(null)}>
                Resume Flight
              </button>
              {missionRef.current?.mode !== 'crew' && flightRef.current.death <= 0 && pickupRemaining.current <= 0 && (
                <button className="secondary" onClick={()=>{
                  photo.current={...DEFAULT_PHOTO};
                  setModal('photo');
                }}>Photo mode</button>
              )}
              {missionRef.current && missionRef.current.mode !== 'crew' && (
                <button className="secondary" onClick={() => relaunchMission(missionRef.current!)}>Restart flight</button>
              )}
              <button className="secondary" onClick={() => setModal('settings')}>
                Settings
              </button>
              <button className="secondary" onClick={() => returnToHangar()}>
                Return to Hangar
              </button>
            </div>
          </div>
        </div>
      )}

      {modal === 'debrief' && missionRef.current && (
        <div className="modal-backdrop">
          <div className="modal-panel">
            <span className="eyebrow">
              {missionRef.current.phase === 'complete' ? 'SORTIE COMPLETE' : 'SORTIE FAILED'}
            </span>
            <h2>
              {missionRef.current.phase === 'complete'
                ? missionRef.current.level
                  ? `${missionRef.current.level.title} — Rank ${missionRef.current.rank ?? 'A'}`
                  : 'Objective Complete'
                : 'Mission Failed'}
            </h2>
            {!missionRef.current.timeTrialCourse && <p>
              Time: <strong>{missionRef.current.time.toFixed(1)}s</strong> · Air Kills:{' '}
              <strong>{missionRef.current.kills}</strong> · Ground Targets:{' '}
              <strong>{missionRef.current.groundKills}</strong> · Hull Integrity:{' '}
              <strong>
                {Math.round(
                  (flightRef.current.hull / Math.max(1, flightRef.current.maxHull)) * 100
                )}
                %
              </strong>
            </p>}
            {missionRef.current.timeTrialCourse && (
              <div className="trial-report">
                {missionRef.current.powerGates && <small>SUPERPOWERS ON</small>}
                <strong>{missionRef.current.phase === 'complete'
                  ? (!missionRef.current.trialBest || missionRef.current.time < missionRef.current.trialBest ? 'Personal best' : 'Finish time')
                  : 'Gates cleared'} · {missionRef.current.phase === 'complete' ? missionRef.current.time.toFixed(2)+'s'
                  : missionRef.current.nextRingIndex+'/'+missionRef.current.rings.length}</strong>
                {missionRef.current.trialSplits?.map((time,i)=>{
                  const old=missionRef.current?.trialBestSplits?.[i];
                  return <div key={i}>Gate {i+1} <b>{time.toFixed(2)}s</b>
                    {old && <span className={time<=old?'faster':'slower'}>{time>old?'+':''}{(time-old).toFixed(2)}s</span>}</div>;
                })}
              </div>
            )}
            {newlyUnlockedPlanes.length > 0 && (
              <div className="unlock-banners" role="status">
                {newlyUnlockedPlanes.map((id) => {
                  const unlockedPlane = planes[id];
                  if (!unlockedPlane) return null;
                  return (
                    <div key={id} className="unlock-banner">
                      <div>
                        <span className="eyebrow">NEW AIRFRAME UNLOCKED · {unlockedPlane.role}</span>
                        <h3>{unlockedPlane.name}</h3>
                        <p>{unlockedPlane.description}</p>
                      </div>
                      <button
                        className="primary"
                        onClick={() => {
                          updateSettings({ plane: unlockedPlane.id });
                          showToast(`Equipped ${unlockedPlane.name}`);
                        }}
                      >
                        {settings.plane === unlockedPlane.id ? 'Equipped' : `Equip ${unlockedPlane.name}`}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="btn-row">
              {missionRef.current.mode === 'story' &&
                missionRef.current.phase === 'complete' &&
                missionRef.current.levelId &&
                missionRef.current.levelId < CAMPAIGN_LEVELS.length && (
                  <button
                    className="primary"
                    onClick={() =>
                      launchMode('story', { levelId: (missionRef.current?.levelId ?? 1) + 1 })
                    }
                  >
                    Next Mission (CH {String((missionRef.current.levelId ?? 1) + 1).padStart(2, '0')})
                  </button>
                )}
              <button
                className={missionRef.current.phase === 'failed' ? 'primary' : 'secondary'}
                onClick={() => relaunchMission(missionRef.current!)}
              >
                {missionRef.current.phase === 'failed' ? (
                  <>
                    Retry Sortie <kbd>SPACE</kbd>
                  </>
                ) : (
                  'Replay Sortie'
                )}
              </button>
              <button className="secondary" onClick={() => returnToHangar()}>
                Return to Hangar
              </button>
            </div>
          </div>
        </div>
      )}

      {modal === 'crew-results' && crewLatestRef.current && (
        <div className="modal-backdrop">
          <div className="modal-panel">
            <span className="eyebrow">CREW MATCH COMPLETE</span>
            <h2>Match Scoreboard</h2>
            <ul className="crew-list">
              {[...crewLatestRef.current.pilots]
                .sort((a, b) => b.points - a.points || a.deaths - b.deaths)
                .map((p) => (
                  <li key={p.id}>
                    <strong>{p.name}</strong>
                    <span>
                      {p.points} down · {p.deaths} lost
                    </span>
                  </li>
                ))}
            </ul>
            <div className="btn-row">
              <button
                className="primary"
                onClick={() => {
                  returnToHangar(true);
                  setModal('crew');
                }}
              >
                Return to Lobby
              </button>
              <button className="secondary" onClick={() => returnToHangar()}>
                Return to Hangar
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
    {showRotate && (
      <RotateScreen
        online={onlineFlight}
        onOptions={modal ? undefined : () => setModal('fullscreen')}
        plane={currentPlaneSpec.id}
        mode={scene === 'hangar' && !modal ? modeNames[modeIndex] : undefined}
        queued={playOnRotate}
        onQueue={queued => {
          if (queued) activateAudio(true, true);
          setPlayOnRotate(queued);
        }}
      />
    )}
    {toastMsg && (
      <div id="toast" role="status">
        {toastMsg}
      </div>
    )}
    </>
  );
};
