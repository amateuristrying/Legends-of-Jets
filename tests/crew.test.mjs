import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_HULL, CREW_ROCKET_DAMAGE, rearmThroughRing } from '../shared/combat-rules.js';
import { duelSpawn, LOCK_SECONDS } from '../shared/combat-rules.js';
import { ARENA_CENTER, ARENA_RADIUS, createMatch, normalizeInput, setMatchInput, snapshot, STEP, tickMatch, validateRules } from '../server/match.js';

test('Crew acknowledges controls only after a tick and rejects stale packets after reconnect', () => {
  const settings = { seats: 2, mode: 'duel', seconds: 180, difficulty: 'standard', map: 0, night: false };
  const match = createMatch(settings, [{ id: 'host', plane: 0 }, { id: 'guest', plane: 0 }], 1000);
  const pilot = match.pilots[0];
  setMatchInput(match, 'host', { turn: 1, roll: true }, 1010, 4);
  setMatchInput(match, 'host', { turn: -1 }, 1011, 3);
  assert.equal(snapshot(match, 1011).pilots[0].inputAck, 0);
  tickMatch(match, 1025);
  assert.equal(snapshot(match, 1025).pilots[0].inputAck, 4);
  assert.equal(pilot.input.turn, 1);
  assert.ok(pilot.flight.stunt > 0);

  setMatchInput(match, 'host', null, 1030);
  setMatchInput(match, 'host', { turn: -1 }, 1032, 4);
  assert.equal(pilot.input.turn, 0);
  setMatchInput(match, 'host', { turn: -1 }, 1033, 5);
  tickMatch(match, 1050);
  assert.equal(snapshot(match, 1050).pilots[0].inputAck, 5);
  assert.equal(pilot.input.turn, -1);
});
import { newFlight } from '../server/sim/flight.js';
import { newMission, stepMission } from '../server/sim/mission.js';
import { centralRefuelPosition, planes } from '../server/sim/world.js';

const config = { seats: 2, mode: 'duel', seconds: 180, difficulty: 'veteran', map: 0, night: false };
const pilots = [{ id: 'blue', name: 'Azure', plane: 0 }, { id: 'red', name: 'Crimson', plane: 2 }];
const init = (rules = {}) => createMatch({ ...config, ...rules }, pilots, 0);

test('Endless stays empty even after prolonged play', () => {
  const flight = newFlight(0, [0, 720, 0]);
  const mission = newMission('endless', flight);
  for (let frame = 0; frame < 4500; frame++) stepMission(mission, flight, {}, 0, STEP);
  assert.deepEqual(mission.enemies, []);
  assert.equal(mission.phase, 'free-flight');
});

test('duel and bot lobbies enforce supported options and form the right teams', () => {
  assert.deepEqual(validateRules(config), config);
  const legend = { ...config, mode: 'bots', difficulty: 'legend' };
  assert.deepEqual(validateRules(legend), legend);
  assert.equal(validateRules({ ...legend, difficulty: 'unknown' }), null);
  assert.equal(validateRules({ ...legend, difficulty: 'constructor' }), null);
  assert.equal(validateRules({ ...config, seconds: 120 }), null);
  assert.equal(validateRules({ ...config, seats: 3 }), null);
  const members = [...pilots, { id: 'third', name: 'Third', plane: 3 }, { id: 'fourth', name: 'Fourth', plane: 4 }];
  const duel = createMatch({ ...config, seats: 4 }, members, 4900);
  assert.deepEqual(duel.pilots.map(p => p.team), [0, 1, 0, 1]);
  assert.deepEqual(duel.pilots.map(p => p.flight.type), [0, 2, 3, 4]);
  const cooperative = createMatch({ ...config, seats: 4, mode: 'bots', seconds: 300, difficulty: 'ace' }, members, 4900);
  assert.equal(cooperative.end, 304900);
  assert.deepEqual(cooperative.pilots.map(p => [p.bot, p.team]), [
    [false, 0], [false, 0], [false, 0], [false, 0], [true, 1], [true, 1], [true, 1], [true, 1],
  ]);
});

test('boundary explodes at ten seconds, gives no free points, and respawns inside', () => {
  const match = init();
  const pilot = match.pilots[0];
  pilot.flight.yaw = Math.PI / 2;
  pilot.flight.pos = [ARENA_RADIUS + 40, 730, ARENA_CENTER[2]];
  for (let step = 1; step < 400; step++) tickMatch(match, step * 25);
  assert.ok(pilot.outside > 9);
  assert.equal(pilot.flight.death, 0);
  tickMatch(match, 10000);
  assert.ok(pilot.flight.death > 0);
  assert.match(pilot.armory.message, /COMBAT ZONE/);
  assert.deepEqual(snapshot(match, 10000).score, [0, 0]);
  for (let step = 401; step < 465; step++) tickMatch(match, step * 25);
  assert.equal(pilot.deaths, 1);
  assert.equal(pilot.flight.death, 0);
  assert.equal('lives' in pilot.flight, false);
  assert.equal(pilot.flight.hull, 100);
  assert.ok(Math.hypot(pilot.flight.pos[0] - ARENA_CENTER[0], pilot.flight.pos[2] - ARENA_CENTER[2]) < ARENA_RADIUS);
});

test('re-entry clears the outside timer and untrusted input is limited to controls', () => {
  assert.deepEqual(normalizeInput({ turn: -8, pitch: '1', boost: 1, rocket: true, roll: true, pos: [0, 0, 0] }),
    { turn: -1, pitch: 0, boost: false, brake: false, fire: false, missile: false, rocket: true, flare: false, roll: true });
  const match = init();
  const pilot = match.pilots[0];
  pilot.flight.yaw = Math.PI / 2;
  pilot.flight.pos = [ARENA_RADIUS + 200, 730, ARENA_CENTER[2]];
  for (let step = 1; step <= 200; step++) tickMatch(match, step * 25);
  assert.ok(pilot.outside >= 4.99);
  pilot.flight.pos = [0, 730, ARENA_CENTER[2]];
  tickMatch(match, 5025);
  assert.equal(pilot.outside, 0);
  assert.equal(pilot.flight.death, 0);
});

test('authoritative hits score one point and the timed result reflects the winning team', () => {
  const match = init();
  const [own, other] = match.pilots;
  own.flight.pos = [0, 700, -500];
  own.flight.yaw = 0;
  other.flight.pos = [0, 700, -385];
  other.flight.yaw = 0;
  own.spawnShield = other.spawnShield = 0;
  for (let i = 1; i < 60; i++) {
    setMatchInput(match, own.id, { fire: true }, i * 25);
    tickMatch(match, i * 25);
    if (own.points) break;
  }
  assert.equal(own.points, 1);
  assert.equal(other.deaths, 1);
  tickMatch(match, 180000);
  const result = snapshot(match, 180000);
  assert.equal(result.phase, 'finished');
  assert.equal(result.winner, 0);
  assert.deepEqual(result.score, [1, 0]);
  assert.equal(result.remaining, 0);
  assert.equal(JSON.stringify(result).includes('lastInput'), false);
});

test('Legend Crew bots turn across inbound missiles under boost', () => {
  const match = init({ mode: 'bots', difficulty: 'legend' });
  const bot = match.pilots.find(p => p.bot);
  bot.spawnShield = 0;
  bot.flight.pos = [0, 720, -300];
  bot.flight.yaw = 0;
  match.shots.push({
    kind: 'missile', owner: match.pilots[0], target: bot.flight,
    pos: [0, 720, -500], velocity: [0, 0, 340], life: 2,
  });
  tickMatch(match, 25);
  assert.equal(Math.abs(bot.input.turn), 1);
  assert.equal(bot.input.boost, true);
  assert.equal(bot.input.brake, false);
  assert.ok(bot.input.pitch > 0);
});

test('Ace bots engage a live opponent with missiles and suppress friendly fire', () => {
  const match = init({ mode: 'bots', difficulty: 'ace' });
  const bot = match.pilots.find(p => p.bot);
  bot.flight.pos = [0, 720, -300]; bot.flight.yaw = 0; bot.spawnShield = 0;
  for (const pilot of match.pilots.slice(0, 2)) {
    pilot.flight.pos = [0, 720, 30]; pilot.flight.yaw = 0; pilot.spawnShield = 0;
  }
  tickMatch(match, 25);
  assert.equal(bot.flight.maxHull, 150);
  assert.equal(match.shots.some(shot => shot.kind === 'missile' && shot.owner.id === bot.id), false);
  const frames = Math.ceil(LOCK_SECONDS / STEP);
  for (let step = 2; step <= frames; step++) tickMatch(match, step * 25);
  assert.ok(match.shots.some(shot => shot.kind === 'missile' && shot.owner.id === bot.id));
  const friend = match.pilots[1];
  friend.flight.pos = [1, 720, -430]; friend.flight.yaw = 0;
  const damageBefore = friend.flight.hull;
  const own = match.pilots[0]; own.flight.pos = [0, 720, -500];
  setMatchInput(match, own.id, { fire: true }, (frames + 1) * 25);
  for (let i = frames + 1; i < frames + 9; i++) tickMatch(match, i * 25);
  assert.equal(friend.flight.hull, damageBefore);
});

test('Crew match supports rockets, 5 airframes, and central [0, 0] volcano refuel/rearm on both maps', () => {
  for (const map of [0, 1]) {
    const match = createMatch(
      { ...config, map },
      [{ id: 'p1', name: 'Wraith', plane: 3 }, { id: 'p2', name: 'Valkyrie', plane: 4 }],
      0
    );
    const [p1, p2] = match.pilots;
    assert.equal(p1.flight.maxHull, planes[3].hull);
    assert.equal(p2.flight.maxHull, planes[4].hull);
    for (const pilot of snapshot(match, 0).pilots) {
      assert.equal(pilot.arms.rockets, 6);
      assert.equal(pilot.arms.missiles, 2);
    }

    // Fire rocket and hit opponent
    p1.flight.pos = [0, 700, -520];
    p1.flight.yaw = 0;
    p1.flight.pitch = 0;
    p2.flight.pos = [0, 700, -480];
    p2.flight.yaw = 0;
    p1.spawnShield = p2.spawnShield = 0;
    const hullBefore = p2.flight.hull;
    setMatchInput(match, p1.id, { rocket: true }, 25);
    for (let i = 1; i <= 10; i++) tickMatch(match, i * 25);
    assert.equal(p2.flight.hull, hullBefore - CREW_ROCKET_DAMAGE);
    assert.equal(p1.armory.arms.rockets, 5);

    // Fly into central [0, tunnelAltitude, 0] depot to refuel & rearm
    p1.flight.pos = centralRefuelPosition(map);
    p1.flight.fuel = 12;
    p1.flight.lowFuel = true;
    p1.flight.flameout = true;
    p1.flight.hull = 40;
    p1.armory.arms.flare = 2.1;
    p1.armory.arms.evade = 0.25;
    p1.armory.arms.flarePod = { pos: [0, 0, 0], velocity: [0, 0, 0] };
    assert.equal('flarePod' in snapshot(match, 250).pilots[0].arms, false);
    tickMatch(match, 275);
    assert.equal(p1.flight.fuel, p1.flight.maxFuel);
    assert.equal(p1.flight.hull, p1.flight.maxHull);
    assert.equal(p1.armory.arms.rockets, planes[3].rockets);
    assert.equal(p1.armory.arms.flare, 2.1 - STEP);
    assert.ok(p1.armory.arms.evade > 0);
    assert.match(p1.armory.message, map === 1 ? /GLACIER VAULT DEPOT/ : /VOLCANO CORE DEPOT/);
  }
});

test('2-seat duel spawns are separated, match.time advances on finish, and rearmThroughRing rejects tangent start', () => {
  const duel = init();
  const [a, b] = duel.pilots;
  assert.ok(Math.hypot(...a.flight.pos.map((v, i) => v - b.flight.pos[i])) > 6100);
  for (const p of duel.pilots) {
    const [x, y, z] = p.flight.pos;
    assert.ok(Math.hypot(x, z) < ARENA_RADIUS - 300 && y > 650);
    assert.ok(x * Math.sin(p.flight.yaw) + z * Math.cos(p.flight.yaw) < 0);
  }
  assert.notDeepEqual(duelSpawn(undefined, () => 0), duelSpawn(undefined, () => .5));

  // Closest opponent ignores spawn-shielded pilots
  const botMatch = init({ mode: 'bots', difficulty: 'ace' });
  const bot = botMatch.pilots.find(p => p.bot);
  bot.spawnShield = 0;
  botMatch.pilots[0].spawnShield = 2;
  botMatch.pilots[1].spawnShield = 2;
  tickMatch(botMatch, 25);
  assert.equal(bot.input.fire, false);

  // Finishing tick increments match.time
  const beforeTime = duel.time;
  tickMatch(duel, duel.end);
  assert.equal(duel.phase, 'finished');
  assert.equal(duel.time, beforeTime + STEP);

  // rearmThroughRing uses consistent crossing check matching crossesGate
  const ring = { id: 1, pos: [0, 500, 0], yaw: 0, radius: 64, readyAt: 0 };
  const arms = { missiles: 0, maxMissiles: 3, flaresLeft: 0, maxFlares: 4 };
  assert.equal(rearmThroughRing([ring], arms, [0, 500, 0], [0, 500, 10], 1), true);
  assert.equal(rearmThroughRing([ring], { ...arms, missiles: 0 }, [0, 500, 2], [0, 500, 10], 20), false);
});


test('authoritative Crew bots carry difficulty-tier hulls and players rearm at a ring', () => {
  for (const [difficulty, maxHull] of Object.entries(BOT_HULL)) {
    const match = init({ mode: 'bots', difficulty });
    assert.ok(match.pilots.filter(pilot => pilot.bot).every(pilot => pilot.flight.maxHull === maxHull));
    const pilot = match.pilots[0];
    const ring = pilot.rearmRings[2];
    pilot.flight.pos = [ring.pos[0], ring.pos[1], ring.pos[2] - 1];
    pilot.flight.yaw = 0;
    pilot.armory.arms.missiles = 0;
    pilot.armory.arms.flaresLeft = 0;
    tickMatch(match, 25);
    assert.equal(pilot.armory.arms.missiles, 3);
    assert.equal(pilot.armory.arms.flaresLeft, pilot.armory.arms.maxFlares);
    const state = snapshot(match, 25).pilots[0];
    assert.ok(state.rearmCooldowns[2] > 14);
    assert.match(state.message, /REARM CHECKPOINT/);
  }
});

function approachPower(pilot, power) {
  const gate = pilot.powerGates.find(g => g.power === power);
  const [x, y, z] = gate.pos;
  pilot.flight.yaw = gate.yaw;
  pilot.flight.pos = [x - Math.sin(gate.yaw), y, z - Math.cos(gate.yaw)];
  pilot.spawnShield = 0;
  return gate;
}

test('Crew powers are opt-in match rules and cannot be enabled through flight input', () => {
  assert.equal(validateRules({ ...config, superpowers: 'true' }), null);
  assert.equal(validateRules({ ...config, superpowers: true }).superpowers, true);
  const match = init();
  setMatchInput(match, 'blue', { superpowers: true, powers: { turbo: 7 } }, 1, 1);
  tickMatch(match, 25);
  assert.equal(match.pilots[0].powerGates, undefined);
  assert.equal(match.pilots[0].flight.powers, undefined);
});

test('Crew pilots share scattered hoops but collect and recharge them independently', () => {
  for (const map of [0, 1]) {
    const match = init({ superpowers: true, map });
    const [pilot, other] = match.pilots;
    assert.deepEqual(pilot.powerGates, other.powerGates);
    assert.equal(pilot.powerGates.length, 12);
    for (const [i, a] of pilot.powerGates.entries()) {
      for (const b of pilot.powerGates.slice(i + 1)) {
        assert.ok(Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2]) >= 480);
      }
    }
    approachPower(pilot, 'turbo');
    tickMatch(match, 25);
    const [a, b] = snapshot(match, 25).pilots;
    assert.equal(a.flight.powers.turbo, 7);
    assert.equal(a.pickup.power, 'turbo');
    assert.equal(a.powerReadyAt[0], 14 + STEP);
    assert.equal(b.powerReadyAt[0], 0);
    assert.equal(b.pickup, undefined);
    approachPower(other, 'turbo');
    approachPower(pilot, 'turbo');
    tickMatch(match, 50);
    assert.equal(other.flight.powers.turbo, 7);
    assert.equal(pilot.flight.powers.turbo, 7 - STEP);
    const speed = pilot.flight.speed;
    for (let frame = 3; frame <= 40; frame++) tickMatch(match, frame * 25);
    assert.ok(pilot.flight.speed > speed);
  }
});

test('Crew shield absorbs a shot on the pickup tick', () => {
  const match = init({ superpowers: true });
  const [pilot, owner] = match.pilots;
  const gate = approachPower(pilot, 'shield');
  const hull = pilot.flight.hull;
  match.shots.push({ kind: 'tracer', owner, pos: [...gate.pos], velocity: [0, 0, 1], life: 2 });
  tickMatch(match, 25);
  assert.equal(pilot.flight.powers.shield, 7);
  assert.equal(pilot.flight.hull, hull);
  assert.equal(match.shots.length, 0);
  assert.equal(owner.hits, 0);
});

test('Crew invisibility clears existing locks and incoming missile guidance', () => {
  const match = init({ superpowers: true });
  const [pilot, owner] = match.pilots;
  const { pos: [x, y, z] } = approachPower(pilot, 'cloak');
  owner.armory.target = pilot.flight;
  owner.armory.lockProgress = 1;
  const shot = { kind: 'missile', owner, pos: [x, y, z - 150], velocity: [0, 0, 350], target: pilot.flight, life: 2 };
  match.shots.push(shot);
  tickMatch(match, 25);
  assert.equal(pilot.flight.powers.cloak, 7);
  assert.equal(shot.target, null);
  assert.equal(shot.decoyed, true);
  assert.equal(owner.armory.target, null);
  assert.equal(owner.armory.lockProgress, 0);
});

test('Crew accepts the forest on both teams, exposes the host map and honors the bridge clearance', () => {
  const rules = validateRules({ ...config, map: 2, superpowers: true });
  assert.equal(rules.map, 2);
  assert.equal(validateRules({ ...config, map: 3 }), null);
  for (const mode of ['duel', 'bots']) {
    const match = init({ ...rules, mode });
    assert.equal(snapshot(match, 0).rules.map, 2);
    const [under, deck] = match.pilots;
    for (const pilot of match.pilots) {
      assert.ok(pilot.powerGates.length);
      assert.equal(pilot.flight.death, 0);
    }
    under.flight.pos = [-240, 85, -365];
    deck.flight.pos = [-240, 156, -365];
    under.flight.yaw = deck.flight.yaw = 0;
    tickMatch(match, 25);
    assert.equal(under.flight.death, 0);
    assert.equal(deck.deaths, 1);
  }
});

test('Crew starts across the map with a shared ten-second approach', () => {
  const match = init();
  const [blue, red] = match.pilots;
  const distance = () => Math.hypot(...blue.flight.pos.map((v, i) => v - red.flight.pos[i]));
  assert.ok(distance() > 4500);
  for (let step = 1; step < 400; step++) {
    setMatchInput(match, 'blue', { rocket: true, fire: true }, step * 25);
    tickMatch(match, step * 25);
  }
  assert.ok(distance() > 3800 && distance() < 6200);
  assert.equal(match.shots.length, 0);
  assert.equal(blue.armory.arms.rockets, 6);
  setMatchInput(match, 'blue', { rocket: true }, 10000);
  tickMatch(match, 10000);
  assert.equal(blue.armory.arms.rockets, 5);
  assert.equal(red.spawnShield, 0);
});

test('Crew applies the same tracking cone, charge time and narrow gun correction', () => {
  const match = init();
  const [own, rival] = match.pilots;
  for (const [i,p] of match.pilots.entries()) {
    p.spawnShield = 0;
    p.flight.pos = [i*70,750,i*600];
    p.flight.yaw = 0;
  }
  for (let frame = 1; frame <= 26; frame++) {
    tickMatch(match, frame*25);
    if (frame === 25) assert.ok(own.armory.lockProgress < 1);
  }
  assert.equal(own.armory.lockProgress, 1);
  rival.flight.pos[0] = 105;
  setMatchInput(match, 'blue', { fire: true }, 675);
  tickMatch(match, 675);
  assert.equal(own.armory.target, rival.flight);
  assert.equal(match.shots[0].assisted, false);
  rival.flight.pos[0] = 175;
  tickMatch(match, 700);
  assert.equal(own.armory.target, null);
  assert.equal(own.armory.lockProgress, 0);
});

test('Crew holds ten seconds at 40 Hz then enforces the full 2.5 second cooldown', () => {
  const match = init();
  const [own] = match.pilots;
  own.spawnShield = 0;
  own.flight.pos = [0, 760, -900];
  own.flight.yaw = 0;
  const step = frame => {
    setMatchInput(match, own.id, { fire: true }, frame * 25);
    tickMatch(match, frame * 25);
  };
  const arms = own.armory.arms;
  for (let frame = 1; frame < 400; frame++) step(frame);
  assert.equal(arms.overheated, false);
  step(400);
  assert.equal(arms.overheated, true);
  const rounds = arms.gunShots;
  assert.ok(rounds > 70);
  for (let frame = 401; frame < 500; frame++) step(frame);
  assert.equal(arms.gunShots, rounds);
  assert.equal(arms.overheated, true);
  step(500);
  assert.equal(arms.overheated, false);
  assert.equal(arms.gunShots, rounds + 1);
});
