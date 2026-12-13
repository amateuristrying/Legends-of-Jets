import type { FlightState } from './types';

// Screen-space cues use simulation time, so both the heading and motion stop on pause.
export function drawFlightCues(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  pose: FlightState,
  time: number,
  allowMotion: boolean,
  chase: boolean
) {
  if (pose.death > 0) return;
  ctx.save();
  if (allowMotion && pose.boost > 0.1) {
    const radius = Math.hypot(width, height) * 0.5;
    ctx.lineWidth = 0.86;
    ctx.beginPath();
    for (let i = 0; i < 64; i++) {
      const theta = i * 2.399963;
      const t = (i * 0.618 + time * (1.45 + (i % 5) * 0.13)) % 1;
      const x = Math.cos(theta) * radius,
        y = Math.sin(theta) * radius;
      const r = 0.33 + t * 0.72;
      const tail = r + 0.064 * pose.boost * t;
      ctx.moveTo(width / 2 + x * r, height * 0.42 + y * r);
      ctx.lineTo(width / 2 + x * tail, height * 0.42 + y * tail);
    }
    ctx.strokeStyle = 'rgba(225,245,255,' + 0.54 * pose.boost + ')';
    ctx.stroke();
  }
  if (chase && width > 700) {
    const heading = (pose.yaw * 180) / Math.PI;
    const bearing = (angle: number) => ((angle % 360) + 360) % 360;
    ctx.translate(width / 2, 21);
    ctx.textAlign = 'center';
    ctx.font = 'bold 8px monospace';
    ctx.shadowColor = '#06182c';
    ctx.shadowBlur = 3;
    ctx.lineWidth = 1;
    for (let i = Math.floor(heading / 5) - 8; i <= Math.floor(heading / 5) + 8; i++) {
      const degrees = i * 5;
      const x = (degrees - heading) * 2.96;
      if (Math.abs(x) < 19) continue;
      ctx.globalAlpha = Math.min(1, Math.max(0, (116 - Math.abs(x)) / 38));
      ctx.fillStyle = '#fff';
      ctx.fillRect(x, -5, 1, i % 3 === 0 ? 6 : 3);
      if (i % 3 === 0)
        ctx.fillText(['N', 'E', 'S', 'W'][bearing(degrees) / 90] ?? String(bearing(degrees)), x, 11);
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#06182cd1';
    ctx.fillRect(-16, -9, 32, 16);
    ctx.font = 'bold 10px monospace';
    ctx.fillStyle = '#fff';
    ctx.fillText(String(bearing(Math.round(heading))).padStart(3, '0'), 0, 2);
    ctx.fillStyle = '#ff8042';
    ctx.fillRect(-4, 7, 8, 2);
  }
  ctx.restore();
}
