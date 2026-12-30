// A repeatable, tileable relief field. Bake and mipmap it once for all three
// maps. RG stores slopes, B stores weathering and A stores fine chips.
export const RELIEF_SIZE = 256;
export function reliefPixels() {
  const n = RELIEF_SIZE;
  const height = new Float32Array(n*n);
  const pixels = new Uint8Array(n*n*4);
  let seed = 0x35b1;
  for (let cells = 4; cells <= n; cells *= 2) {
    const field = new Float32Array(cells*cells);
    for (let i = 0; i < field.length; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      field[i] = seed / 4294967296 - .5;
    }
    const weight = .58 * Math.pow(4 / cells, .58);
    for (let y = 0; y < n; y++) {
      const v = y*cells/n, j = Math.floor(v);
      const row = j*cells, next = ((j+1)%cells)*cells;
      const dy = v-j, b = dy*dy*(3-2*dy);
      for (let x = 0; x < n; x++) {
        const u = x*cells/n, i = Math.floor(u), right = (i+1)%cells;
        const dx = u-i, a = dx*dx*(3-2*dx);
        const lo = field[row+i]*(1-a) + field[row+right]*a;
        const hi = field[next+i]*(1-a) + field[next+right]*a;
        height[y*n+x] += weight * (lo*(1-b) + hi*b);
        if (cells === n) pixels[4*(y*n+x)+3] = Math.round(255*(.5+lo));
      }
    }
  }
  const pack = (v: number) => Math.round(Math.min(1, Math.max(0, v+.5))*255);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y*n+x;
      const dx = height[y*n+(x+1)%n] - height[y*n+(x+n-1)%n];
      const dy = height[((y+1)%n)*n+x] - height[((y+n-1)%n)*n+x];
      pixels[i*4] = pack(dx*3.5);
      pixels[i*4+1] = pack(dy*3.5);
      pixels[i*4+2] = pack(height[i]);
    }
  }
  return pixels;
}
