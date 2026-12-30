// All player sorties start with the same load. A depot can fill the full rack.
export const STARTING_AMMO = Object.freeze({ missiles: 2, rockets: 6 });

export function weaponState(spec, loadout) {
  const ammo = loadout === 'full' ? spec : STARTING_AMMO;
  return {
    heat: 0,
    overheated: false,
    gunDelay: 0,
    gunShots: 0,
    missileDelay: 0,
    rocketDelay: 0,
    missiles: Math.min(ammo.missiles, spec.missiles),
    maxMissiles: spec.missiles,
    rockets: Math.min(ammo.rockets, spec.rockets),
    maxRockets: spec.rockets,
    flare: 0,
    flaresLeft: spec.flares,
    maxFlares: spec.flares,
    evade: 0,
  };
}

export const BOT_HULL = { standard: 100, veteran: 125, ace: 150, legend: 175 };
export const DIFFICULTY_LABELS = { standard: 'Easy', veteran: 'Medium', ace: 'Hard', legend: 'Legend' };
export const CREW_RESCUE_SECONDS = 1.45;
export const GUN_BURN_SECONDS = 10;
export const GUN_COOL_SECONDS = 2.5;

// Thermal load follows trigger time. Shot cadence is specific to each jet,
// so counting rounds would give faster guns shorter bursts.
export function stepCannon(arms, held, interval, dt) {
  arms.gunDelay = Math.max(0, arms.gunDelay - dt);
  if (arms.overheated) {
    arms.heat = Math.max(0, arms.heat - dt / GUN_COOL_SECONDS);
    if (arms.heat > 1e-9) return false;
    arms.heat = 0;
    arms.overheated = false;
  } else if (held) {
    arms.heat += dt / GUN_BURN_SECONDS;
    if (arms.heat >= 1 - 1e-9) {
      arms.heat = 1;
      arms.overheated = true;
      return false;
    }
  } else {
    arms.heat = Math.max(0, arms.heat - dt * .34);
  }
  if (!held || arms.gunDelay > 1e-9) return false;
  arms.gunDelay = interval;
  arms.gunShots++;
  return true;
}

export const CANNON_DAMAGE = 12;
export const CANNON_SPEED = 1020;
export const MISSILE_DAMAGE = 80;
export const ROCKET_DAMAGE = 95;
export const CREW_ROCKET_DAMAGE = 58;
export const BOOST_EVADE_RADIUS = 135;
export const APPROACH_SECONDS = 10;
export const LOCK_RANGE = 4200;
export const MISSILE_SPEED = 420;
export const MISSILE_LIFE = 15;
export const ROCKET_SPEED = 600;
export const ROCKET_LIFE = 7.5;

// The three regions use different diagonals. Every lane faces the center,
// above the highest terrain, and leaves clearance for a wingman to bank.
export function battleSpawn(map, team, lane = 0, campaign = false) {
  const [dx, dz] = [[-1640, -1680], [1670, -1650], [-1700, 1620]][map] ?? [-1640, -1680];
  const side = (team === 0 ? 1 : -1) * (campaign ? 1 : 1.54);
  const yaw = Math.atan2(-dx * side, -dz * side);
  return {
    pos: [dx * side + Math.cos(yaw) * lane, 740, dz * side - Math.sin(yaw) * lane],
    yaw,
  };
}

export const ARENA_RADIUS = 4200;
export const LOCK_SECONDS = .65;
export const ACQUIRE_ANGLE = 7.5 * Math.PI / 180;
export const TRACK_ANGLE = 12 * Math.PI / 180;
export const CANNON_LIFE = 1.25;
export const SIGHT_DISTANCE = 750;
const assistAngle = 4 * Math.PI / 180;
const assist = Math.cos(assistAngle);
const grace = Math.cos(10 * Math.PI / 180);
const acquisition = Math.cos(ACQUIRE_ANGLE);
const retention = Math.cos(TRACK_ANGLE);
const correction = Math.cos(1.8 * Math.PI / 180);

// Spawn above the terrain cap, heading inland on intersecting, non-mirrored routes.
// For a respawn the surviving pilot supplies the bearing to avoid.
export function duelSpawn(opponent, random = Math.random) {
  const bearing = opponent
    ? Math.atan2(opponent[0], opponent[2]) + (random() < .5 ? -1 : 1) * (2.14 + random() * .76)
    : random() * 2 * Math.PI;
  const radius = ARENA_RADIUS - 660 + random() * 330;
  return {
    pos: [Math.sin(bearing) * radius, 720 + random() * 145, Math.cos(bearing) * radius],
    yaw: bearing + Math.PI + (random() - .5) * .48,
  };
}

const FLARE_COOLDOWN = 4.2;
const FLARE_SPACING = 0.44;
const FLARE_BLOOM = 0.14;
const REARM_COOLDOWN = 15;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const heading = (yaw, pitch) => [
  Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch),
];

export function cannonLead(from, target) {
  const offset = subtract(target.pos, from);
  const velocity = heading(target.yaw, target.pitch).map(value => value * target.speed);
  const a = CANNON_SPEED ** 2 - dot(velocity, velocity);
  const b = dot(offset, velocity);
  const time = a > 0 ? (b + Math.sqrt(b * b + a * dot(offset, offset))) / a : 0;
  return target.pos.map((value, i) => value + velocity[i] * time);
}

// Keep the chase camera and projected HUD coordinates in agreement on every display.
export function chaseFraming(flight, aspect) {
  const base = [42, 53, 62, 55, 60][flight.type] ?? 53;
  const distance = base * Math.max(1, .95 / Math.max(.4,aspect)) + flight.boost * 8;
  return { distance, rise: distance * .345, lift: distance * .181, fov: .56 + flight.boost * .085 };
}

// Compare the enemy with the same projected sight as the HUD. In chase view
// a close plane directly under the crosshair can be well above the nose.
export function trackLock(current, targets, flight, dt, view, visible) {
  if (!targets.length) return { target: null, progress: 0 };
  const nose = heading(flight.yaw, flight.pitch);
  const { distance, rise } = chaseFraming(flight, view.aspect);
  const eye = nose.map(v => v * (view.cockpit ? 4 : -distance));
  eye[1] += view.cockpit ? 3 : rise;
  const sight = nose.map((v, i) => SIGHT_DISTANCE * v - eye[i]);
  const sightLength = Math.hypot(...sight);
  let target = null, best = -Infinity, drifting = false;
  for (const candidate of targets) {
    const delta = subtract(candidate.pos, flight.pos);
    const range = Math.hypot(...delta);
    // Don't allow camera parallax at point blank range to lock sideways.
    if (range < 10 || range > LOCK_RANGE || dot(delta, nose) < .92 * range) continue;
    const ray = subtract(delta, eye);
    const alignment = dot(ray, sight) / (Math.hypot(...ray) * sightLength);
    const previous = candidate === current.target;
    if (previous && current.progress >= 1) {
      if (alignment >= retention && visible(candidate)) return current;
      continue;
    }
    // A slight overshoot bleeds off charge. Only time in the sight builds it.
    const outside = alignment < acquisition;
    if (outside && (!previous || alignment < grace)) continue;
    const score = alignment + (previous ? .002 : 0) - range / LOCK_RANGE * .00025;
    if (score > best && visible(candidate)) {
      best = score;
      target = candidate;
      drifting = outside;
    }
  }
  if (!target) return { target: null, progress: 0 };
  const elapsed = target === current.target ? current.progress : 0;
  const progress = elapsed + dt * (drifting ? -2 : 1 / LOCK_SECONDS);
  if (progress <= 0) return { target: null, progress: 0 };
  return { target, progress: progress >= 1 - 1e-9 ? 1 : progress };
}

// Only reinforce deliberate steering toward the target. Neutral or opposing
// input never tracks a moving aircraft on the pilot's behalf.
export function followLock(input, flight, target, progress) {
  if (!target || progress < 1 || flight.death || flight.stalling || flight.flameout ||
      (!input.turn && !input.pitch)) return input;
  const delta = subtract(target.pos, flight.pos);
  const range = Math.hypot(...delta);
  if (range < 10 || range > LOCK_RANGE || dot(delta, heading(flight.yaw, flight.pitch)) < assist * range) return input;
  const yaw = (delta[0] * Math.cos(flight.yaw) - delta[2] * Math.sin(flight.yaw)) / range;
  const pitch = Math.atan2(delta[1], Math.hypot(delta[0], delta[2])) - flight.pitch;
  const nudge = (axis, error) => {
    if (axis * error <= 0) return axis;
    // Soften full keyboard inputs near the center to prevent overshoot.
    const limit = .82 + .18 * Math.min(1, Math.abs(error) / assistAngle);
    const assisted = axis + error * Math.min(.9, Math.abs(axis) * 3);
    return Math.max(-limit, Math.min(limit, assisted));
  };
  return { ...input, turn: nudge(input.turn, yaw), pitch: nudge(input.pitch, pitch) };
}

export function cannonHeading(nose, muzzle, target) {
  if (!target) return nose;
  const aim = 'speed' in target ? cannonLead(muzzle, target) : target.pos;
  const delta = subtract(aim, muzzle);
  const range = Math.hypot(...delta);
  if (!range || range > CANNON_SPEED * CANNON_LIFE || dot(delta, nose) < range * correction) return nose;
  return delta.map(value => value / range);
}

export function hitSegment(point, from, to, radius) {
  const delta = subtract(to, from);
  const offset = subtract(point, from);
  const fraction = Math.max(0, Math.min(1, dot(offset, delta) / (dot(delta, delta) || 1)));
  return (offset[0] - delta[0] * fraction) ** 2 +
    (offset[1] - delta[1] * fraction) ** 2 + (offset[2] - delta[2] * fraction) ** 2 <= radius ** 2;
}

export function stepFlarePattern(arms, flight, requested, dt, emit) {
  const oldAge = arms.flare > 0 ? FLARE_COOLDOWN - arms.flare : Infinity;
  arms.flare = Math.max(0, arms.flare - dt);
  arms.evade = Math.max(0, arms.evade - dt);
  const started = requested && arms.flare === 0 && arms.flaresLeft > 0;
  if (started) {
    arms.flaresLeft--;
    arms.flare = FLARE_COOLDOWN;
  }
  if (arms.flare === 0) return false;

  const age = FLARE_COOLDOWN - arms.flare;
  const before = started ? -1 : oldAge;
  if (before + 1e-9 >= 2 * FLARE_SPACING + FLARE_BLOOM) return false;
  const nose = heading(flight.yaw, flight.pitch);
  const side = [Math.cos(flight.yaw), 0, -Math.sin(flight.yaw)];
  let dropped = false;
  for (let stage = 0; stage < 3; stage++) {
    const release = stage * FLARE_SPACING;
    if (before + 1e-9 < release && age + 1e-9 >= release) {
      const lateral = (stage - 1) * 16;
      const pos = flight.pos.map((value, i) => value - nose[i] * 9 + side[i] * lateral * 0.24);
      const velocity = nose.map((value, i) => -value * 40 + side[i] * lateral - (i === 1 ? 18 : 0));
      arms.flarePod = { pos, velocity };
      emit(pos, velocity, FLARE_BLOOM + 0.04, 7);
      arms.evade = Math.max(arms.evade, 0.23);
      dropped = true;
    }
    const bloom = release + FLARE_BLOOM;
    if (before + 1e-9 < bloom && age + 1e-9 >= bloom && arms.flarePod) {
      const { pos, velocity } = arms.flarePod;
      const origin = pos.map((value, i) => value + velocity[i] * FLARE_BLOOM);
      for (let pellet = 0; pellet < 7; pellet++) {
        const spread = (pellet - 3) * 15;
        const drift = velocity.map((value, i) => value + side[i] * spread - (i === 1 ? 4 + pellet * 3 : 0));
        emit(origin, drift, 0.55 + pellet * 0.07, 3 + pellet % 3);
      }
      arms.flarePod = undefined;
      arms.evade = Math.max(arms.evade, 0.35);
    }
  }
  return dropped;
}

export function createRearmRings(map, height) {
  return [[-630, -430, Math.PI / 4], [630, -180, -Math.PI / 3], [130, 730, 0]].map(([x, z, yaw], index) => ({
    id: index + 1, pos: [x, Math.max(325, height(x, z, map) + 140), z],
    yaw, radius: 64, readyAt: 0,
  }));
}

export function rearmThroughRing(rings, arms, previous, current, now) {
  if (arms.missiles >= arms.maxMissiles && arms.flaresLeft >= arms.maxFlares) return false;
  for (const ring of rings) {
    if (ring.readyAt > now) continue;
    const normal = heading(ring.yaw, 0);
    const a = subtract(previous, ring.pos), b = subtract(current, ring.pos);
    const from = dot(a, normal), to = dot(b, normal);
    if (from * to > 0 || from === to) continue;
    const t = from / (from - to);
    const x = a[0] + (b[0] - a[0]) * t;
    const y = a[1] + (b[1] - a[1]) * t;
    const z = a[2] + (b[2] - a[2]) * t;
    if (x * x + y * y + z * z > ring.radius ** 2) continue;
    arms.missiles = arms.maxMissiles;
    arms.flaresLeft = arms.maxFlares;
    ring.readyAt = now + REARM_COOLDOWN;
    return true;
  }
  return false;
}
