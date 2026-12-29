// A compact integer lets the game choose a name even offline. The directory
// accepts only an index and reserves the final callsign for the life of the tab.
const voices = [
  'Alpha', 'Beta', 'Gamma', 'Delta', 'Echo', 'Tango', 'Charlie', 'Romulus',
  'Chroma', 'Safari', 'Lambda', 'Sigma', 'Orion', 'Sierra', 'Foxtrot', 'Lima',
  'Zulu', 'Omega', 'Nova', 'Bravo', 'Victor', 'Atlas', 'Titan', 'Vega',
  'Osiris', 'Raven', 'Falcon', 'Icarus', 'Kilo', 'Romeo', 'Juno', 'Helix',
];
export const callsignCount = voices.length * 1000;
export function randomCallsign() {
  return Math.floor(Math.random() * callsignCount);
}
export function callsign(index) {
  return voices[index % voices.length] + '-' + String(Math.floor(index / voices.length)).padStart(3, '0');
}
