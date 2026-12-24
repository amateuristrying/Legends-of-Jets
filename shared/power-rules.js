// Shared by the local simulation and the authoritative Crew worker.
export const POWER_DURATION = 7;
export const POWER_COOLDOWN = 14;

// Crossing the plane of the hoop is required, even at turbo speed.
export function crossesGate(gate, yaw, before, after) {
  const nx = Math.sin(yaw),
    nz = Math.cos(yaw);
  const side = (p) => (p[0] - gate.pos[0]) * nx + (p[2] - gate.pos[2]) * nz;
  const a = side(before),
    b = side(after);
  if (a * b > 0 || a === b) return false;
  const t = a / (a - b);
  const x = before[0] + (after[0] - before[0]) * t - gate.pos[0];
  const y = before[1] + (after[1] - before[1]) * t - gate.pos[1];
  const z = before[2] + (after[2] - before[2]) * t - gate.pos[2];
  return x * x + y * y + z * z <= gate.radius * gate.radius;
}

export function collectPower(gates, flight, previous, time) {
  if (flight.death || flight.recovered) return;
  for (const gate of gates) {
    if (gate.readyAt > time || !crossesGate(gate, gate.yaw, previous, flight.pos)) continue;
    const powers = flight.powers ?? { turbo: 0, cloak: 0, shield: 0 };
    flight.powers = { ...powers, [gate.power]: POWER_DURATION };
    gate.readyAt = time + POWER_COOLDOWN;
    return gate.power;
  }
}

export function tickPowers(flight, dt) {
  const powers = flight.powers;
  if (!powers) return;
  const tick = (time) => (time - dt < 1e-8 ? 0 : time - dt);
  // Prediction must never modify the last received network snapshot.
  flight.powers = { turbo: tick(powers.turbo), cloak: tick(powers.cloak), shield: tick(powers.shield) };
}

// All pilots see the same fixed positions, mirrored about the arena center.
// Cooldowns are per pilot, just like Crew's green rearm rings.
export function crewPowerGates(map, height) {
  const pairs = [
    ['turbo', -132, -218, 550, 0.18],
    ['cloak', 410, -622, 445, -0.93],
    ['shield', -612, 128, 635, -1.04],
    ['turbo', 1075, -310, 530, 1.35],
    ['cloak', -354, -990, 605, 0.46],
    ['shield', 826, 720, 392, 0.77],
  ];
  return pairs.flatMap(([power, x, z, y, yaw]) =>
    [1, -1].map((side) => ({
      power,
      yaw,
      radius: 68,
      readyAt: 0,
      pos: [side * x, Math.max(y, height(side * x, side * z, map) + 115), side * z],
    }))
  );
}
