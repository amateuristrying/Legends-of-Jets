# Legends of Jets

An atmospheric **WebGL2** aerial combat and free-flight game built with **Vite + React 19 + TypeScript**, featuring non-repeating procedural terrain with real-time weapon crater deformation, origin-centered active and dormant volcano landmarks, a 30-level 5-Act campaign, and authoritative **Crew** multiplayer powered by **Cloudflare Workers and in-memory Durable Objects**.

---

## Flight deck

![The starter jet approaching the first gold gate above Ember Canyon](docs/Skyline-Sprint.jpg)

[Watch all five aircraft in the hangar preview](docs/Legends-of-Jets-preview.mp4) · [Fly over Frostline Reach](docs/Frostline-Reach.jpg)

These previews use the game’s aircraft and terrain rendered offscreen with the HUD hidden. The video adds aircraft names over the hangar backdrop.

Each visit starts with the **Spectre SU-27** in the white and blue **Polar** livery. Drag the aircraft to inspect it. Use the arrows to cycle through your unlocked fleet. You can change aircraft and paint for the session. Other aircraft keep their saved liveries. The hangar and flight renderer share the same WebGL2 aircraft geometry, including reflective glass, wing panels and animated exhaust.

- Choose **Bots** in the hangar for modes with opponents. **Auto** keeps the normal difficulty progression. **Easy**, **Medium**, **Hard** and **Legend** set a fixed level across waves and retries.
- Turn **Superpowers** on for Campaign, Team Battle, Time Trials, Survival or Free Flight. The hangar remembers both settings.
- Crew hosts can choose powers and bot difficulty when creating a match. Everyone plays by the host’s rules. Hoops are spread at least 480 m apart and recharge independently for each pilot. Powered Time Trials have separate records and splits.
- **Survival** is selected on launch. The other cards are **Free Flight**, **Story**, **Time Trials** and **Team Battle**. Select **Story** and press **Play** for the campaign. Open **Help** for controls, settings and Crew invitations. The hangar cycles between day and night independently of your flight weather.
- Survival and team formations start about 7.2 km apart. The opening ten seconds give both sides time to maneuver before weapons activate. The Crew arena has a 4.2 km radius. In solo and Crew duels, pilots start in randomized sectors. An amber radar sweep hints at a distant opponent’s bearing every five seconds.
- Choose a map and select **Fly through** to approach Cinder Works, Hollow Heights or Ivy Towers in Free Flight. The same passages are open in combat.
- Each visit generates a callsign shown under Pilot Log. Online Crew reserves unique callsigns for active guests. Keep using the separate six-digit code for invites.
- In Story mission 1, watch the incoming contacts on radar. On your first encounter, the game pauses for one second, then slows down. Turn left or right and release a flare when the missile is within 640 m.
- On touch screens, the Fire button fills red as the cannon heats up. Solid red means the gun must cool down. A red tint on either ordnance button means that weapon is empty.
- For a first flight, try **Time Trials → Skyline Sprint**. Fly through ten gold gates above Ember Canyon. White gates show upcoming turns. Each split compares against the corresponding checkpoint in your fastest completed run.
- On iPhone, tap **Play** in portrait and turn sideways to launch, or rotate without tapping to choose a mode. Returning to portrait pauses solo play. Online Crew matches keep running.
- To play without Safari tabs, choose **Share → Add to Home Screen**, leave **Open as Web App** enabled where shown, tap **Add** and open the game from its new icon. The first-visit guide can be dismissed with **Continue in Safari**. Reopen it with the fullscreen button in the browser. Safari also offers **Page Menu → More → Hide Toolbar** on supported versions.
- On browsers with native fullscreen support, the fullscreen button in the hangar or flight HUD toggles fullscreen directly.
- Drag the left stick to steer. You can hold **Fire** for the cannon while steering and holding **Boost** or **Brake**. Tap **Roll** or **Flare** for a single maneuver.
- Tap the launcher below **Fire** to fire the selected weapon. The circular arrows switch between **RKT** (unguided rockets) and **MSL** (guided missiles) without firing. Both controls show remaining ammo. Wait for the missile button to turn green before launching.
- Every player starts with **6 rockets and 2 missiles** in solo and Crew. A depot fills your aircraft to the capacities below.
- The background track by vanagas starts in the hangar, loops, and plays more quietly in flight. On phones, rotate to landscape first. If autoplay is blocked, tap anywhere or press a key. Returning to portrait or switching tabs pauses the music without resetting your place.
- Open the sliders beside the camera button to adjust **Sensitivity** from 0.5× to 2.0× while flying. Changes apply immediately and carry over to Settings. Tap outside or press Escape to close.
- Adjust **Music volume** and **SFX Volume** separately in Settings. Cannon fire follows each jet’s firing rate. Rockets have a short launch sound and missiles have a longer motor fade. Weapons sound quieter in chase view. The web version streams the music as stereo AAC. The offline HTML includes the recording and sound effects.
- In a solo session, press **Escape** or **Pause** for restart and **Photo mode**. Drag to orbit, adjust zoom and tilt, and choose **Save PNG** for a frame without the HUD. The flight stays paused when you leave photo mode.
- New pilots start with **Auto** render detail. It adjusts the 3D buffer between 640 and 1920 pixels wide, within display limits. The HUD renders separately. Existing manual preferences are kept.

## Key Features

### World, Landmarks & Deformable Terrain
Open the region selector above the mode cards. The numbered relief charts match the radar, and Free Flight shows the names of nearby landmarks.

- **Ember Canyon** features Copper Relay, the Echo Array satellite dish and a steel bridge at Red Narrows. Ashmouth Caldera has four volcanic tunnels.
- **Frostline Reach** features Winterhold Castle above Glacier Vault, Northwatch lighthouse and Polar Station. The open castle courtyard leads into the vault skylight.
- **Verdant Vale** follows the Alder River past Canopy Labs and two forest relay towers. Choose **Launch Alder River Run** for an 85 m approach under the 1,060 m suspension bridge. Bank right after passing the deck to follow the river.
- All three regions support Free Flight, Survival, Team Battle and Crew. Campaign missions and Time Trials keep their original locations.

Terrain generation and landmark collision boundaries are shared by the client and Crew server. The browser instances a single pine mesh across the valley and caches a depth map for shadows.

* **Weapon-Scaled Terrain & Landmark Destruction**: Real-time dual-channel `gl.RG8` heightmap & scorch streaming (`gl.texSubImage2D`) synced with CPU collision and minimap elevation tiles:
  * **Cannon**: `6m` micro-impact chips (`2.4m` depth) & scorch marks.
  * **Rockets**: `26m` blast craters (`30m` depth) & volcano wall carving.
  * **Missiles**: `48m` deep craters (`66m` depth), glowing ember/dark-basalt scorch rims, shockwave debris, and localized landmark carving.
  * **Target Ruins**: Destroyed radar, AA, relay, and core ground installations leave smoking, charred ruins on the battlefield.

### Flight Physics, Fuel & Combat Systems
* **Arcade & Sim-Lite Flight Models**: Toggleable handling with dive acceleration, climb speed bleed, high-G energy loss, stall warning/recovery, and full 3D wingtip contrails anchored to each jet's exact wing geometry.
* **Dynamic Fuel & Central Refuel Depot**: Unified fuel burn scaled by throttle/airspeed, climbing, high-G turns, and afterburner (`~3x` burn), triggering **BINGO FUEL** (`<20%`) alerts and **Engine Flameout** (`0%`). Flying into the central depot at `[0, tunnelAltitude, 0]` inside either volcano, or at 94 m over the Alder River at the origin, restores **100% fuel**, **hull**, and **missiles/rockets/flares**.
* **Diegetic Cockpits, Tactical Radar & Audio**: Per-jet Canvas 2D cockpits with 360° RWR, dynamic gun lead pip, off-screen threat arrows, Boss HP bar, live tactical minimap (`R`), Web Audio effects (per-jet turbine profiles, IR lock growl and GPWS pull-up alerts), and a streaming soundtrack.

### 5 Playable Airframes

| Airframe | Role | Top Speed | Turn | Hull | Fuel | Capacity (Missiles / Rockets / Flares) | Unlock |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Needle F-5** | Light Interceptor | 102 | 1.28 | 100 | 240 | 3 / 6 / 4 | Starter |
| **Mirage M-III** | Heavy Delta Striker | 90 | 0.90 | 135 | 300 | 3 / 12 / 4 | Starter |
| **Spectre SU-27** | Air Superiority | 118 | 1.08 | 115 | 340 | 3 / 8 / 5 | Starter |
| **Wraith YF-23** | Stealth Interceptor (`-35%` enemy lock range) | 124 | 1.16 | 105 | 280 | 3 / 8 / 6 | 6 Campaign levels or 25 kills |
| **Valkyrie XV-9** | Ace Experimental | 128 | 1.32 | 125 | 320 | 3 / 12 / 6 | 15 Campaign levels or 75 kills |

### Game Modes
* **30-Level Campaign (5 Acts)**: *Act I: Dead Air*, *Act II: Northern Crossing*, *Act III: Scorched Horizon*, *Act IV: Arctic Siege*, and *Act V: Legends of the Sky* — spanning 11 mission archetypes including canyon dogfights, Ridge Station defense, tunnel runs, low-ceiling stealth, convoy escort extraction, SEAD ground strikes, relay blitz, survival waves, and 5 distinct Ace Boss encounters (`CINDER-1`, `GLACIER-1`, `PYRE`, `SUBZERO`, `SOVEREIGN`).
* **Team Battle** supports `1v1`, `1v3`, `2v2`, and `3v3` on all three maps in five weather and lighting presets. Choose Easy, Medium, Hard or Legend. Legend pilots lead their shots, pursue your tail and break away from incoming missiles.
* Enable **Superpowers** with the switch above the mode cards. Fly through cyan hoops for Turbo, purple for Invisibility or gold for Immortality. Each lasts seven seconds. Different powers stack and each hoop recharges in 14 seconds. Invisibility breaks missile guidance and hides you from bots. Immortality absorbs hits and protects against terrain collisions.
* **Ring Time Trials**: Skyline Sprint and two 8-ring precision circuits through Ashmouth Caldera and Glacier Vault, with personal bests and split times.
* **Endless Wave Survival**: Escalating hostile waves with mid-air rearm rings and the central volcano depot.
* **Free Flight (*Endless*)**: Open exploration and practice across all three maps.
* **Pilot recovery** shows the ejection, parachute and midair pickup. After a crash in Campaign, Time Trials or Survival, choose Retry or press `Space` to start a fresh run. Free Flight and Team Battle return you to the same sortie with brief spawn protection.
* **Crew Multiplayer**: Authoritative server simulation (`server/sim/*`) synced across terrain, `[0, 0]` volcano tunnels, all 5 airframes, fuel/refuel, and rockets over WebSockets / Cloudflare Durable Objects.

---

## Quick Start

### Prerequisites
* **Node.js** 20+ and **npm**

### Commands

```bash
npm install            # Install dependencies
npm run dev            # Start Vite dev server (http://localhost:5173)
npm run typecheck      # Run TypeScript check (tsc --noEmit)
npm run build          # Typecheck + production Vite build into dist/
npm run preview        # Preview the production dist/ bundle
npm test               # Run Vitest client engine & campaign suite
node --test tests/*.test.mjs  # Run Node server simulation & Crew multiplayer tests
node build-offline.mjs # Build standalone single-file HTML into play/Legends of Jets.html
npm run dev:online     # Start local Cloudflare Worker + Crew multiplayer (wrangler dev)
```

> **Offline Single-File Build**: Running `node build-offline.mjs` bundles the entire game (CSS + ES module JS) into `play/Legends of Jets.html` so it can be opened directly without a dev server.

---

## Default Controls

All bindings are customizable in **Settings**, with full support for **Mouse-Aim**, **Pointer Lock**, and the **Gamepad API**.

| Action | Default Key | Notes |
| :--- | :---: | :--- |
| Climb / Dive | `W` / `S` | Pitch control (invertible in Settings) |
| Turn Left / Right | `A` / `D` | Yaw & banked turn |
| Roll | `E` | Manual roll input |
| Afterburner | `Shift` | Speed boost (`~3x` fuel burn) |
| Airbrake | `B` | Decelerate for tight canyon/tunnel passes |
| Fire Cannon | `G` | Unlimited rounds, 12 damage per hit. Hold for 10 seconds before a 2.5-second cooldown. Aim at the lead circle within 1.27 km. |
| Launch Missile | `M` | Two at launch, three after rearming. Each hit deals 80 damage. Wait for the green lock indicator. |
| Fire Rocket | `X` | Unguided pod salvo (`18m` crater & wall carving) |
| Deploy Flare | `F` | One charge drops three staggered decoy pods to divert incoming missiles. |
| Toggle Radar | `R` | Show/hide tactical minimap (click relays to inspect) |
| Camera View | `Space` | Cycle chase / cockpit view (or **Retry Sortie** on failed debrief) |

Keep the target within 7.5° of the crosshair for 0.65 seconds at up to 4.2 km. Follow the green box within 12° to maintain lock. Terrain and structures break line of sight. Guns correct by at most 1.8°. Rockets fly straight up to 4.5 km. Fly through a green rearm ring to reload missiles and flares. The ring can refill you again after 15 seconds. Standard AI opponents have 100, 125, or 150 HP on Easy, Medium, and Difficult. Campaign bosses have their own hull ratings.

---

## Project Structure

```text
├── build-offline.mjs       # Vite single-file offline HTML builder (outputs play/)
├── server.mjs              # Minimal static HTTP server for dist/
├── vite.config.ts          # Vite & Vitest configuration
├── wrangler.jsonc          # Cloudflare Workers + Durable Objects config
├── functions/
│   └── api/crew/           # Cloudflare Pages fallback proxy for Crew API
├── server/
│   ├── index.js            # Worker entrypoint & /api/crew/* router
│   ├── guest-directory.js  # Temporary codes, invites, and lobby access
│   ├── directory.js        # CrewDirectory Durable Object (matchmaking/rooms)
│   ├── room.js             # CrewRoom Durable Object (WebSocket state loop)
│   ├── match.js            # Authoritative multiplayer match simulation
│   └── sim/                # Shared server terrain, flight & mission simulation
├── src/
│   ├── App.tsx             # Game loop orchestration, HUD & scene management
│   ├── components/         # Hangar, Campaign, Crew, Pilot Log & Settings modals
│   ├── engine/             # WebGL2 renderer, procedural world, landmarks, flight,
│   │                       # combat AI, radar, cockpit HUD, audio & storage
│   └── styles/             # Tactical HUD & UI styling
└── tests/                  # Node server simulation & Crew multiplayer tests
```

## Play Crew without accounts

1. Both players open the hosted game and select **Crew**. Each game tab receives a temporary six-digit code. There is no sign-up.
2. Copy your code to a friend, or enter their code and send an invite. The recipient accepts, then the host creates a lobby and invites the accepted pilots.
3. Keep the same game tabs open while you play. Reloading a tab creates a new code. Any invites and lobby access tied to the old code expire. A Worker restart can also clear active sessions.

Codes, invite lists, and online matches live in memory. An open tab keeps its code with heartbeats. Idle codes expire after ten minutes, and reloading generates a new code. If a player loses their connection, the match keeps running for everyone else while the open tab retries its connection. A Worker restart can clear in-memory Crew state. Single-player saves and settings use browser storage independently of Crew.

### Deploy Crew at the existing Pages address

Build and deploy the Cloudflare Worker from the repository root:

```sh
npm ci
npm run build
npx wrangler login
npx wrangler deploy
```

No authentication provider, database setup, or environment variables are required. The included Wrangler configuration creates the Durable Object classes. The application uses their memory without writing Crew data to disk.

To keep `legends-of-jets.pages.dev`, open the Pages project’s **Settings → Bindings → Add → Service binding**. Set the Production variable name to `CREW_BACKEND` and select the `legends-of-jets` Worker. In the Pages build settings, use `npm run build` and output directory `dist`, then redeploy Pages. The [Crew status endpoint](https://legends-of-jets.pages.dev/api/crew/status) should return `{"available":true}` when the binding is connected. You can also play directly at the Worker URL that Wrangler prints.


## Local assets

The alpine backdrop and flight-mode art are original images bundled under `src/art`. The five aircraft thumbnails are renders of the game meshes. Archivo is bundled under the SIL Open Font License in `public/Archivo-LICENSE.txt`. Standalone builds embed the assets so solo flight works offline. Crew requires its Worker backend.

The cannon mixes a single shot from [Soundscape Library](https://www.youtube.com/shorts/ttN4Nplb8EU) with the original game sound. Rocket and missile launches use separate edits of [VivaldiRelaxation’s rocket effect](https://www.youtube.com/shorts/-4DKgnBQpYk) layered with the original ignition. The three cues are stored as 24 kHz mono PCM and decoded once per audio session.
