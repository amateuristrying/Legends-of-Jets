// Metres in world coordinates. A site's y is its foundation (road level for bridges).
export const maps = [
  {
    id: 0,
    name: 'Ember Canyon',
    region: 'THE RED FRONTIER',
    landmarkName: 'Ashmouth Caldera',
    description: 'Skim the furnaces at Cinder Works, then fly through the open factory hall.',
  },
  {
    id: 1,
    name: 'Frostline Reach',
    region: 'THE NORTHERN FRONT',
    landmarkName: 'Glacier Vault',
    description: 'Thread the breach in Hollow Heights or dive through Winterhold Castle into Glacier Vault.',
  },
  {
    id: 2,
    name: 'Verdant Vale',
    region: 'THE RIVERLANDS',
    landmarkName: 'Alder River',
    description:
      'Fly through the overgrown Ivy Towers and follow the Alder under the suspension bridge.',
  },
];

export function riverX(z) {
  return Math.sin(z * 0.0028) * 146 + Math.sin(z * 0.0065) * 51 + Math.sin(z * 0.0011) * 202;
}
export const sites = [
  [
    { kind: 'bridge', name: 'Red Narrows', x: -344, z: -688, y: 164, span: 536, pier: 144, rise: 88 },
    { kind: 'tower', name: 'Copper Relay', x: 430, z: -585, y: 136, rise: 215, pad: 43 },
    { kind: 'dish', name: 'Echo Array', x: -725, z: -210, y: 244, rise: 124, pad: 90 },
    { kind: 'peak', name: 'Ashmouth Caldera', x: 0, z: 0, y: 422, rise: 0 },
    { kind: 'foundry', name: 'Cinder Works', x: 855, y: 134, z: 510, rise: 226, pad: 169, climate: 'rust' },
    { kind: 'village', name: 'Dustfall', x: -804, y: 225, z: 648, rise: 42, pad: 114, climate: 'rust' },
  ],
  [
    { kind: 'castle', name: 'Winterhold Castle', x: 0, z: 0, y: 389, rise: 155 },
    { kind: 'light', name: 'Northwatch', x: -660, z: -480, y: 52, rise: 113, pad: 38 },
    { kind: 'dish', name: 'Polar Station', x: 580, z: 275, y: 48, rise: 124, pad: 90 },
    { kind: 'ruin', name: 'Hollow Heights', x: -795, y: 29, z: 490, rise: 341, pad: 169, climate: 'ice' },
    { kind: 'village', name: 'Haven Point', x: 930, y: 36, z: 652, rise: 42, pad: 114, climate: 'ice' },
  ],
  [
    {
      kind: 'bridge',
      name: 'Alder Crossing',
      x: Math.round(riverX(-360)),
      z: -360,
      y: 156,
      span: 1060,
      pier: 242,
      rise: 154,
    },
    { kind: 'lab', name: 'Canopy Labs', x: 430, z: -56, y: 124, rise: 94, pad: 153 },
    { kind: 'tower', name: 'Pine Ridge', x: -570, z: 225, y: 220, rise: 180, pad: 43 },
    { kind: 'tower', name: 'East Lookout', x: 740, z: -725, y: 236, rise: 204, pad: 43 },
    { kind: 'river', name: 'Alder River', x: Math.round(riverX(630)), z: 630, y: 10, rise: 0 },
    { kind: 'ruin', name: 'Ivy Towers', x: 674, y: 130, z: 605, rise: 341, pad: 169, climate: 'ivy' },
    { kind: 'village', name: 'Mossbank', x: -815, y: 233, z: 525, rise: 42, pad: 114, climate: 'ivy' },
  ],
];

// Each practice run approaches the opening from the south. No camera teleport
// or special collision rules: it is the same route as in a normal sortie.
export function flyThrough(map) {
  const site = sites[map].find(s => s.kind === 'ruin' || s.kind === 'foundry');
  return { name: site.name, start: [site.x, site.y + (site.kind === 'foundry' ? 53 : 159), site.z - 530] };
}

// A quarter-turn cut into the east bank joins the bridge to the lab apron.
export function labRoad(x, z) {
  if (x < 292 || x > 525 || z < -450 || z > -140) return Infinity;
  return z < -222 ? Math.abs(Math.hypot(x - 292, z + 222) - 138) : Math.abs(x - 430);
}

export const turrets = Array.from({ length: 8 }, (_, i) => {
  const angle = ((i + 0.5) * Math.PI) / 4;
  return { x: Math.cos(angle) * 111, z: Math.sin(angle) * 111, rise: [113, 155, 126, 91, 119, 92, 105, 139][i] };
});

// Local building center, width, depth and height. Reused by rendering and collision.
export const labBlocks = [
  [0, 0, 96, 64, 44],
  [-86, -9, 56, 86, 24],
  [88, -14, 58, 76, 32],
  [0, 73, 124, 40, 21],
  [-52, 0, 16, 17, 15],
  [54, 0, 18, 17, 15],
];

// Local x, z, width, depth, base, top. The breach stays open along the Z axis.
// Use the very same boxes for collision, sight lines and the visible shells.
export const ruinBlocks = [
  [-96, 0, 62, 84, -5, 325], [96, 0, 62, 84, -5, 297],
  [0, 0, 130, 76, -5, 65], [0, 0, 130, 68, 226, 274],
  [-49, 0, 32, 70, 65, 92], [53, 0, 24, 66, 65, 106],
  [-54, 0, 22, 59, 189, 226], [50, 0, 30, 64, 205, 226],
  [-110, 0, 34, 54, 325, 341], [85, 0, 37, 52, 297, 309],
];
export const factoryBlocks = [
  [-83, 0, 48, 176, -4, 119], [83, 0, 48, 176, -4, 108],
  [0, -78, 118, 16, 97, 111], [0, 78, 118, 16, 97, 111],
  [0, 0, 118, 20, 104, 117],
  [-131, 40, 22, 22, -4, 226], [131, -46, 22, 22, -4, 172],
];
export const cabins = [
  [-62,-46,38,30,-4,26], [5,-54,38,30,-4,35], [64,-29,34,30,-4,26],
  [-62,26,42,32,-4,39], [-1,53,36,29,-4,28], [62,40,32,30,-4,31],
];

// Simple volumes keep the server independent of the decorative triangle mesh.
// The vault opening and spaces below the bridge decks are deliberately empty.
function obstacles(site) {
  const list = [];
  function box(x, z, width, depth, bottom, top) {
    list.push({
      x: site.x + x,
      z: site.z + z,
      dx: width / 2,
      dz: depth / 2,
      bottom: site.y + bottom,
      top: site.y + top,
    });
  }
  const { kind, rise, pier, span } = site;
  if (kind === 'ruin' || kind === 'foundry' || kind === 'village') {
    const blocks = kind === 'ruin' ? ruinBlocks : kind === 'foundry' ? factoryBlocks : cabins;
    for (const block of blocks) box(...block);
  } else if (kind === 'bridge') {
    box(0, 0, span, 34, -10, 3);
    for (const rail of [-15, 15]) box(0, rail, span, 2, -17, 3);
    for (const side of [-1, 1]) {
      box(pier * side, 0, 23, 44, -200, -6);
      for (const rail of [-15, 15]) box(pier * side, rail, 11, 9, -10, rise);
      box(pier * side, 0, 11, 38, rise - 15, rise - 7);
      box(pier * side, 0, 9, 32, rise * 0.45 - 4, rise * 0.45 + 4);
      box(side * (span / 2 - 24), 0, 44, 36, -196, 0);
    }
  } else if (kind === 'castle') {
    for (const t of turrets) {
      box(t.x, t.z, 37, 37, -107, t.rise - 41);
      box(t.x, t.z, 18, 18, t.rise - 41, t.rise - 5);
    }
    for (let i = 0; i < 32; i++) {
      const a = (i * Math.PI) / 16,
        r = 102 / Math.cos(a - (Math.round(a / (Math.PI / 4)) * Math.PI) / 4);
      box(Math.cos(a) * r, Math.sin(a) * r, 24, 24, -92, 42);
    }
  } else if (kind === 'lab') {
    for (const [x, z, w, d, h] of labBlocks) box(x, z, w, d, -8, h);
    box(0, 0, 54, 54, 44, 77);
    box(0, 0, 26, 26, 77, 85);
    box(0, 0, 259, 196, -5, 2.5);
    for (const side of [-1, 1]) box(93 * side, 62, 45, 45, 2.5, 6);
  } else if (kind === 'tower') {
    box(0, 0, 27, 27, -5, rise * 0.4);
    box(0, 0, 14, 14, rise * 0.4, rise);
    box(23, 4, 19, 32, 0, 15);
  } else if (kind === 'light') {
    box(0, 0, 23, 23, -6, rise);
  } else if (kind === 'dish') {
    box(0, 0, 24, 24, -8, 61);
    box(0, 0, 86, 56, 57, 91);
    box(0, 21, 76, 24, 84, 113);
    box(58, 0, 36, 46, -2, 19);
  }
  return list;
}
// Broad phase rejects entire sites before testing their individual walls.
const volumes = sites.map(group => group.map(site => ({
  ...site, reach: site.kind === 'bridge' ? site.span / 2 + 2 : 170, boxes: obstacles(site),
})));

// Without y this supplies the highest obstacle for AI, respawns and ring placement.
export function structureTop(x, z, map, y, clearance = 0) {
  if (Math.abs(x) > 1150 || Math.abs(z) > 900 || y > 550 + clearance) return 0;
  let top = 0;
  for (const site of volumes[map] ?? []) {
    if (Math.abs(x - site.x) > site.reach + clearance || Math.abs(z - site.z) > 170 + clearance) continue;
    for (const box of site.boxes) {
      if (Math.abs(x - box.x) > box.dx + clearance || Math.abs(z - box.z) > box.dz + clearance) continue;
      if (y !== undefined && (y < box.bottom - clearance || y > box.top + clearance)) continue;
      top = Math.max(top, box.top);
    }
  }
  return top;
}
