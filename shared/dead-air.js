// Dead Air starts in level formation. Contacts fly in from twelve o'clock.
export function formAmbush(enemies, flight) {
  // The center aircraft trails the formation to leave room for the flare cue.
  enemies.forEach((enemy, i) => {
    enemy.pos = [
      flight.pos[0] + (i - 2) * 215,
      flight.pos[1] + (i % 2) * 34,
      flight.pos[2] + 2520 + (i === 2 ? 255 : Math.abs(i - 2) * 64),
    ];
    enemy.yaw = Math.PI;
  });
}

function inbound(source, target, speed, visual) {
  const delta = target.pos.map((v, i) => v - source.pos[i]);
  const length = Math.hypot(...delta) || 1;
  return {
    kind: 'enemyMissile',
    pos: [...source.pos],
    velocity: delta.map((v) => (v * speed) / length),
    size: visual ? 6 : 7,
    life: visual ? 8 : 10,
    target,
    visual,
    damage: visual ? 0 : 32,
    ownerName: 'OBSIDIAN',
  };
}

// Wingmen are removed on missile contact. The third launch waits for both
// impacts so changes to aircraft speed cannot put the story out of sequence.
export function stepAmbush(m, flight, tell) {
  for (const ally of m.allies) {
    ally.pos = [flight.pos[0] + (ally.index ? 49 : -49), flight.pos[1] + 3, flight.pos[2] + 64];
    if (m.phaseTime < (ally.index ? 1.85 : 0.5)) continue;
    // Reacquire if an obstacle or a reset removed the shot before contact.
    if (m.shots.some((shot) => shot.visual && shot.target === ally)) continue;
    const source = m.enemies[ally.index ? 4 : 0];
    if (!source) continue;
    m.shots.push(inbound(source, ally, 510, true));
    if (m.allies.some((a) => a.index === 0 && (a.hp === undefined || a.hp > 0))) {
      tell(m, 'WING TWO • Five contacts ahead! Missiles inbound');
    }
  }
  if (m.allies.length) return;
  if (!m.intro.launched && m.enemies.length) {
    const attacker = m.enemies[2] ?? m.enemies[0];
    m.intro.launched = true;
    m.shots.push(inbound(attacker, flight, 270, false));
    if (m.intro.teach) m.lesson = { elapsed: 0, range: 0 };
    tell(m, 'OVERLORD • Both wingmen down. Missile tracking you!');
  }
  const threat = m.shots.find((shot) => shot.target === flight && shot.kind === 'enemyMissile');
  if (threat) {
    if (m.lesson) m.lesson.range = Math.hypot(...threat.pos.map((v, i) => v - flight.pos[i]));
    return;
  }
  m.lesson = undefined;
  m.phase = 'combat';
  m.phaseTime = 0;
  tell(
    m,
    m.intro.hit ? 'HULL HIT • Flare inside 640 m next time' : 'THREAT CLEAR • Engage the remaining aircraft'
  );
}
