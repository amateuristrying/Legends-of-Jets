import { Wordmark } from './Wordmark';
import { FullscreenButton } from './DisplayMode';
import { finishCount, finishFor } from '../engine/livery';
import { useRef } from 'react';
import type { GameSettings, PlaneSpec } from '../engine/types';
import { DIFFICULTY_LABELS } from '../../shared/combat-rules.js';

const icons = {
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2M12 17v.2',
  fly: 'M12 2 14 9 22 15V17L14 14 13 19 16 21V22L12 21 8 22V21L11 19 10 14 2 17V15L10 9Z',
  fleet: 'M2 18V8L12 3 22 8V18 M6 18V10H18V18 M6 14H18 M6 18H18',
  log: 'M5 3H19V21H5Z M9 8H15 M9 12H15 M9 16H12 M3 7H6 M3 12H6 M3 17H6',
  crew: 'M15 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M4 20v-1a7.5 5 0 0 1 15 0v1 M18 5q6 3 0 6 M20 15q3 1 3 5',
  sound: 'M3 9H7L12 5V19L7 15H3Z M16 8Q20 12 16 16 M19 5Q26 12 19 19',
  mute: 'M3 9H7L12 5V19L7 15H3Z M16 9L22 15 M16 15L22 9',
  settings:
    'M9 4 10 2H14L15 4 18 5 20 5 22 9 20 11V13L22 15 20 19 18 19 15 20 14 22H10L9 20 6 19 4 19 2 15 4 13V11L2 9 4 5 6 5Z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  speed: 'M3 18a10 10 0 1 1 18 0 M12 14 18 8 M11 14a1 1 0 1 1 2 0 1 1 0 1 1-2 0',
  agility: 'M5 18Q6 7 20 7L15 3 M20 7 16 12 M3 12 5 8 M10 19 11 15',
  hull: 'M12 2 21 6 20 14Q19 18 12 22 5 18 4 14L3 6Z',
  left: 'M15 5 8 12 15 19',
  right: 'M9 5 16 12 9 19',
  pin: 'M19 10Q19 15 12 22 5 15 5 10A7 7 0 1 1 19 10 M14.4 10A2.4 2.4 0 1 1 9.6 10 2.4 2.4 0 1 1 14.4 10',
  rotate: 'M5 9C-5 15 11 20 20 15 27 10 14 7 9 8 M12 5 8 8 12 11',
  glide: 'M22 2 2 10l8 3.5L14 22 22 2ZM10 13.5 22 2',
  book: 'M12 6Q7 2 2 5v15q5-3 10 1 5-4 10-1V5Q17 2 12 6v15M5 10q2-1 4 .3M15 10.3q2-1.3 4-.3M5 13q2-1 4 .3M15 13.3q2-1.3 4-.3',
  timer: 'M21 13a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM10 1h4M12 1v3M19 7l1.5-1.5M12 8v5l3-2',
  team: 'M15.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM5.5 20v-2a6.5 5.5 0 0 1 13 0v2ZM5 5a3 3 0 0 0 0 6M5 13q-4 0-4 5h2M19 5a3 3 0 0 1 0 6M19 13q4 0 4 5h-2',
  check: 'M4 12 10 18 20 6',
  go: 'M4 4 11 12 4 20 M12 4 19 12 12 20',
};
function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  );
}

function GuideArtwork() {
  // Reuse the spiral silhouette at different scales over the Free Flight peaks.
  const mark = `M34 76C27 75 24 69 27 62C29 56 35 55 40 50
    C49 42 51 31 46 22C42 13 33 10 24 13C12 17 5 31 8 42
    C10 50 20 53 28 48C37 43 42 33 36 24C31 17 19 22 17 30
    C15 37 19 42 24 40Q31 37 26 32C23 28 30 26 32 31
    C36 40 24 47 18 43C11 39 12 29 18 23C25 16 36 15 40 24
    C46 36 36 48 26 52C16 56 5 52 4 43C0 29 10 11 22 6
    C39 -2 55 8 59 24C65 48 44 54 41 65Q40 75 34 76Z
    M32 86Q42 77 46 85Q51 95 43 99Q24 101 32 86Z`;
  return (
    <span className="guide-art" aria-hidden="true">
      {['left', 'top', 'right', 'center'].map(position => (
        <svg key={position} className={`mark-${position}`} viewBox="0 0 62 100" fill="currentColor">
          <path d={mark} />
        </svg>
      ))}
    </span>
  );
}

// Row-major order in the flight-modes artwork. Play occupies the final cell.
const modes = [
  { label: 'Survival', icon: 'hull', caption: 'Endure the skies.' },
  { label: 'Free Flight', icon: 'glide', caption: 'Explore freely.' },
  { label: 'Story', icon: 'book', caption: 'Uncover the tale.' },
  { label: 'Time Trials', icon: 'timer', caption: 'Beat the clock.' },
  { label: 'Team Battle', icon: 'team', caption: 'Team up.' },
] as const;
export const modeNames = modes.map(({ label }) => label);

interface Props {
  callsign: string;
  aircraft: PlaneSpec;
  livery: number;
  paint: (index: number) => void;
  map: string;
  atmosphere: string;
  inactive: boolean;
  botDifficulty: GameSettings['botDifficulty'];
  superpowers: boolean;
  configure: (patch: Partial<Pick<GameSettings, 'botDifficulty' | 'superpowers'>>) => void;
  open: (
    panel: 'fullscreen' | 'help' | 'pilotlog' | 'maps' | 'planes' | 'settings' | 'crew'
  ) => void;
  play: () => void;
  cycle: (dir: number) => void;
  rotate: (angle: number) => void;
  sound: boolean;
  unlockMusic: boolean;
  toggleSound: () => void;
  mode: number;
  selectMode: (index: number) => void;
  notify: (message: string) => void;
}

export function Hangar({
  callsign,
  aircraft,
  livery,
  paint,
  map,
  atmosphere,
  inactive,
  botDifficulty,
  superpowers,
  configure,
  open,
  play,
  cycle,
  rotate,
  sound,
  unlockMusic,
  toggleSound,
  mode,
  selectMode,
  notify,
}: Props) {
  const audioAction = unlockMusic ? 'Play music' : sound ? 'Mute audio' : 'Enable audio';
  const [name, model] = aircraft.name.split(' ');
  const hasBots = modeNames[mode] !== 'Time Trials' && modeNames[mode] !== 'Free Flight';
  const drag = useRef<{ id: number; x: number } | null>(null);
  const stats = [
    ['speed', 'Speed', aircraft.speed, 128],
    ['agility', 'Agility', aircraft.turn, 1.32],
    ['hull', 'Hull', aircraft.hull, 135],
  ] as const;
  return (
    <main id="hangar" inert={inactive} aria-label="Flight deck">
      <header className="deck-header" data-hangar-intro>
        <Wordmark />
        <nav aria-label="Main">
          <span aria-current="page">
            <Icon name="fly" />
            Fly
          </span>
          <button onClick={() => open('planes')}>
            <Icon name="fleet" />
            Aircraft
          </button>
          <button aria-label="Pilot Log" onClick={() => open('pilotlog')}>
            <Icon name="log" />
            Pilot Log
            <small className="pilot-tag">{callsign}</small>
          </button>
          <button onClick={() => open('crew')}>
            <Icon name="crew" />
            Crew
          </button>
          <button onClick={() => open('help')}><Icon name="help" />Help</button>
        </nav>
        <div className="tools">
          <button
            data-audio-toggle
            aria-label={audioAction}
            title={audioAction}
            onClick={toggleSound}
          >
            <Icon name={sound ? 'sound' : 'mute'} />
            {unlockMusic && <span className="music-hint">Play music</span>}
          </button>
          <FullscreenButton notify={notify} onOptions={() => open('fullscreen')} />
          <button aria-label="Settings" title="Settings" onClick={() => open('settings')}>
            <Icon name="settings" />
          </button>
        </div>
      </header>
      <div className="deck-main">
        <section className="spec" data-hangar-intro>
          <div data-aircraft>
            <div className="kicker">
              <i />
              {aircraft.role}
            </div>
            <h1 className={name.length >= 7 ? 'long' : ''}>
              {name} <span>{model}</span>
            </h1>
            <div className="ratings">
              {stats.map(([icon, label, value, max]) => (
                <div key={icon}>
                  <Icon name={icon} />
                  <span>{label}</span>
                  <div className="gauge">
                    <div style={{ width: Math.round((value / max) * 100) + '%' }} />
                  </div>
                  <b>{value}</b>
                </div>
              ))}
            </div>
          </div>
          <div className="chooser">
            <button onClick={() => cycle(-1)} aria-label="Previous aircraft">
              <Icon name="left" />
            </button>
            <button onClick={() => open('planes')}>Change aircraft</button>
            <button onClick={() => cycle(1)} aria-label="Next aircraft">
              <Icon name="right" />
            </button>
          </div>
          <div className="paints" role="group" aria-label="Aircraft livery">
            <span>Livery</span>
            {Array.from({ length: finishCount }, (_, i) => {
              const { name, color, accent } = finishFor(aircraft, i);
              const css = (rgb: number[]) =>
                'rgb(' + rgb.map((value) => Math.round(value * 255)).join(',') + ')';
              return (
                <button
                  key={name}
                  onClick={() => paint(i)}
                  title={name}
                  aria-label={name + ' livery'}
                  aria-pressed={i === livery}
                >
                  <i
                    style={{
                      background: 'linear-gradient(117deg,' + css(color) + ' 60%,' + css(accent) + ' 60%)',
                    }}
                  />
                </button>
              );
            })}
          </div>
        </section>
        <div
          className="orbit"
          onPointerDown={(e) => {
            if (e.button !== 0 || drag.current !== null) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id: e.pointerId, x: e.clientX };
          }}
          onPointerMove={(e) => {
            if (!drag.current || drag.current.id !== e.pointerId) return;
            const width = e.currentTarget.getBoundingClientRect().width || innerWidth;
            rotate(((e.clientX - drag.current.x) * 6) / width);
            drag.current.x = e.clientX;
          }}
          onPointerUp={(e) => {
            if (drag.current?.id === e.pointerId) drag.current = null;
          }}
          onPointerCancel={(e) => {
            if (drag.current?.id === e.pointerId) drag.current = null;
          }}
          onLostPointerCapture={(e) => {
            if (drag.current?.id === e.pointerId) drag.current = null;
          }}
        >
          <span>
            <Icon name="rotate" />
            Drag to rotate
          </span>
        </div>
      </div>
      <section aria-label="Flight modes" className="deck-bottom">
        <div className="mode-heading" data-hangar-intro>
          <strong>Select mode</strong>
          <i />
          <div className="flight-options" role="group" aria-label="Flight options">
            {hasBots && (
              <label className="bot-choice" title="Auto follows the mission or wave. Team Battle defaults to Medium.">
                <span>Bots</span>
                <select aria-label="Bot difficulty" value={botDifficulty}
                  onChange={e => configure({botDifficulty: e.target.value as GameSettings['botDifficulty']})}>
                  <option value="auto">Auto</option>
                  {Object.entries(DIFFICULTY_LABELS).map(([value,label]) =>
                    <option key={value} value={value}>{label}</option>
                  )}
                </select>
                <Icon name="right" />
              </label>
            )}
            <button className="power-choice" role="switch" aria-label="Superpowers" aria-checked={superpowers}
              onClick={() => configure({superpowers: !superpowers})}
              title="Cyan for Turbo, purple for Invisibility, gold for Immortality">
              Superpowers
              <span className="power-track" aria-hidden="true" />
            </button>
          </div>
          <button className="deck-map" onClick={() => open('maps')} title="Free flight and survival map">
            <Icon name="pin" />
            {map}
            <span>/</span>
            {atmosphere}
            <Icon name="right" />
          </button>
        </div>
        <div className="mode-dock">
          {modes.map(({ label, icon, caption }, i) => (
            <button
              key={label}
              className="mode"
              aria-label={label}
              aria-describedby={`mode-caption-${i}`}
              aria-pressed={i === mode}
              onClick={() => (i === mode ? play() : selectMode(i))}
            >
              <Icon name={icon} />
              <strong>{label}</strong>
              <small id={`mode-caption-${i}`}>{caption}</small>
              <span className="mode-arrow">
                <Icon name={i === mode ? 'check' : 'right'} />
              </span>
            </button>
          ))}
          <button
            className="mode how-to-play"
            aria-label="How to Play"
            aria-describedby="guide-caption"
            aria-haspopup="dialog"
            onClick={() => open('help')}
          >
            <GuideArtwork />
            <Icon name="help" />
            <strong>How to Play</strong>
            <small id="guide-caption">Learn to fly.</small>
            <span className="mode-arrow"><Icon name="right" /></span>
          </button>
          <button className="launch" onClick={play} aria-label={'Play ' + modeNames[mode]}>
            <strong>Play</strong>
            <Icon name="go" />
          </button>
        </div>
      </section>
    </main>
  );
}
