# Legends of Jets for Android

The Android client runs offline with a native Kotlin activity, Android View controls and an OpenGL ES 3 renderer. It shares the web edition’s five aircraft meshes, paint finishes, aircraft shaders, hangar artwork, arcade handling constants and Skyline Sprint layout. There is no browser runtime in the APK.

![Hangar and Skyline Sprint rendered offscreen without the Android controls](preview.jpg)

## Build

Use JDK 17, Android SDK 36 and the checked-in Gradle wrapper. Open this directory as a project in Android Studio, or run these commands from the repository root.

```sh
cd android
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
./gradlew :app:installDebug
```

The debug APK is in `app/build/outputs/apk/debug/`. Target a touch device running Android 8.0 or later with OpenGL ES 3.0. The app is designed for landscape. No network permission, account or API key is needed. The Android workflow also produces a short-lived debug build.

With one unlocked emulator or device connected, run `./gradlew :app:connectedDebugAndroidTest` from this directory. The device test taps through the hangar, Skyline Sprint, pause, resume and Sky Duel. It samples the 3D surface separately from the controls to catch blank frames.

## First flight

Drag the jet to rotate it. Use the arrows to select an aircraft, tap **Paint** to change its livery and tap the map name to change terrain. All five aircraft are available immediately in this build.

- **Skyline Sprint** starts on a straight approach. Fly through ten gold gates in order. Each split compares with your fastest completed flight on the selected map.
- **Sky Duel** gives you 90 seconds to beat one computer pilot. Follow the marker and hold **Pulse** when the circle turns green.
- **Survival** adds faster rivals in successive waves. Each cleared wave restores some shield and fuel.
- **Free Flight** lets you explore with unlimited fuel.

Drag on the left half to bank and pitch. Hold **Boost** or **Brake** with another finger. Tap **Cockpit** for the forward view or **Chase** for an external view. Pause to restart, invert pitch or change sound. The Android back gesture pauses a flight. Returning from the background leaves the flight paused while the process remains alive.

## Structure

- `Flight.kt` holds the 120 Hz simulation, swept gate crossings, arcade rival and round state. It has no Android dependencies.
- `Terrain.kt` creates a periodic elevation field for both the collision surface and the renderer. The two triangles in each cell use the same diagonal as the OpenGL index buffer.
- `SkyRenderer.kt` owns the GL resources. The activity hands immutable render frames to the GL thread. The renderer recreates its buffers after context loss.
- `FlightDeck.kt` handles the native controls, instruments, menu, frame pacing and touch routing. `PilotStore.kt` persists local choices and records. `FlightAudio.kt` synthesizes audio in a dedicated PCM stream.

## Refresh aircraft art

The checked-in assets let Android builds run without Node. After changing the web models, livery data, shader code or backdrop, run these commands at the repository root. The exporter uses the existing TypeScript development dependency on a little-endian host.

```sh
npm ci
node android/tools/export.mjs
node android/tools/export.mjs --check
```

The mesh records contain position, normal and material index as seven little-endian float32 values per vertex. The exporter adjusts the aircraft depth projection to match the Android terrain. Recheck the flight tests if editing the web course or flight constants, which are ported separately.

## Scope and device checks

This first Android edition uses its own repeating terrain and arcade duel rules. The 30-mission campaign, Crew networking, full web combat and damage systems, landmark interiors, the other two time trials, detailed cockpit panels, photo mode and web save import are outside this version. It does not alter the web deployment.

Before release, test a physical phone and tablet. Check stick plus boost and pulse, safe areas, interrupted gestures, repeated background and resume, the two cameras, frame pacing and thermal load. Verify a slower finish preserves the previous splits. Use a separate release key for distribution and keep it outside the repository.
