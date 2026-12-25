import { FullscreenButton } from './DisplayMode';
import { finishCount, finishFor } from '../engine/livery';
import { useRef } from 'react';
import type { GameSettings, PlaneSpec } from '../engine/types';
import { DIFFICULTY_LABELS } from '../../shared/combat-rules.js';

const icons = {
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2M12 17v.2',
  story: 'M12 7Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 7v13',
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
export const modeNames = ['Survival', 'Free Flight', 'Superpowers', 'Time Trials', 'Team Battle'] as const;
interface Props {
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
    panel: 'help' | 'pilotlog' | 'maps' | 'planes' | 'settings' | 'campaign' | 'skirmish' | 'powers' | 'timetrial' | 'crew'
  ) => void;
  launch: (mode: 'endless' | 'survival') => void;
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
  launch,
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
  const dedicated = modeNames[mode] === 'Superpowers';
  const hasBots = modeNames[mode] !== 'Time Trials' && modeNames[mode] !== 'Free Flight';
  const powersEnabled = dedicated || superpowers;
  const drag = useRef<number | null>(null);
  const play = (index: number) => {
    switch (modeNames[index]) {
      case 'Survival': return launch('survival');
      case 'Free Flight': return launch('endless');
      case 'Superpowers': return open('powers');
      case 'Time Trials': return open('timetrial');
      case 'Team Battle': return open('skirmish');
    }
  };
  const stats = [
    ['speed', 'Speed', aircraft.speed, 128],
    ['agility', 'Agility', aircraft.turn, 1.32],
    ['hull', 'Hull', aircraft.hull, 135],
  ] as const;
  return (
    <main id="hangar" inert={inactive} aria-label="Flight deck">
      <header className="deck-header" data-hangar-intro>
        <div className="wordmark">
          <svg width="57" height="36" viewBox="0 0 64 40" fill="currentColor" aria-hidden="true">
            <path d="M0 5h24l3 6H6zm8 9h17l2 5H13zm8 8h10l2 5h-7zM64 5H40l-3 6h21zm-8 9H39l-2 5h14zm-8 8H38l-2 5h7zM32 1l6 20-6 17-6-17z" />
          </svg>
          <strong>
            Legends <em>of</em> Jets
          </strong>
        </div>
        <nav aria-label="Main">
          <span aria-current="page">
            <Icon name="fly" />
            Fly
          </span>
          <button onClick={() => open('campaign')}><Icon name="story" />Story</button>
          <button onClick={() => open('planes')}>
            <Icon name="fleet" />
            Aircraft
          </button>
          <button onClick={() => open('pilotlog')}>
            <Icon name="log" />
            Pilot Log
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
          <FullscreenButton notify={notify} />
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
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = e.clientX;
          }}
          onPointerMove={(e) => {
            if (drag.current === null) return;
            rotate(((e.clientX - drag.current) * 6) / innerWidth);
            drag.current = e.clientX;
          }}
          onLostPointerCapture={() => {
            drag.current = null;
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
              <label className="bot-choice" title="Auto follows the mission or wave. Team Battle and Superpowers default to Medium.">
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
            <button className="power-choice" role="switch" aria-label="Superpowers" aria-checked={powersEnabled}
              disabled={dedicated} onClick={() => configure({superpowers: !superpowers})}
              title={dedicated ? 'Always on in Superpowers mode' : 'Cyan for Turbo, purple for Invisibility, gold for Immortality'}>
              Superpowers
              {dedicated ? <b>Always on</b> : <span className="power-track" aria-hidden="true" />}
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
          {modeNames.map((label, i) => (
            <button
              key={label}
              className={'mode art-' + [3, 4, 5, 2, 1][i]}
              aria-pressed={i === mode}
              onClick={() => (i === mode ? play(i) : selectMode(i))}
            >
              {i === mode && (
                <i>
                  <Icon name="check" />
                </i>
              )}
              <strong>{label}</strong>
            </button>
          ))}
          <button className="launch" onClick={() => play(mode)} aria-label={'Play ' + modeNames[mode]}>
            <strong>Play</strong>
            <Icon name="go" />
          </button>
        </div>
      </section>
    </main>
  );
}
