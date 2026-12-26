export interface JetModelMeta {
  id: number;
  url: string;
  isStealthGlass: boolean;
  radomeZ: number;
  nozzleZ: number;
  span: number;
}

export interface ParsedJetModel {
  data: Float32Array;
  plumeStart: number;
  doubleSided: boolean;
}

export const JET_MODEL_METAS: readonly JetModelMeta[] = [
  // 0: F-22 Raptor (Needle slot)
  { id: 0, url: './models/jet-0.bin', isStealthGlass: true, radomeZ: 8.84, nozzleZ: -9.82, span: 8.9 },
  // 1: Mirage III
  { id: 1, url: './models/jet-1.bin', isStealthGlass: false, radomeZ: 8.12, nozzleZ: -12.27, span: 6.89 },
  // 2: Su-27 Flanker
  { id: 2, url: './models/jet-2.bin', isStealthGlass: false, radomeZ: 9.66, nozzleZ: -9.94, span: 9.53 },
  // 3: YF-23 Black Widow II
  { id: 3, url: './models/jet-3.bin', isStealthGlass: true, radomeZ: 9.32, nozzleZ: -12.45, span: 8.8 },
  // 4: Su-47 Berkut
  { id: 4, url: './models/jet-4.bin', isStealthGlass: false, radomeZ: 9.04, nozzleZ: -11.98, span: 9.09 },
];

export function parseLojModel(buffer: ArrayBuffer): ParsedJetModel {
  if (buffer.byteLength < 16) {
    throw new Error('LOJ1 buffer too small');
  }
  const view = new DataView(buffer);
  const magic =
    String.fromCharCode(view.getUint8(0)) +
    String.fromCharCode(view.getUint8(1)) +
    String.fromCharCode(view.getUint8(2)) +
    String.fromCharCode(view.getUint8(3));
  if (magic !== 'LOJ1') {
    throw new Error(`Invalid LOJ1 magic: ${magic}`);
  }
  const plumeStart = view.getUint32(4, true);
  const vertCount = view.getUint32(8, true);
  const flags = view.getUint32(12, true);
  const expectedBytes = 16 + vertCount * 7 * 4;
  if (buffer.byteLength !== expectedBytes) {
    throw new Error(`Unexpected LOJ1 size: ${buffer.byteLength} != ${expectedBytes}`);
  }
  const data = new Float32Array(buffer, 16, vertCount * 7);
  return {
    data,
    plumeStart,
    doubleSided: (flags & 1) !== 0,
  };
}
