import { useRef, useState, type RefObject } from 'react';
import { DEFAULT_PHOTO, type PhotoPose } from '../engine/flight-camera';
import { clamp } from '../engine/world';

export function PhotoMode({
  pose,
  save,
  close,
}: {
  pose: RefObject<PhotoPose>;
  save: () => void;
  close: () => void;
}) {
  const drag = useRef<[number, number] | null>(null);
  const [zoom, setZoom] = useState(pose.current.zoom);
  const [tilt, setTilt] = useState(pose.current.tilt);
  function magnify(value: number) {
    pose.current.zoom = clamp(value, 0.65, 1.9);
    setZoom(pose.current.zoom);
  }
  return (
    <section className="photo" aria-label="Photo mode">
      <div
        className="photo-frame"
        onWheel={(e) => magnify(pose.current.zoom - e.deltaY * 0.001)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = [e.clientX, e.clientY];
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          pose.current.angle += ((drag.current[0] - e.clientX) * 6) / innerWidth;
          pose.current.elevation = clamp(
            pose.current.elevation + ((e.clientY - drag.current[1]) * 3) / innerHeight,
            -1.41,
            1.41
          );
          drag.current = [e.clientX, e.clientY];
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      />
      <div className="photo-tools">
        <strong>
          Photo mode <small>Drag to orbit</small>
        </strong>
        <label>
          Zoom{' '}
          <input
            type="range"
            min=".65"
            max="1.9"
            step=".01"
            value={zoom}
            onChange={(e) => magnify(Number(e.target.value))}
          />
        </label>
        <label>
          Tilt{' '}
          <input
            type="range"
            min="-.75"
            max=".75"
            step=".01"
            value={tilt}
            onChange={(e) => {
              pose.current.tilt = Number(e.target.value);
              setTilt(pose.current.tilt);
            }}
          />
        </label>
        <button
          onClick={() => {
            pose.current = { ...DEFAULT_PHOTO };
            setZoom(DEFAULT_PHOTO.zoom);
            setTilt(DEFAULT_PHOTO.tilt);
          }}
        >
          Reset
        </button>
        <button className="primary" onClick={save}>
          Save PNG
        </button>
        <button onClick={close}>Back</button>
      </div>
    </section>
  );
}
