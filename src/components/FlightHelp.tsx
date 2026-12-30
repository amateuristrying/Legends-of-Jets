import type { GameSettings } from '../engine/types';

export function FlightHelp({ settings, close }: { settings: GameSettings; close: () => void }) {
  const key = (action: keyof GameSettings['bindings']) => {
    const value = settings.bindings[action];
    return value === ' ' ? 'Space' : value.toUpperCase();
  };
  const topics = [
    [
      'How do I get airborne?',
      [
        'Choose Free Flight and tap Play to practice without enemies.',
        `Drag the left stick to steer. On a keyboard, use ${key('climb')} to climb, ${key('dive')} to dive and ${key('left')} / ${key('right')} to turn.`,
        `Hold Boost (${key('boost')}) to speed up or Brake (${key('brake')}) to turn tighter. Hold Fire (${key('gun')}) for the cannon and release to cool it down.`,
      ],
    ],
    [
      'How do I fly with a friend?',
      [
        'Open Crew in the online game. Share your six-digit pilot code and keep the tab open. Reloading changes the code.',
        'Your friend enters the code and chooses Send Invite. Accept the invitation in Crew.',
        'Choose Deathmatch or Crew vs Bots. Select your friend, then Create Lobby & Invite. Your friend selects Join. The host selects Start Match once everyone is ready.',
      ],
    ],
    [
      'How do I find my opponent and keep a lock?',
      [
        'In a duel, watch the edge of your radar. An amber sweep shows the general direction of a distant opponent every five seconds. Turn toward it and close to 4.2 km for a precise contact.',
        'Keep the enemy inside the sight arcs for 0.65 seconds. The amber ring shows progress. Follow the green box as it moves. A sharp turn or cover breaks the lock.',
        'Inside cannon range, aim at the small circle ahead of the aircraft. The gun only corrects small errors. Fire in bursts.',
      ],
    ],
    [
      'Where should I start?',
      [
        'Try Free Flight to practice. For a low pass, select a map and choose Fly through. Survival sends waves of enemies. Team Battle offers duels and team fights against bots. In these battles, use the first ten seconds to position yourself and line up a shot.',
        'Select Story and press Play to open the campaign. The first mission teaches you how to dodge missiles. Time Trials records your fastest route through the gates.',
      ],
    ],
    [
      'How do I steer and evade missiles?',
      [
        `Drag the left stick or use the arrow keys. You can also steer with ${key('left')} and ${key('right')}. Boost to close distance, brake to tighten your turn and roll to change your angle.`,
        `When a missile approaches, bank left or right. Inside 640 m, tap Flare or press ${key('flare')}. Keep turning as the missile passes. Each charge releases three decoys.`,
      ],
    ],
    [
      'What do the weapon colors mean?',
      [
        `Hold Fire or ${key('gun')} for the cannon. The red fill shows heat. Release early to cool down. After 10 seconds of continuous fire, the gun cools for 2.5 seconds.`,
        `On mobile, use the circular arrows to swap weapons, then tap the launcher. Red means empty. Line up an enemy within 4.2 km and wait for green before firing a guided missile (${key('missile')}). Rockets (${key('rocket')}) fly straight, so aim ahead of moving planes.`,
        'Start with two missiles and six rockets. Green rings refill missiles and flares. The central depot also restores rockets, fuel and hull.',
      ],
    ],
    [
      'How do bot difficulty and superpowers work?',
      [
        'Auto follows the mission or wave. Choose Easy, Medium, Hard or Legend for a fixed challenge. Harder pilots react sooner and dodge more often.',
        'Turn on Superpowers above the mode cards before launch. Fly through cyan for turbo, purple for invisibility or gold for invulnerability. Each lasts seven seconds.',
      ],
    ],
    [
      'Which settings affect how the jet flies?',
      [
        'Arcade is forgiving. Sim-Lite models energy loss and stalls. Tap the sliders beside the camera button to adjust sensitivity during flight. Use Settings to invert pitch. You can also rebind keys.',
        'Weather changes light and visibility. Auto render detail adjusts resolution during flight. Choose a lower detail level for smoother play on slower phones.',
      ],
    ],
    [
      'Why can I hear music but no engine?',
      [
        'Check Engine & Tactical Audio and SFX Volume in Settings. Music has its own switch and volume. Engine sound starts in flight. Tap the game again after returning from another app.',
      ],
    ],
    [
      'How do I play fullscreen on iPhone?',
      [
        'In Safari, tap Share → Add to Home Screen. Leave Open as Web App on if shown, tap Add, then launch Legends of Jets from its icon. The fullscreen button in the browser reopens these options.',
        'For a quick start, tap Play in portrait and turn sideways. Rotate without tapping to choose a mode in the hangar. Returning to portrait pauses solo play. Crew matches keep running.',
      ],
    ],
  ] as const;
  return (
    <div className="modal-backdrop" onClick={close}>
      <section
        className="modal-panel flight-help"
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close();
        }}
      >
        <button autoFocus className="close-btn" aria-label="Close help" onClick={close}>
          ×
        </button>
        <span className="eyebrow">PILOT GUIDE</span>
        <h2 id="help-title">How to Play</h2>
        {topics.map(([title, lines], i) => (
          <details key={title} open={i === 0}>
            <summary>{title}</summary>
            {i < 2 ? (
              <ol>
                {lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ol>
            ) : (
              lines.map((line) => <p key={line}>{line}</p>)
            )}
          </details>
        ))}
      </section>
    </div>
  );
}
