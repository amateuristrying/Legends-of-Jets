import { useEffect, useRef } from 'react';
import { sites } from '../../shared/regions.js';
import { mountain } from '../../shared/terrain.js';

// North-up relief sampled from the same landscape as the simulator. Reopening
// the region picker reuses these small charts without warming three GPU maps.
const charts = new Map<number, HTMLCanvasElement>();
const W = 260,
  H = 152,
  metres = 12;
export function RegionChart({ map }: { map: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    let chart = charts.get(map);
    if (!chart) {
      chart = document.createElement('canvas');
      chart.width = W;
      chart.height = H;
      const brush = chart.getContext('2d')!;
      const relief = brush.createImageData(W, H);
      const rgb = [
        [194, 103, 61],
        [122, 183, 210],
        [70, 149, 97],
      ][map];
      const heights = new Float32Array(W * H);
      for (let j = 0; j < H; j++)
        for (let i = 0; i < W; i++) {
          const x = (i - W / 2) * metres,
            z = (H / 2 - j) * metres;
          let y = mountain(x, z, map);
          const radius = Math.hypot(x, z);
          if (map !== 2 && radius < 345) y = Math.max(y, 400 - Math.abs(radius - 110) * 1.65);
          const k = j * W + i;
          heights[k] = y;
          const slope = (i > 0 ? heights[k - 1] : y) + (j > 0 ? heights[k - W] : y) - 2 * y;
          const shade =
            0.53 + y * 0.00165 + Math.max(-0.38, Math.min(0.39, slope * 0.018)) + (y % 44 < 3 ? 0.13 : 0);
          const water = y < 12;
          for (let c = 0; c < 3; c++) relief.data[k * 4 + c] = water ? [15, 65, 83][c] : rgb[c] * shade;
          relief.data[k * 4 + 3] = 255;
        }
      brush.putImageData(relief, 0, 0);
      brush.fillStyle = '#c5edff1f';
      for (let i = 10; i < W; i += 40) brush.fillRect(i, 0, 1, H);
      for (let j = 16; j < H; j += 40) brush.fillRect(0, j, W, 1);
      charts.set(map, chart);
    }
    ctx.drawImage(chart, 0, 0, W * 2, H * 2);
    ctx.scale(2, 2);
    ctx.font = 'bold 10px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    sites[map].forEach((s, index) => {
      const x = W / 2 + s.x / metres,
        y = H / 2 - s.z / metres;
      if (s.kind === 'bridge') {
        ctx.fillStyle = '#ffb786';
        ctx.fillRect(x - s.span / (metres * 2), y - 1, s.span / metres, 2);
      }
      ctx.beginPath();
      ctx.arc(x, y, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#081520';
      ctx.fill();
      ctx.strokeStyle = '#ffb47d';
      ctx.stroke();
      ctx.fillStyle = 'white';
      ctx.fillText(String(index + 1), x, y + 0.7);
    });
    ctx.fillStyle = '#ffffff';
    ctx.fillText('N', W - 13, 14);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }, [map]);
  return (
    <>
      <canvas className="region-chart" ref={ref} width={W * 2} height={H * 2} aria-hidden="true" />
      <span className="chart-index">
        {sites[map].map((s, i) => (
          <span key={s.name}>
            <b>{i + 1}</b> {s.name}
          </span>
        ))}
      </span>
    </>
  );
}
