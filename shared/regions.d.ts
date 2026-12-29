import type { MapSpec } from '../src/engine/types';
export const maps: MapSpec[];
export function riverX(z: number): number;
interface BaseSite {
  name: string;
  x: number;
  z: number;
  y: number;
  rise: number;
  pad?: number;
  climate?: 'rust' | 'ice' | 'ivy';
}
export type Site = BaseSite &
  (
    | { kind: 'bridge'; span: number; pier: number }
    | { kind: 'tower' | 'dish' | 'castle' | 'lab' | 'light' | 'peak' | 'river' | 'ruin' | 'foundry' | 'village' }
  );
export const sites: Site[][];
export const turrets: { x: number; z: number; rise: number }[];
export const labBlocks: [number, number, number, number, number][];
export function structureTop(x: number, z: number, map: number, y?: number, clearance?: number): number;
export function labRoad(x: number, z: number): number;

type Block = [number, number, number, number, number, number];
export const ruinBlocks: Block[];
export const factoryBlocks: Block[];
export const cabins: Block[];
export function flyThrough(map: number): { name: string; start: [number, number, number] };
