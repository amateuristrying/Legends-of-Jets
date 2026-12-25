import { useEffect, useRef, useState, type PointerEvent } from 'react';

type Held = 'boost' | 'brake' | 'gun';
type Launcher = 'rocket' | 'missile';
type Action = Launcher | 'flare' | 'roll';

interface Props {
  race: boolean;
  inactive: boolean;
  rockets: number;
  missiles: number;
  locked: boolean;
  flareReady: boolean;
  flareCue?: boolean;
  heat: number;
  overheated: boolean;
  steer: (x: number, y: number) => void;
  hold: (action: Held, down: boolean) => void;
  press: (action: Action) => void;
}

const icons = {
  boost: <path d="M3 14 16 3l13 11v4L16 11 3 18zm0 12 13-11 13 11v4l-13-7-13 7z" />,
  brake: (
    <g transform="rotate(17 16 16)">
      <rect x="2" y="11" width="28" height="10" rx="2" />
      <path d="M6 9V6h20v3M6 23v3h20v-3" fill="none" stroke="currentColor" strokeWidth="2.2" />
    </g>
  ),
  roll: (
    <g>
      <path d="M14.3 5Q16-2 17.7 5L18 13l12 4v2l-12-1-1 8 4 2v1H11v-1l4-2-1-8-12 1v-2l12-4z" />
      <path d="M4 13C7 6 24 6 28 13m-1-4 1 4-4-1" stroke="currentColor" fill="none" strokeWidth="1.6" />
    </g>
  ),
  flare: (
    <g transform="rotate(43 16 16)">
      <path d="M10 3h12v4H10zm1 5h10l-1 10h-8zM13 19h6v3h-6z" />
      <path d="m12 23-3 5m7-4v7m4-8 3 5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    </g>
  ),
  gun: (
    <g transform="rotate(45 16 16)">
      <path d="M12.6 11Q13.4 4 16 0q2.6 4 3.4 11zM12 12h8v14h-8zm.7 14.8h6.6v1.1h-6.6zM12 28.6h8V32h-8z" />
    </g>
  ),
  rocket: (
    <g transform="rotate(43 16 16)">
      <path d="M11 19V11Q11 4 16 0q5 4 5 11v8l-5 3zm-1-6-4 7v6l4-4zm12 0 4 7v6l-4-4zm-9 10 3 9 3-9-3 1z" />
      <circle cx="16" cy="10" r="2.4" fill="#13334c" />
    </g>
  ),
  missile: (
    <g transform="rotate(43 16 16)">
      <path d="M14 8q0-4 2-8 2 4 2 8v5l6 7v2l-6-2v5l3 4v2l-5-2-5 2v-2l3-4v-5l-6 2v-2l6-7z" />
    </g>
  ),
  swap: (
    <path
      d="M4 14a12 12 0 0 1 21-6l2 3m0-8v8h-8M28 18a12 12 0 0 1-21 6l-2-3m0 8v-8h8"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  ),
};

function icon(name: keyof typeof icons) {
  return (
    <svg viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
      {icons[name]}
    </svg>
  );
}

const shortName = { rocket: 'RKT', missile: 'MSL' };

export function TouchControls({
  race,
  inactive,
  rockets,
  missiles,
  locked,
  flareReady,
  flareCue,
  heat,
  overheated,
  steer,
  hold,
  press,
}: Props) {
  const heatPct = overheated ? 100 : Math.round(Math.min(1, Math.max(0, heat)) * 100);
  const [weapon, setWeapon] = useState<Launcher>('rocket');
  const other = weapon === 'rocket' ? 'missile' : 'rocket';
  const ammo = { rocket: rockets, missile: missiles };
  const owner = useRef<number | null>(null);
  const stickRef = useRef<HTMLDivElement>(null);
  const heldBy = useRef(new Map<Held, { pointerId: number; button: HTMLButtonElement }>());

  const steerRef = useRef(steer);
  const holdRef = useRef(hold);
  steerRef.current = steer;
  holdRef.current = hold;

  // A pause or orientation change can remove the control before pointerup.
  // The app clears its input queue at the same time.
  useEffect(() => {
    if (inactive) return;
    const reset = () => {
      if (owner.current !== null) {
        owner.current = null;
        steerRef.current(0, 0);
      }
      for (const [action, { button }] of heldBy.current) {
        delete button.dataset.held;
        holdRef.current(action, false);
      }
      heldBy.current.clear();
      stickRef.current?.style.removeProperty('--dx');
      stickRef.current?.style.removeProperty('--dy');
    };
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('blur', reset);
      reset();
    };
  }, [inactive]);

  function drag(e: PointerEvent<HTMLDivElement>) {
    if (owner.current !== e.pointerId) return;
    const stick = e.currentTarget;
    const r = stick.getBoundingClientRect();
    const dx = e.clientX - r.left - r.width / 2,
      dy = e.clientY - r.top - r.height / 2;
    const distance = Math.hypot(dx, dy);
    const travel = Math.min(1, distance / (r.width * 0.32));
    const x = dx / (distance || 1),
      y = dy / (distance || 1);
    stick.style.setProperty('--dx', x * travel * 32 + '%');
    stick.style.setProperty('--dy', y * travel * 32 + '%');
    const strength = Math.max(0, (travel - 0.07) / 0.93);
    steer(x * strength, -y * strength);
  }

  function center(e: PointerEvent<HTMLDivElement>) {
    if (owner.current !== e.pointerId) return;
    owner.current = null;
    e.currentTarget.style.removeProperty('--dx');
    e.currentTarget.style.removeProperty('--dy');
    steer(0, 0);
  }

  function held(action: Held, label: string) {
    const release = (e: PointerEvent<HTMLButtonElement>) => {
      if (heldBy.current.get(action)?.pointerId !== e.pointerId) return;
      heldBy.current.delete(action);
      delete e.currentTarget.dataset.held;
      hold(action, false);
    };
    return (
      <button
        className={'pad pad-' + action}
        aria-label={action === 'gun' ? 'Fire gun' : label}
        style={action === 'gun' ? { '--gun-heat': heatPct + '%' } as React.CSSProperties : undefined}
        aria-description={action === 'gun' ? (overheated ? 'Overheated' : 'Heat ' + heatPct + '%') : undefined}
        data-hot={(action === 'gun' && overheated) || undefined}
        onPointerDown={(e) => {
          if (e.button !== 0 || heldBy.current.has(action)) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          heldBy.current.set(action, { pointerId: e.pointerId, button: e.currentTarget });
          e.currentTarget.dataset.held = 'true';
          hold(action, true);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
      >
        {icon(action)}
        {action === 'gun' && <i aria-hidden="true" className="heat-fill">{icon('gun')}</i>}
        <span>{action === 'gun' && overheated ? 'Hot' : label}</span>
      </button>
    );
  }

  // A second finger may not generate a click while the first is steering.
  function tap(action: Action | 'swap') {
    const activate = () => {
      if (action === 'swap') setWeapon(other);
      else press(action);
    };
    return {
      onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
        if (e.button === 0) activate();
      },
      // Keyboard and assistive clicks don't produce a preceding pointerdown.
      onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
        if (e.detail === 0) activate();
      },
    };
  }

  if (inactive) return null;
  return (
    <div id="touch">
      <div
        ref={stickRef}
        className="stick"
        role="group"
        aria-label="Flight stick"
        onPointerDown={(e) => {
          if (e.button !== 0 || owner.current !== null) return;
          owner.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag(e);
        }}
        onPointerMove={drag}
        onPointerUp={center}
        onPointerCancel={center}
        onLostPointerCapture={center}
      >
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <path d="m46 14 4-4 4 4m32 32 4 4-4 4M54 86l-4 4-4-4M14 54l-4-4 4-4" />
        </svg>
      </div>
      <div className={'touch-actions' + (race ? ' racing' : '')} role="group" aria-label="Flight controls">
        {held('boost', 'Boost')}
        {held('brake', 'Brake')}
        <button className="pad pad-roll" {...tap('roll')}>
          {icon('roll')}
          <span>Roll</span>
        </button>
        {!race && (
          <>
            <button className="pad pad-flare" data-cue={flareCue || undefined} data-cooling={!flareReady || undefined} {...tap('flare')}>
              {icon('flare')}
              <span>Flare</span>
            </button>
            {held('gun', 'Fire')}
            <button
              className="pad pad-launch"
              data-empty={ammo[weapon] === 0 || undefined}
              data-locked={(weapon === 'missile' && locked) || undefined}
              disabled={ammo[weapon] === 0}
              aria-label={`Launch ${weapon}, ${ammo[weapon]} remaining`}
              {...tap(weapon)}
            >
              {icon(weapon)}
              <span>
                {shortName[weapon]} {ammo[weapon]}
              </span>
            </button>
            <button
              className="pad pad-swap"
              aria-label={`Switch to ${other}s, ${ammo[other]} remaining`}
              data-empty={ammo[other] === 0 || undefined}
              data-suggest={(ammo[weapon] === 0 && ammo[other] > 0) || undefined}
              {...tap('swap')}
            >
              {icon('swap')}
              <span>
                {shortName[other]} {ammo[other]}
              </span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
