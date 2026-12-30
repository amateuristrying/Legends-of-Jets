import { sites } from '../../shared/regions.js';
import { POWERS } from './powers';
import { mountain } from '../../shared/terrain.js';
import { SIGHT_DISTANCE, ACQUIRE_ANGLE, TRACK_ANGLE, CANNON_LIFE, CANNON_SPEED, LOCK_RANGE, cannonLead } from '../../shared/combat-rules.js';
import type { FlightState, MissionState, Vec3 } from './types';
import type { CameraState } from './renderer';
import {
  add,
  centralRefuelPosition,
  clamp,
  dist3,
  dot,
  forward,
  getTerrainRevision,
  GLACIER_VAULT,
  height,
  scale,
  scorchAt,
  sub,
  VOLCANO,
} from './world';
import { isAircraft } from './combat';
import { RELAYS, relayPosition } from './campaign';

const size = 192;
const center = size / 2;
const frame = '#9bdfdf';
const hazard = '#ff6b62';
const objective = '#87f4ce';

export class Radar {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  surface: HTMLCanvasElement;
  relays: Array<{ x: number; y: number; id: string }>;
  lastTerrain: string | null;
  tileCenter: [number, number];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.surface = document.createElement('canvas');
    this.surface.width = this.surface.height = 48;
    this.relays = [];
    this.lastTerrain = null;
    this.tileCenter = [0, 0];
  }

  tile(flight: FlightState, map: number, range: number): void {
    const n = this.surface.width;
    const stride = (range * 182) / 78 / n;
    const x = Math.round(flight.pos[0] / stride) * stride;
    const z = Math.round(flight.pos[2] / stride) * stride;
    const rev = getTerrainRevision(map);
    const key = [x, z, map, range, rev].join('/');
    if (key === this.lastTerrain) return;
    this.lastTerrain = key;
    this.tileCenter = [x, z];
    const ctx = this.surface.getContext('2d')!;
    const texture = ctx.createImageData(n, n);
    const data = texture.data;
    const ice = map === 1;
    for (let row = 0; row < n; row++) {
      const worldZ = z + (n / 2 - row - 0.5) * stride;
      for (let col = 0; col < n; col++) {
        const worldX = x + (col + 0.5 - n / 2) * stride;
        // A wide radar sweep should not allocate thousands of distant terrain chunks.
        const m = range > 2000 ? mountain(worldX, worldZ, map) : height(worldX, worldZ, map);
        const level = Math.floor(m / 42) * 4;
        const scorch = scorchAt(worldX, worldZ, map);
        const dilate =
          map === 0
            ? Math.hypot(worldX - VOLCANO.x, worldZ - VOLCANO.z) < 365
            : ice && Math.hypot(worldX - GLACIER_VAULT.x, worldZ - GLACIER_VAULT.z) < 335;
        const idx = (row * n + col) * 4;
        let r = 0;
        let g = 0;
        let b = 0;
        if (m <= 10) {
          r = 12;
          g = 37;
          b = 51;
        } else if (dilate) {
          if (ice) {
            r = 34 + level;
            g = 78 + level;
            b = 96 + level;
          } else {
            r = 70 + level;
            g = 37 + level;
            b = 29 + level;
          }
        } else if (map === 2) {
          r = 18 + level;
          g = 63 + level;
          b = 46 + level;
        } else if (ice) {
          r = 25 + level;
          g = 51 + level;
          b = 64 + level;
        } else {
          r = 38 + level;
          g = 48 + level;
          b = 42 + level;
        }
        if (scorch > 0.04) {
          if (ice) {
            r = Math.round(r * (1 - scorch * 0.55) + 18 * scorch);
            g = Math.round(g * (1 - scorch * 0.6) + 24 * scorch);
            b = Math.round(b * (1 - scorch * 0.55) + 30 * scorch);
          } else {
            r = Math.round(r * (1 - scorch * 0.5) + 75 * scorch);
            g = Math.round(g * (1 - scorch * 0.72) + 24 * scorch);
            b = Math.round(b * (1 - scorch * 0.8) + 14 * scorch);
          }
        }
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(texture, 0, 0);
  }

  draw(flight: FlightState, mission: MissionState, map: number): void {
    const ctx = this.ctx;
    const approaching = mission.approachUntil && mission.time < mission.approachUntil;
    const range = approaching ? 7600 : mission.phase === 'ambush' ? 3200 :
      mission.arena ? mission.arena.radius + 250 : mission.phase === 'relay' ? 2400 :
      mission.enemies.length && mission.enemies.every(e => dist3(e.pos, flight.pos) > 1400) ? LOCK_RANGE : 880;
    const pixelsPerUnit = 78 / range;
    const screen = (pos: Vec3): [number, number, boolean] => {
      const x = (pos[0] - flight.pos[0]) * pixelsPerUnit;
      const y = (flight.pos[2] - pos[2]) * pixelsPerUnit;
      const distance = Math.hypot(x, y);
      const limiter = Math.min(1, 81 / Math.max(1, distance));
      return [center + x * limiter, center + y * limiter, distance > 81];
    };

    this.tile(flight, map, range);
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.arc(center, center, 87, 0, Math.PI * 2);
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    const shiftX = (this.tileCenter[0] - flight.pos[0]) * pixelsPerUnit;
    const shiftY = (flight.pos[2] - this.tileCenter[1]) * pixelsPerUnit;
    ctx.drawImage(this.surface, 5 + shiftX, 5 + shiftY, size - 10, size - 10);

    ctx.lineWidth = 1;
    ctx.strokeStyle = '#80d0d449';
    for (const radius of [28, 55, 82]) {
      ctx.beginPath();
      ctx.arc(center, center, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(11, center);
    ctx.lineTo(181, center);
    ctx.moveTo(center, 11);
    ctx.lineTo(center, 181);
    ctx.stroke();
    ctx.font = 'bold 10px monospace';
    ctx.fillStyle = frame;
    ctx.fillText('N', center - 3, 22);

    if (mission.arena) {
      const { center: arena, radius } = mission.arena;
      const x = center + (arena[0] - flight.pos[0]) * pixelsPerUnit;
      const y = center + (flight.pos[2] - arena[2]) * pixelsPerUnit;
      ctx.strokeStyle = '#ffc878bb';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(x, y, radius * pixelsPerUnit, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Landmark ring & 4 tunnel mouths (Ashmouth on Map 0, Glacier Vault on Map 1)
    const lm = map === 0 ? VOLCANO : GLACIER_VAULT;
    const [lmX, lmY, lmOff] = screen([lm.x, 0, lm.z]);
    if (map !== 2 && !lmOff) {
      ctx.strokeStyle = map === 0 ? '#e4a280ab' : '#7ae8ffbb';
      ctx.beginPath();
      ctx.arc(lmX, lmY, Math.max(3, lm.radius * pixelsPerUnit), 0, Math.PI * 2);
      ctx.stroke();
      for (const [dx, dz] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
        const [exitX, exitY] = screen([lm.x + dx * (lm.radius - 60), 0, lm.z + dz * (lm.radius - 60)]);
        ctx.fillStyle = map === 0 ? '#fdbf8d' : '#94f4ff';
        ctx.fillRect(exitX - 2, exitY - 2, 4, 4);
      }
    }

    // Reference points use the same numbers as the hangar's relief charts.
    ctx.save();
    ctx.textAlign='center';
    ctx.font='bold 9px monospace';
    (sites[map] ?? sites[0]).forEach((site,index)=>{
      const [px,py,off]=screen([site.x,0,site.z]);
      if (off || Math.hypot(px-center,py-center)<12) return;
      if(site.kind==='bridge') {
        const half=site.span*pixelsPerUnit*.5;
        ctx.fillStyle='#eac5a2bc';
        ctx.fillRect(px-half,py-1,2*half,2);
      }
      const x=site.x===0 ? px+12 : px;
      ctx.fillStyle='#0c1827';
      ctx.fillRect(x-5,py-5,10,10);
      ctx.fillStyle='#ffd4a6';
      ctx.fillText(String(index+1),x,py+3);
    });
    ctx.restore();

    // Central refuel & rearm station diamond icon
    const refuelPos = centralRefuelPosition(map);
    const [rfX, rfY] = screen(refuelPos);
    ctx.save();
    ctx.fillStyle = flight.lowFuel ? '#ff7b66' : '#45ffd2';
    ctx.strokeStyle = '#e8fff9';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rfX, rfY - 5);
    ctx.lineTo(rfX + 5, rfY);
    ctx.lineTo(rfX, rfY + 5);
    ctx.lineTo(rfX - 5, rfY);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Ground targets
    for (const gt of mission.groundTargets) {
      if (gt.destroyed) continue;
      const [gx, gy] = screen(gt.pos);
      ctx.fillStyle = gt.friendly ? '#84dcf6' : '#ffb84d';
      ctx.fillRect(gx - 3, gy - 3, 6, 6);
    }

    // Escort extraction zone
    if (mission.extractionPos) {
      const [ex, ey] = screen(mission.extractionPos);
      ctx.strokeStyle = '#6bffb0';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(ex, ey, 6, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Next checkpoint / rearm ring
    for (const ring of mission.rings) {
      if (ring.passed) continue;
      if (mission.phase === 'rings' && ring !== mission.rings[mission.nextRingIndex]) continue;
      const [rx, ry] = screen(ring.pos);
      ctx.strokeStyle = ring.isRearm ? '#45ff9a' : '#ffe066';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(rx, ry, 5, 0, Math.PI * 2);
      ctx.stroke();
    }

    for (const ring of mission.rearmRings) {
      const [x, y] = screen(ring.pos);
      const ready = ring.readyAt <= mission.time;
      ctx.strokeStyle = ready ? '#45ff9a' : '#547b73';
      ctx.lineWidth = ready ? 1.7 : 1;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.stroke();
      if (ready) {
        ctx.beginPath();
        ctx.moveTo(x - 3, y); ctx.lineTo(x + 3, y);
        ctx.moveTo(x, y - 3); ctx.lineTo(x, y + 3);
        ctx.stroke();
      }
    }

    for (const gate of mission.powerGates ?? []) {
      if (gate.readyAt > mission.time) continue;
      const [x,y] = screen(gate.pos);
      ctx.strokeStyle = POWERS[gate.power].color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x,y,4,0,Math.PI*2);
      ctx.stroke();
    }
    // Aircraft blips
    for (const plane of [...mission.allies, ...mission.enemies]) {
      // Intermittent 45-degree sectors give scouts a bearing, never a distant GPS fix.
      if (mission.duel && !plane.friendly && dist3(plane.pos, flight.pos) > LOCK_RANGE) {
        const pulse = mission.time % 5;
        if (pulse < 2) {
          const sector = Math.PI / 4;
          const angle = Math.atan2(flight.pos[2] - plane.pos[2], plane.pos[0] - flight.pos[0]);
          const bearing = Math.round(angle / sector) * sector;
          ctx.save();
          ctx.strokeStyle = '#ffb061';
          ctx.globalAlpha = .85 * (1 - pulse / 2);
          ctx.lineWidth = 5;
          ctx.beginPath();
          ctx.arc(center, center, 80, bearing - sector / 2, bearing + sector / 2);
          ctx.stroke();
          ctx.restore();
        }
        continue;
      }
      const [x, y] = screen(plane.pos);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(plane.yaw);
      if (approaching || mission.phase === 'ambush') ctx.scale(.65, .65);
      ctx.fillStyle = plane.friendly ? '#84dcf6' : plane.isBoss ? '#ffae42' : hazard;
      ctx.beginPath();
      ctx.moveTo(0, -5);
      ctx.lineTo(4, 4);
      ctx.lineTo(0, 2);
      ctx.lineTo(-4, 4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Incoming enemy missiles
    for (const shot of mission.shots) {
      if (shot.kind !== 'enemyMissile') continue;
      const [mx, my] = screen(shot.pos);
      ctx.fillStyle = '#fff08a';
      ctx.fillRect(mx - 2, my - 2, 4, 4);
    }

    this.relays = [];
    if (mission.phase === 'relay') {
      for (const relay of RELAYS) {
        const [x, y] = screen(relayPosition(relay, map));
        this.relays.push({ x, y, id: relay.id });
        ctx.fillStyle = mission.chosenRelay === relay.id ? '#ddff88' : objective;
        ctx.fillRect(x - 7, y - 7, 14, 14);
        ctx.fillStyle = '#092529';
        ctx.fillText(relay.id, x - 3, y + 4);
      }
    }

    ctx.translate(center, center);
    ctx.rotate(flight.yaw);
    ctx.fillStyle = '#f9fcdf';
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 5);
    ctx.lineTo(0, 2);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = '#99e5df82';
    ctx.beginPath();
    ctx.arc(center, center, 87, 0, Math.PI * 2);
    ctx.stroke();
  }

  pick(event: MouseEvent): string | undefined {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return undefined;
    const x = ((event.clientX - rect.left) * size) / rect.width;
    const y = ((event.clientY - rect.top) * size) / rect.height;
    return this.relays.find((m) => Math.hypot(m.x - x, m.y - y) < 14)?.id;
  }

  reset(): void {
    this.relays = [];
    this.lastTerrain = null;
    this.tileCenter = [0, 0];
    this.ctx.clearRect(0, 0, size, size);
  }

  dispose(): void {
    this.reset();
  }
}

export function project(point: Vec3, camera: CameraState, width: number, height: number): [number, number] | null {
  const relative = sub(point, camera.eye);
  const depth = dot(relative, camera.front);
  if (depth < 4) return null;
  return [
    width * 0.5 + (dot(relative, camera.right) / depth / camera.fov) * height * 0.5,
    height * 0.5 - (dot(relative, camera.up) / depth / camera.fov) * height * 0.5,
  ];
}

function drawEdgeArrow(
  ctx: CanvasRenderingContext2D,
  point: Vec3,
  camera: CameraState,
  width: number,
  height: number,
  color: string,
  label?: string
): void {
  const rel = sub(point, camera.eye);
  const rx = dot(rel, camera.right);
  const ry = dot(rel, camera.up);
  const rz = dot(rel, camera.front);
  const onScreen =
    rz > 4 &&
    Math.abs((rx / rz / camera.fov) * (height / width)) < 0.92 &&
    Math.abs(ry / rz / camera.fov) < 0.92;
  if (onScreen) return;

  if (Math.abs(rx) < 1e-6 && Math.abs(ry) < 1e-6 && rz > 0) return;
  const angle = Math.abs(rx) < 1e-6 && Math.abs(ry) < 1e-6 ? Math.PI * 0.5 : Math.atan2(-ry, rx);
  const padX = width * 0.43;
  const padY = height * 0.41;
  const ax = width * 0.5 + Math.cos(angle) * padX;
  const ay = height * 0.5 + Math.sin(angle) * padY;

  ctx.save();
  ctx.translate(ax, ay);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(7, 0);
  ctx.lineTo(-5, -4);
  ctx.lineTo(-3, 0);
  ctx.lineTo(-5, 4);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  if (label) {
    ctx.font = 'bold 8px monospace';
    ctx.fillStyle = color;
    ctx.fillText(label, clamp(ax - 12, 10, width - 38), clamp(ay + 12, 12, height - 8));
  }
}

export function drawCombatHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  camera: CameraState,
  flight: FlightState,
  mission: MissionState,
  map: number,
  mouseAimCursor?: [number, number] | null
): void {
  if (flight.death > 0) return;
  const aim = project(add(flight.pos, scale(forward(flight.yaw, flight.pitch), SIGHT_DISTANCE)), camera, width, height);
  ctx.save();

  // Keep exploration labels out of combat, and away from the player's aim.
  if (mission.mode === 'endless' && !flight.lowFuel) {
    ctx.save();
    const compact = width < 850;
    ctx.font = 'bold ' + (compact ? 10 : 12) + 'px monospace';
    ctx.textAlign = 'center';
    const occupied: [number,number][]=[];
    for(const site of (sites[map] ?? sites[0])) {
      const world: Vec3 = [site.x,site.y+site.rise+10,site.z];
      const distance = dist3(world, flight.pos);
      if(distance>1800 || distance<95)continue;
      const point=project(world,camera,width,height);
      if(!point)continue;
      const [x,y]=point;
      if(x<75 || x>width-75 || y<height*.19 || y>height*.82 ||
        Math.hypot(x-width*.5,y-height*.5)<height*.10 ||
        occupied.some(([a,b])=>Math.abs(x-a)<150 && Math.abs(y-b)<36)) continue;
      const label=site.name.toUpperCase();
      const w=ctx.measureText(label).width+14;
      ctx.globalAlpha=clamp((1800-distance)/380,0,.92);
      ctx.fillStyle='#0b1d2cce';
      ctx.fillRect(x-w/2,y-24,w,17);
      ctx.fillStyle='#fff5dd';
      ctx.fillText(label,x,y-12);
      ctx.fillStyle='#ffbf82';
      ctx.fillRect(x-1,y-7,2,7);
      occupied.push(point);
      if(occupied.length===(compact ? 2 : 3))break;
    }
    ctx.restore();
  }

  // Mouse-aim cursor reticle
  if (mouseAimCursor) {
    const cx = (mouseAimCursor[0] * 0.5 + 0.5) * width;
    const cy = (0.5 - mouseAimCursor[1] * 0.5) * height;
    ctx.strokeStyle = '#99f0da88';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.stroke();
  }

  // A small tracking diamond keeps the head-on missiles visible against clouds.
  if (mission.phase === 'ambush') {
    ctx.save();
    ctx.lineJoin = 'round';
    for (const shot of mission.shots) {
      if (shot.kind !== 'enemyMissile' || !shot.target || shot.decoyed) continue;
      const pixel = project(shot.pos, camera, width, height);
      if (!pixel) continue;
      const [x, y] = pixel;
      const r = clamp(height * .014, 5, 12);
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
      ctx.closePath();
      ctx.strokeStyle = '#5c071fcc';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.strokeStyle = shot.visual ? '#ffbc68' : '#ff624b';
      ctx.lineWidth = 1.7;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Main gun crosshair
  if (aim && mission.phase !== 'complete' && mission.mode !== 'timetrial') {
    const [x, y] = aim;
    const r = Math.max(7, height * 0.016);
    const locked = mission.lockProgress >= 1 && mission.time >= (mission.approachUntil ?? 0);
    const lockColor = locked ? '#91ffaf' : '#ffd37a';
    const sightColor = mission.target ? lockColor : '#d3fff0';
    const strokeSight = (ink = sightColor) => {
      ctx.strokeStyle = '#06172fcc';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.35;
      ctx.stroke();
    };
    ctx.beginPath();
    ctx.moveTo(x - r, y);
    ctx.lineTo(x - r * 0.42, y);
    ctx.moveTo(x + r * 0.42, y);
    ctx.lineTo(x + r, y);
    ctx.moveTo(x, y - r);
    ctx.lineTo(x, y - r * 0.42);
    ctx.moveTo(x, y + r * 0.42);
    ctx.lineTo(x, y + r);
    strokeSight();

    if (mission.enemies.length || mission.target) {
      // Four short arcs show how far the pilot can lead before losing the track.
      const radius = Math.tan(locked ? TRACK_ANGLE : ACQUIRE_ANGLE) * height / (2 * camera.fov);
      ctx.save();
      ctx.globalAlpha = locked ? .88 : .7;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const a = (i + .5) * Math.PI / 2;
        ctx.moveTo(x + Math.cos(a - .21) * radius, y + Math.sin(a - .21) * radius);
        ctx.arc(x, y, radius, a - .21, a + .21);
      }
      strokeSight();
      if (mission.target && !locked && mission.lockProgress < 1) {
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(x, y, r + 3, -Math.PI / 2, (mission.lockProgress * 2 - .5) * Math.PI);
        strokeSight(lockColor);
      }
      ctx.restore();
    }

    // Hit marker X
    if (mission.hitMarker > 0) {
      ctx.strokeStyle = '#ffdf78';
      ctx.lineWidth = 1.6;
      const hr = r * 0.9;
      ctx.beginPath();
      ctx.moveTo(x - hr, y - hr);
      ctx.lineTo(x - hr * 0.35, y - hr * 0.35);
      ctx.moveTo(x + hr, y - hr);
      ctx.lineTo(x + hr * 0.35, y - hr * 0.35);
      ctx.moveTo(x - hr, y + hr);
      ctx.lineTo(x - hr * 0.35, y + hr * 0.35);
      ctx.moveTo(x + hr, y + hr);
      ctx.lineTo(x + hr * 0.35, y + hr * 0.35);
      ctx.stroke();
    }

    // Locked target box, HP bar, range, and dynamic gun lead-indicator pip
    if (mission.target) {
      const t = mission.target;
      const marker = project(t.pos, camera, width, height);
      const range = Math.round(dist3(flight.pos, t.pos));
      if (marker && marker[0] > 0 && marker[0] < width && marker[1] > 0 && marker[1] < height) {
        const [tx, ty] = marker;
        const box = r + 4;
        if (!locked) ctx.setLineDash([3, 2]);
        ctx.beginPath();
        ctx.rect(tx - box, ty - box, box * 2, box * 2);
        strokeSight(lockColor);
        ctx.setLineDash([]);

        // Target HP bar & range label
        const hpRatio = clamp(t.hp / Math.max(1, t.maxHp), 0, 1);
        ctx.fillStyle = '#10242c';
        ctx.fillRect(tx - box, ty - box - 5, box * 2, 3);
        ctx.fillStyle = hpRatio < 0.35 ? '#ff6454' : '#ffd37a';
        ctx.fillRect(tx - box, ty - box - 5, box * 2 * hpRatio, 3);
        ctx.font = 'bold 9px monospace';
        ctx.lineWidth = 2.5;
        ctx.fillStyle = lockColor;
        const labelX = Math.min(tx + box + 4, width - 112);
        const lockText = `${locked ? 'LOCKED' : `TRACK ${Math.floor(mission.lockProgress * 100)}%`} · ${range}M`;
        const hullText = `${t.name} · ${Math.ceil(t.hp)}/${t.maxHp} HP`;
        ctx.strokeStyle = '#092017';
        ctx.strokeText(lockText, labelX, ty + 1);
        ctx.strokeText(hullText, labelX, ty + 11);
        ctx.fillText(lockText, labelX, ty + 1);
        ctx.fillText(hullText, labelX, ty + 11);
      }

      // Dynamic gun lead pip for moving aircraft
      if (locked && isAircraft(t) && range <= CANNON_LIFE * CANNON_SPEED) {
        const leadPos = cannonLead(add(flight.pos, scale(forward(flight.yaw, flight.pitch), 15)), t);
        const pip = project(leadPos, camera, width, height);
        if (pip) {
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(pip[0], pip[1], 4.5, 0, Math.PI * 2);
          strokeSight('#8ef4ce');
          if (marker) {
            ctx.setLineDash([2, 2]);
            ctx.beginPath();
            ctx.moveTo(marker[0], marker[1]);
            ctx.lineTo(pip[0], pip[1]);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
      }
    }
  }

  // Off-screen directional arrows for hostiles and incoming missiles
  for (const enemy of mission.enemies) {
    const distance = dist3(flight.pos, enemy.pos);
    if (mission.duel && distance > LOCK_RANGE) continue;
    if (enemy !== mission.target && distance > 850 && distance <= LOCK_RANGE) {
      const point = project(enemy.pos, camera, width, height);
      if (point) {
        const [x,y] = point;
        ctx.save();
        ctx.strokeStyle = '#ff9a78';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x-5,y-8);
        ctx.lineTo(x,y-4);
        ctx.lineTo(x+5,y-8);
        ctx.stroke();
        ctx.restore();
      }
    }
    drawEdgeArrow(
      ctx,
      enemy.pos,
      camera,
      width,
      height,
      enemy.isBoss ? '#ffb84d' : '#ff6b62',
      enemy.isBoss ? 'ACE' : undefined
    );
  }
  for (const shot of mission.shots) {
    if (shot.kind === 'enemyMissile' && shot.target === flight) {
      drawEdgeArrow(ctx, shot.pos, camera, width, height, '#fff078', 'MSL');
    }
  }

  if (mission.powerGates) {
    ctx.save();
    ctx.font = 'bold 11px Archivo, sans-serif';
    ctx.textAlign = 'center';
    const labels: number[][] = [];
    const gates = mission.powerGates.filter(g => g.readyAt <= mission.time)
      .sort((a,b)=>dist3(a.pos,flight.pos)-dist3(b.pos,flight.pos));
    for (const gate of gates) {
      const d = dist3(gate.pos,flight.pos);
      const pt = project([gate.pos[0],gate.pos[1]+gate.radius*1.15,gate.pos[2]],camera,width,height);
      if (!pt || d > 770 || d < 110 || pt[0]<40 || pt[0]>width-40) continue;
      const [x,y] = pt;
      if(y<55 || y>height-50 || labels.some(([a,b])=>Math.abs(a-x)<105 && Math.abs(b-y)<32))continue;
      labels.push(pt);
      const power = POWERS[gate.power];
      const label = power.name.toUpperCase();
      const w = ctx.measureText(label).width+14;
      ctx.fillStyle = '#07121fdf';
      ctx.fillRect(x-w/2,y-11,w,21);
      ctx.fillStyle = power.color;
      ctx.fillText(label,x,y+4);
    }
    ctx.restore();
  }

  // Next checkpoint / rearm ring waypoint diamond
  const nearestRearm = mission.rearmRings.reduce<(typeof mission.rearmRings)[number] | undefined>(
    (nearest, ring) => ring.readyAt <= mission.time &&
      (!nearest || dist3(flight.pos, ring.pos) < dist3(flight.pos, nearest.pos)) ? ring : nearest,
    undefined
  );
  const supportRing = nearestRearm ? { ...nearestRearm, isRearm: true } : undefined;
  const activeRing = mission.phase === 'rings'
    ? mission.rings[mission.nextRingIndex]
    : mission.rings.find((r) => r.isRearm && !r.passed) ?? supportRing;
  if (activeRing) {
    const pt = project(activeRing.pos, camera, width, height);
    const d = Math.round(dist3(flight.pos, activeRing.pos));
    const col = activeRing.isRearm ? '#45ff9a' : '#ffe066';
    if (pt) {
      const rx = clamp(pt[0], 20, width - 24);
      const ry = clamp(pt[1], 20, height - 24);
      ctx.save();
      ctx.shadowColor = '#071727';
      ctx.shadowBlur = 4;
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(rx, ry - 6);
      ctx.lineTo(rx + 6, ry);
      ctx.lineTo(rx, ry + 6);
      ctx.lineTo(rx - 6, ry);
      ctx.closePath();
      ctx.stroke();
      ctx.font = 'bold 9px monospace';
      ctx.fillText(
        (activeRing.isRearm ? 'REARM · ' : `RING ${activeRing.id} · `) + d + 'M',
        Math.min(rx + 9, width - 78),
        ry + 3
      );
      ctx.restore();
    } else {
      drawEdgeArrow(ctx, activeRing.pos, camera, width, height, col, activeRing.isRearm ? 'REARM' : 'RING');
    }
  }

  // Central Volcano Refuel & Rearm 3D diamond icon
  const depotPos = centralRefuelPosition(map);
  const depotDist = Math.round(dist3(flight.pos, depotPos));
  const depotPt = project(depotPos, camera, width, height);
  if (depotPt && mission.mode !== 'timetrial' && (depotDist<600 || flight.lowFuel)) {
    const dx = clamp(depotPt[0], 22, width - 24);
    const dy = clamp(depotPt[1], 22, height - 24);
    const depotColor = flight.lowFuel || flight.flameout ? '#58ffd7' : '#45ffd2bb';
    ctx.strokeStyle = depotColor;
    ctx.fillStyle = depotColor;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(dx, dy - 7);
    ctx.lineTo(dx + 7, dy);
    ctx.lineTo(dx, dy + 7);
    ctx.lineTo(dx - 7, dy);
    ctx.closePath();
    ctx.stroke();
    ctx.font = 'bold 9px monospace';
    ctx.fillText(`REFUEL · ${depotDist}M`, Math.min(dx + 10, width - 86), dy + 3);
  } else if (flight.lowFuel || flight.flameout) {
    drawEdgeArrow(ctx, depotPos, camera, width, height, '#45ffd2', 'REFUEL');
  }

  // Relay objective diamond
  const currentRelay = mission.phase === 'relay' && RELAYS.find((r) => r.id === mission.chosenRelay);
  if (currentRelay) {
    const position = relayPosition(currentRelay, map);
    const delta = sub(position, flight.pos);
    const point = project(position, camera, width, height);
    if (point) {
      const x = clamp(point[0], 22, width - 24);
      const y = clamp(point[1], 22, height - 24);
      ctx.strokeStyle = objective;
      ctx.fillStyle = objective;
      ctx.beginPath();
      ctx.moveTo(x, y - 6);
      ctx.lineTo(x + 6, y);
      ctx.lineTo(x, y + 6);
      ctx.lineTo(x - 6, y);
      ctx.closePath();
      ctx.stroke();
      ctx.font = 'bold 9px monospace';
      ctx.fillText(
        currentRelay.id + ' · ' + Math.round(Math.hypot(delta[0], delta[1], delta[2])) + ' M',
        Math.min(x + 9, width - 67),
        y + 3
      );
    }
  }

  // Friendly defense station marker (Level 3 Ridge Station)
  for (const gt of mission.groundTargets) {
    if (!gt.friendly || gt.destroyed) continue;
    const d = Math.round(dist3(flight.pos, gt.pos));
    const hpPct = Math.round(clamp(gt.hp / Math.max(1, gt.maxHp), 0, 1) * 100);
    const pt = project(gt.pos, camera, width, height);
    if (pt) {
      const gx = clamp(pt[0], 22, width - 24);
      const gy = clamp(pt[1], 22, height - 24);
      ctx.strokeStyle = '#6fe3ff';
      ctx.fillStyle = '#6fe3ff';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(gx - 8, gy - 8, 16, 16);
      ctx.fillStyle = '#10242c';
      ctx.fillRect(gx - 12, gy - 14, 24, 3);
      ctx.fillStyle = hpPct < 40 ? '#ff6454' : '#6fe3ff';
      ctx.fillRect(gx - 12, gy - 14, (24 * hpPct) / 100, 3);
      ctx.font = 'bold 8px monospace';
      ctx.fillText(`DEFEND ${gt.name.toUpperCase()} · ${hpPct}% · ${d}M`, Math.min(gx + 12, width - 165), gy + 3);
    } else {
      drawEdgeArrow(ctx, gt.pos, camera, width, height, '#6fe3ff', 'DEFEND');
    }
  }

  // Escort extraction waypoint marker (Level 9 Convoy Escort)
  if (mission.extractionPos) {
    const extDist = Math.round(dist3(flight.pos, mission.extractionPos));
    const extPt = project(mission.extractionPos, camera, width, height);
    if (extPt) {
      const ex = clamp(extPt[0], 22, width - 24);
      const ey = clamp(extPt[1], 22, height - 24);
      ctx.strokeStyle = '#6bffb0';
      ctx.fillStyle = '#6bffb0';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(ex, ey - 7);
      ctx.lineTo(ex + 7, ey);
      ctx.lineTo(ex, ey + 7);
      ctx.lineTo(ex - 7, ey);
      ctx.closePath();
      ctx.stroke();
      ctx.font = 'bold 9px monospace';
      ctx.fillText(`EXTRACT · ${extDist}M`, Math.min(ex + 10, width - 92), ey + 3);
    } else {
      drawEdgeArrow(ctx, mission.extractionPos, camera, width, height, '#6bffb0', 'EXTRACT');
    }
  }

  ctx.restore();
}
