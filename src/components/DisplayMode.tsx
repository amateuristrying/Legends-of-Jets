import { useEffect, useState } from 'react';

type FullDocument = Document & {
  webkitFullscreenElement?: Element;
  webkitExitFullscreen?: () => Promise<void>;
};
type FullRoot = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };

const portrait = '(orientation: portrait) and (any-pointer: coarse)';
const standalone = '(display-mode: standalone), (display-mode: fullscreen)';
export function mobilePortrait() {
  return matchMedia(portrait).matches || (navigator.maxTouchPoints > 0 && innerHeight >= innerWidth);
}

export function useLandscape() {
  const [blocked, setBlocked] = useState(mobilePortrait);
  useEffect(() => {
    const update = () => setBlocked(mobilePortrait());
    const mq = matchMedia(portrait);
    mq.addEventListener('change', update);
    window.addEventListener('resize', update);
    return () => {
      mq.removeEventListener('change', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  return blocked;
}

const doc = document as FullDocument;
const root = document.documentElement as FullRoot;
const isFull = () => Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
export function FullscreenButton({ notify, label = false }: { notify: (msg: string) => void; label?: boolean }) {
  const [active, setActive] = useState(isFull);
  useEffect(() => {
    const update = () => setActive(isFull());
    doc.addEventListener('fullscreenchange', update);
    doc.addEventListener('webkitfullscreenchange', update);
    return () => {
      doc.removeEventListener('fullscreenchange', update);
      doc.removeEventListener('webkitfullscreenchange', update);
    };
  }, []);
  async function toggle() {
    try {
      if (isFull()) {
        if (doc.exitFullscreen) await doc.exitFullscreen();
        else await doc.webkitExitFullscreen?.();
        return;
      }
      if (root.requestFullscreen) await root.requestFullscreen();
      else if (root.webkitRequestFullscreen) await root.webkitRequestFullscreen();
      else throw Error();
      if (navigator.maxTouchPoints || matchMedia('(any-pointer: coarse)').matches) {
        const orientation = screen.orientation as ScreenOrientation & { lock?: (mode: string) => Promise<void> };
        try {
          await orientation?.lock?.('landscape');
        } catch {
          /* Rotate prompt covers unsupported locks. */
        }
      }
    } catch {
      notify(
        'Fullscreen unavailable here. Use Share or the browser menu → Add to Home Screen, then open the game from there.'
      );
    }
  }
  if (!active && matchMedia(standalone).matches) return null;
  const title = active ? 'Exit fullscreen' : 'Enter fullscreen';
  return (
    <button className="full-toggle" aria-label={title} title={title} onClick={toggle}>
      <svg
        width="19"
        height="19"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden
      >
        <path
          d={
            active ? 'M3 8H8V3 M16 3V8H21 M21 16H16V21 M8 21V16H3' : 'M3 9V4H9 M15 4H21V9 M21 15V20H15 M9 20H3V15'
          }
        />
      </svg>
      {label && title}
    </button>
  );
}

export function RotateScreen({ online }: { online: boolean }) {
  const [hint, setHint] = useState('');
  return (
    <section className="rotate-screen" role="dialog" aria-modal="true" aria-label="Rotate to landscape">
      <div>
        <svg
          width="88"
          height="88"
          viewBox="0 0 88 88"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          aria-hidden
        >
          <rect x="10" y="25" width="68" height="38" rx="7" />
          <path d="M70 40v8 M16 16Q30 3 51 10l-6-8m6 8-10 4M72 72Q58 85 37 78l6 8m-6-8 10-4" />
        </svg>
        <span className="eyebrow">LEGENDS OF JETS</span>
        <h1>Rotate to fly</h1>
        <p>Turn your device sideways. If the screen stays upright, turn off rotation lock.</p>
        {online && <p>Your Crew match is still running.</p>}
        <FullscreenButton label notify={setHint} />
        {hint && <p role="status">{hint}</p>}
      </div>
    </section>
  );
}
