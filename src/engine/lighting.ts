// Twenty-four seconds from daylight to moonlight, then back through dawn.
export function hangarDusk(seconds: number) {
  return (1 - Math.cos((seconds * Math.PI) / 24)) / 2;
}
