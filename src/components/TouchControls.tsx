import type { PointerEvent } from 'react';

type Held = 'boost' | 'brake' | 'gun';
type Action = 'missile' | 'rocket' | 'flare' | 'roll';

export function TouchControls({
  steer,
  hold,
  press,
  race,
}: {
  race: boolean;
  steer: (x: number, y: number) => void;
  hold: (action: Held, down: boolean) => void;
  press: (action: Action) => void;
}) {
  function drag(e: PointerEvent<HTMLDivElement>) {
    const stick = e.currentTarget;
    if (!stick.hasPointerCapture(e.pointerId)) return;
    const r = stick.getBoundingClientRect();
    const dx = e.clientX - r.left - r.width / 2,
      dy = e.clientY - r.top - r.height / 2;
    const scale = Math.max(r.width * 0.34, Math.hypot(dx, dy));
    const x = dx / scale,
      y = dy / scale;
    stick.style.setProperty('--dx', x * 34 + '%');
    stick.style.setProperty('--dy', y * 34 + '%');
    steer(x, -y);
  }
  const held = (action: Held) => (
    <button
      key={action}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        hold(action, true);
      }}
      onLostPointerCapture={() => hold(action, false)}
    >
      {action}
    </button>
  );
  return (
    <div id="touch">
      <div
        className="stick"
        aria-label="Flight stick"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag(e);
        }}
        onPointerMove={drag}
        onLostPointerCapture={(e) => {
          e.currentTarget.style.removeProperty('--dx');
          e.currentTarget.style.removeProperty('--dy');
          steer(0, 0);
        }}
      />
      <div className="touch-actions">
        {held('brake')}
        {held('boost')}
        <button onPointerDown={() => press('roll')}>Roll</button>
        {!race && (
          <>
            <button onPointerDown={() => press('flare')}>Flare</button>
            <button onPointerDown={() => press('rocket')}>RKT</button>
            <button onPointerDown={() => press('missile')}>MSL</button>
            {held('gun')}
          </>
        )}
      </div>
    </div>
  );
}
