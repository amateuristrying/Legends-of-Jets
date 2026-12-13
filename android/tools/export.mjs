// Authoring step only. Runtime reads checked-in little-endian triangle lists.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { endianness } from "node:os";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const engine = new URL("../../src/engine/", import.meta.url);
const assets = new URL("../app/src/main/assets/", import.meta.url);
const check = process.argv.includes("--check");
function emit(name, bytes) {
  const file = new URL(name, assets);
  if (check) {
    if (!readFileSync(file).equals(Buffer.from(bytes))) throw Error("Stale asset: " + name);
  } else writeFileSync(file, bytes);
}

if (endianness() !== "LE") throw Error("Export requires a little-endian machine");
require.extensions[".ts"] = (module, file) => {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, file);
};
const { airframe, jetVertex, jetFragment } = require(fileURLToPath(new URL("airframe.ts", engine)));
const { planes, AIRCRAFT_WING_GEOMETRY } = require(fileURLToPath(new URL("world.ts", engine)));
const { finishFor, finishCount } = require(fileURLToPath(new URL("livery.ts", engine)));
for (const plane of planes) {
  const mesh = airframe(plane.id);
  if (!mesh.length || mesh.length % 21 || !mesh.every(Number.isFinite)) throw Error(plane.name);
  emit("jet" + plane.id + ".mesh", new Uint8Array(mesh.buffer));
}
emit("jet.vert", jetVertex.replace("(z-1.)*.999", "z*1.0002-1."));
emit("jet.frag", jetFragment);
emit("fleet.json", JSON.stringify(planes.map(p => ({
  name: p.name, role: p.role, speed: p.speed, turn: p.turn, size: p.size, fuel: p.fuelCapacity,
  span: AIRCRAFT_WING_GEOMETRY[p.id].span,
  finishes: Array.from({length: finishCount}, (_, i) => finishFor(p, i)),
})), null, 2) + "\n");
emit("alpine.jpg", readFileSync(new URL("../art/alpine.jpg", engine)));
