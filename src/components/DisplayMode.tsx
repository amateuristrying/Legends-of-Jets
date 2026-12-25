import { useEffect, useState } from 'react';
import { Wordmark } from './Wordmark';

type FullDocument = Document & {
  webkitFullscreenElement?: Element;
  webkitExitFullscreen?: () => Promise<void>;
};
type FullRoot = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };

const portrait = '(orientation: portrait) and (any-pointer: coarse)';
const noHover = '(hover: none)';
const standalone = '(display-mode: standalone), (display-mode: fullscreen)';

function isIPhone() {
  return /iPhone|iPod/i.test(navigator.userAgent);
}

export function launchedFromHomeScreen() {
  return Boolean((navigator as Navigator & { standalone?: boolean }).standalone || matchMedia(standalone).matches);
}

const guideKey = 'legends-iphone-fullscreen-v1';

function needsIPhoneOptions() {
  if (!isIPhone()) return false;
  const root = document.documentElement as FullRoot;
  return !(root.requestFullscreen || root.webkitRequestFullscreen);
}

export function showInitialFullscreenGuide() {
  if (!needsIPhoneOptions() || launchedFromHomeScreen() || !/^https?:$/.test(location.protocol)) return false;
  try {
    return localStorage.getItem(guideKey) !== 'seen';
  } catch {
    // Keep setup available through the button without interrupting every visit.
    return false;
  }
}

export function rememberFullscreenGuide() {
  try {
    localStorage.setItem(guideKey, 'seen');
  } catch {
    // Storage can be disabled in an embedded browser.
  }
}

export function mobilePortrait() {
  if (innerHeight < innerWidth) return false;
  if (matchMedia(noHover).matches && (matchMedia(portrait).matches || navigator.maxTouchPoints > 0)) {
    return true;
  }
  return /iPhone|iPod|iPad|Android|Mobile/i.test(navigator.userAgent);
}

export function useLandscape() {
  const [blocked, setBlocked] = useState(mobilePortrait);
  useEffect(() => {
    const update = () => setBlocked(mobilePortrait());
    const mq = matchMedia(portrait);
    const hoverMq = matchMedia(noHover);
    mq.addEventListener('change', update);
    hoverMq.addEventListener('change', update);
    window.addEventListener('resize', update);
    window.addEventListener('pageshow', update);
    update();
    return () => {
      mq.removeEventListener('change', update);
      hoverMq.removeEventListener('change', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('pageshow', update);
    };
  }, []);
  return blocked;
}

const isFull = () => Boolean(document.fullscreenElement || (document as FullDocument).webkitFullscreenElement);
interface FullscreenProps {
  notify: (message: string) => void;
  onOptions: () => void;
  label?: boolean;
}

export function FullscreenButton({ notify, onOptions, label = false }: FullscreenProps) {
  const doc = document as FullDocument;
  const root = doc.documentElement as FullRoot;
  const [active, setActive] = useState(isFull);
  const offerOptions = needsIPhoneOptions();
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
      if (offerOptions) return onOptions();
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
      if (isIPhone() && !isFull()) return onOptions();
      notify(
        'Fullscreen unavailable here. Use Share or the browser menu → Add to Home Screen, then open the game from there.'
      );
    }
  }
  if (!active && launchedFromHomeScreen()) return null;
  const title = active ? 'Exit fullscreen' : offerOptions ? 'Fullscreen options' : 'Enter fullscreen';
  return (
    <button
      className="full-toggle"
      aria-label={title}
      aria-haspopup={offerOptions ? 'dialog' : undefined}
      title={title}
      onClick={toggle}
    >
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

interface RotateProps {
  online: boolean;
  plane: number;
  mode?: string;
  queued: boolean;
  onQueue: (queued: boolean) => void;
  onOptions?: () => void;
}

export function RotateScreen({ online, plane, mode, queued, onQueue, onOptions }: RotateProps) {
  const [hint, setHint] = useState('');
  if (isIPhone() && mode) {
    return (
      <section className="portrait-launch" role="dialog" aria-modal="true" aria-label="Legends of Jets">
        <Wordmark />
        <div className={`plane-art p${plane}`} aria-hidden="true" />
        <div className="launch-options">
          <div aria-live="polite">
            <span className="eyebrow">{queued ? mode + ' selected' : 'Quick launch'}</span>
            <h1>{queued ? 'Turn to launch' : mode}</h1>
            <p>
              {queued
                ? 'Turn your iPhone sideways to continue. If the screen stays upright, turn off Portrait Orientation Lock.'
                : 'Tap Play, then turn sideways. Turn without tapping to open the hangar.'}
            </p>
          </div>
          <button
            className="portrait-play"
            data-queued={queued || undefined}
            aria-label={queued ? 'Cancel launch' : 'Play ' + mode}
            onClick={() => onQueue(!queued)}
          >
            {queued ? (
              'Cancel launch'
            ) : (
              <>
                Play <i aria-hidden="true" className="deck-mark" />
              </>
            )}
          </button>
          {onOptions && <FullscreenButton label notify={setHint} onOptions={onOptions} />}
          {hint && <p role="status">{hint}</p>}
        </div>
      </section>
    );
  }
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
        {onOptions && <FullscreenButton label notify={setHint} onOptions={onOptions} />}
        {hint && <p role="status">{hint}</p>}
      </div>
    </section>
  );
}

export function FullscreenOptions({ online, close }: { online: boolean; close: () => void }) {
  return (
    <div className="modal-backdrop display-options" onClick={close}>
      <section
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="display-title"
        onClick={(e) => e.stopPropagation()}
      >
        <button className="close-btn" onClick={close} aria-label="Close fullscreen options">
          ×
        </button>
        <Wordmark />
        <h2 id="display-title">Play without tabs</h2>
        <div className="display-choices">
          <div>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 8H4v13h16V8h-3M12 15V2m-5 5 5-5 5 5" />
            </svg>
            <h3>From your Home Screen</h3>
            <p>
              In Safari, tap <b>Share</b> → <b>Add to Home Screen</b>. Keep <b>Open as Web App</b> on if shown. Tap{' '}
              <b>Add</b>, then launch the game from its icon.
            </p>
          </div>
          <div>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="2" y="4" width="20" height="16" rx="3" />
              <path d="M2 10h20M6 7h1m3 0h1" />
            </svg>
            <h3>In Safari</h3>
            <p>
              Tap the <b>Page Menu</b> by Safari’s address bar, then <b>More (…)</b> → <b>Hide Toolbar</b> if
              available.
            </p>
          </div>
        </div>
        {online && <p className="live-crew">Your Crew match is still running.</p>}
        <button className="primary" onClick={close}>
          {navigator.userAgent.includes('Version/') && navigator.userAgent.includes('Safari/')
            ? 'Continue in Safari'
            : 'Continue here'}
        </button>
      </section>
    </div>
  );
}
