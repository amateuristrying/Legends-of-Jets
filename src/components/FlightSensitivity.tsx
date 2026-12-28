import { useEffect, useRef, useState } from 'react';
import { SENSITIVITY_RANGE } from '../engine/storage';

interface Props {
  value: number;
  onChange: (value: number) => void;
}

export function FlightSensitivity({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const control = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !control.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss);
      window.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  return (
    <div ref={control} className="flight-sensitivity">
      <button
        ref={trigger}
        aria-expanded={open}
        aria-controls="steering-adjustment"
        aria-label="Sensitivity"
        title="Adjust steering sensitivity"
        onClick={() => setOpen(!open)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M2 6h4m5 0h11M2 18h11m5 0h4" />
          <circle cx="8.5" cy="6" r="2.5" />
          <circle cx="15.5" cy="18" r="2.5" />
        </svg>
        <span>Sensitivity</span>
      </button>
      <div id="steering-adjustment" hidden={!open}>
        <label htmlFor="flight-steering">Sensitivity <b>{value.toFixed(1)}×</b></label>
        <input
          id="flight-steering"
          type="range"
          aria-label="Steering sensitivity"
          aria-valuetext={value.toFixed(1) + '×'}
          {...SENSITIVITY_RANGE}
          value={value}
          onChange={event => onChange(event.currentTarget.valueAsNumber)}
          onKeyDown={event => {
            if (event.key.startsWith('Arrow') || event.key === ' ') event.stopPropagation();
          }}
        />
      </div>
    </div>
  );
}
