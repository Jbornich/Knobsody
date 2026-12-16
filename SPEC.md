# Knobsody — analog-style MIDI step sequencer (web app)

**Product name:** Knobsody (by Bornich Audio). Repo name: `knobsody`.
Show "KNOBSODY" as panel branding in the transport bar with a smaller
"by Bornich Audio" beneath it, styled like silkscreen print on hardware.
Browser tab title: "Knobsody — Bornich Audio".

## Purpose
A browser-based emulation of an analog hardware step sequencer with MIDI output,
for live standalone use with hardware synthesizers. Desktop only, Chrome/Edge
(Web MIDI API is not available in Safari/iOS — show a clear error if missing).

## Stack
- Vite + TypeScript, vanilla DOM/SVG. No UI framework, no backend.
- Web MIDI API directly (`navigator.requestMIDIAccess()`), no wrapper library.
- Code comments in English.

## Core concepts

### Tracks
- Each track is a full sequencer panel bound to one MIDI output port + channel.
- Tracks are stacked vertically, visually separated, ALL always visible.
  No tabs, no collapsing, no view switching, no menus. Adding a track appends
  a new panel; removing deletes it.
- Fullscreen fit: in fullscreen the whole app is scaled so every track is
  visible without scrolling. From 5 tracks up it may arrange panels in two
  columns when that keeps them larger (it falls back to one column when two
  would be smaller, e.g. for very wide 32-step tracks).
- All tracks share one master clock but each track has its own step counter.

### Steps
- Per-track length selector: 8 / 16 / 32. Steps render in rows of 16:
  length 8 = one row of 8; length 16 = one full row of 16 (8 + 8 side by
  side, with a slightly larger visual gap between step 8 and 9 for
  readability); length 32 = two rows of 16. Changing length adds/removes
  steps in place; existing step data is preserved.
- Layout assumes a wide screen (≥ ~1600 px). On narrower viewports, scale
  the whole panel down proportionally rather than re-wrapping rows.
- Each step has:
  1. **Rotary knob** — sets MIDI note (pitch). Vertical drag to turn,
     double-click to reset to C3. Range C1–C6, chromatic. Show note name
     under the knob. Turning a knob auditions the pitch (note sent on press and
     on every change, in stop or run mode, ignoring track mute — so steps can be
     "played"; no-ops with no port) and shows a larger note popup to the LEFT of
     the knob while adjusting. Knobs themselves stay chromatic. A per-track scale
     (root note + scale type) is part of v1 to drive Randomize (see below)
     and to re-quantize the existing sequence: changing the scale root or
     type immediately snaps every step's note to the nearest note in the
     chosen scale, so the user can audition keys/scales live (chromatic =
     no change). Manual quantize-on-turn for the knobs remains an optional
     nice-to-have.
  2. **3-position toggle switch** — laid out like a traffic light:
     RESET (top, red) / MUTE (middle, yellow) / PLAY (bottom, green).
     Default is PLAY. Interaction: tap/click toggles upward
     PLAY → MUTE → RESET and wraps back to PLAY (no dragging required):
     - PLAY: note fires when the playhead hits the step.
     - MUTE: the step consumes clock time but sends nothing (timing preserved).
     - RESET: when the counter REACHES this step, it immediately jumps to
       step 1 WITHOUT playing the step. This shortens the effective loop
       and is the polyrhythm mechanism (e.g. track 1 loops 16, track 2 has
       RESET on step 13 → 12-step loop against 16).
  3. **Step LED** — lit while the playhead is on the step (running-light chase):
     green for a PLAY step, red for a MUTE step (red/green is easier to read at
     speed than yellow/green).
- The RESET step itself and all steps after it (outside the effective loop)
  render dimmed.

### Randomize (Milestone 4)
- A per-track **Randomize** button in the panel header. Randomizes that
  track's step data in place (only the pressed track is affected):
  - **Notes**: a fresh random pitch per step, quantized to the track's
    selected scale (root + scale type), within C1–C6.
  - **Modes**: a fresh random PLAY/MUTE pattern per step. RESET is left
    untouched, so randomizing never silently changes the loop length.
- Requires a per-track scale selector (root note + scale type — e.g. major,
  minor, pentatonic, chromatic). Chromatic = no constraint.
- Writes only to step data; the lookahead scheduler picks the new values up
  on its next pass with no rescheduling glitch (it reads `getTracks()` live).

### Clock & scheduling (critical — do not use setInterval as the clock)
- The app is CLOCK MASTER. Internal clock only, no external sync in v1.
- Lookahead scheduler pattern (Chris Wilson, "A Tale of Two Clocks",
  https://web.dev/articles/audio-scheduling):
  - A timer ticks every ~25 ms and schedules all events falling within the
    next ~100 ms window.
  - Time base: `AudioContext.currentTime` (create a silent AudioContext).
  - MIDI events are sent with a FUTURE timestamp:
    `output.send(bytes, performance.now() + deltaMs)` — convert AudioContext
    time to the `performance.now()` timebase once at startup. The browser
    then emits them with sub-millisecond accuracy regardless of main-thread jank.
- Note off: schedule explicitly. Gate length = per-track knob, 10–95 % of the
  step duration. Default 50 %. Always send note-off before a re-trigger of the
  same note (no hanging notes).
- Velocity: fixed 100 in v1.
- Tempo: 40–240 BPM, one step = one 16th note.
- **MIDI clock out**: send 0xF8 at 24 ppqn plus 0xFA (start) / 0xFC (stop) on
  transport, scheduled through the same lookahead mechanism, to a user-selected
  set of output ports (so hardware can sync to the app).
- Stop = all-notes-off (CC 123) on every active channel.

### Playhead UI
- Decoupled from the scheduler: a `requestAnimationFrame` loop reads the
  scheduler's "current step per track" state and updates LEDs. The scheduler
  must never wait on rendering.

### MIDI I/O
- Enumerate outputs on load; per-track selectors for output port and channel
  (1–16). Handle `statechange` for hot-plugging interfaces (the user runs a
  multi-port USB MIDI interface).
- Request access WITH sysex (needed by the Synth Programmer). If SysEx is
  refused, fall back to plain MIDI access so the sequencer still works; the
  programmer then shows a warning and only program change + CC controls work.

### Synth Programmer (PG-300-inspired, multi-synth)
Rollback point before the multi-synth work: git tag `pre-synth-programmer`.

**Layout**
- Docked at the bottom of the window, outside the fullscreen-scaled #app
  (the fullscreen fit reserves its height). Light grey faceplate, dark
  section bands, black fader caps — styled after Roland's PG-300.
- Always-visible **performance strip** (exactly one programmer row tall):
  rack tabs, synth type, OUT / IN port, channel; then MORPH, the layer
  selector (multi-layer synths) and the pinned faders framed in their
  sections; PROGRAMMER ▲ and HIDE ▼ on the right.
- **HIDE ▼** folds everything away to a small floating SYNTH ▲ tab
  (no layout height — maximum room for the sequencer).
- **Programmer drawer** unfolds upwards over the sequencer (which keeps
  running): PROGRAM · LIBRARY · RANDOM on top, then every parameter.
  ◆ under a fader pins it to the strip (◆ in the strip unpins).
  SEND ALL pushes the whole tone; INIT loads the profile's init tone.

**Rack**
- Several synths at once, one tab each (+ adds, ✕ removes). Each has its
  own type, ports, channel, values, pins, morph slots, locks and layer.
  Background tabs keep syncing from their MIDI IN.
- Changing a tab's synth type keeps ports + channel, resets the rest.
- The patch LIBRARY is per synth type and shared by tabs of that type.

**Profiles** (`src/synths/`): one module per synth describing its params
(section, label, range incl. negative display ranges, per-layer or
per-layer-pair), how a value becomes MIDI, how replies are parsed, the
program selector layout, dump request, whole-tone dump and RANDOM guards.
UI, sender, library, morph and randomizer are generic.
- Shared section order so every synth reads alike: COMMON → OSC → MIXER →
  FILTER → AMP → (ENV | FILTER EG, AMP EG) → LFO → VIBRATO → PATCH → FX →
  CTRL.
- Layered synths (K4 sources S1–S4, microKORG timbres): layer buttons
  (+ ALL) choose what the faders edit; layered section titles show it
  ("FILTER · S2"). ALL writes every layer; faders show the first.

**Sending**
- Faders: relative vertical drag (no value jumps), multi-touch per
  pointerId, Shift = fine, double-tap = default value.
- Changes coalesce per parameter (latest value wins) and drain within a
  byte budget of 32 bytes per 25 ms, so faders cannot flood a DIN link and
  delay sequencer notes. Live control messages are sent immediately and
  never go through the lookahead scheduler.
- Bulk changes (patch recall, INIT, RANDOM, VARY, SEND ALL) go out as one
  whole-tone dump when the profile has one; parameters marked dump-only
  (no live message exists) trigger a debounced (300 ms) dump.

**Program / library / morph / random**
- **PROGRAM**: LCD-style display (`location* NAME`, `*` = edited) and a
  group / BANK / NUMBER selector shaped by the profile (keys wrap at 8);
  a NUMBER press sends the program select messages, and so do group and
  BANK presses (the new group/bank at the current BANK/NUMBER, like the
  synths' own panels). After it, profiles
  with a dump request ask the synth for the new tone (needs MIDI IN).
  Profiles without one use **learned tones**: every whole tone the synth
  sends within 1 s of its own Program Change (either order) is stored per
  instance under its location (`tones`, saved with the setup); selecting
  that location from the app restores name and faders without sending.
  An unlearned location leaves the faders unsynced until the tone is
  selected once on the synth.
- **LIBRARY**: named Knobsody patches (setup JSON). Tap = recall and send;
  SAVE under an existing name overwrites; DELETE removes the selected one.
  SET A / SET B store the current sound as morph slots.
- **MORPH** (first in the strip): interpolates every live-sendable tone
  parameter from A to B (stepped params switch at the midpoint; CC and
  dump-only params untouched). Only changed values are sent.
- **RANDOM / VARY**: new tone with per-synth musical guards, or a small
  nudge. Per-section LOCK buttons (CTRL locked by default).
- **MIDI IN sync**: incoming tone data / parameter changes / Program
  Change update faders and display without sending anything back.

**Roland Alpha Juno 1/2** (`alphajuno.ts`)
- Live: SysEx IPR `F0 41 36 0n 23 20 01 pp vv F7` (MIDI EXCL on); MOD
  (CC1), PORTA time (CC5), PORTA on/off (CC65), VOLUME (CC7).
- Sync: the synth transmits APR (`F0 41 35 0n 23 20 01` + 36 params in IPR
  order + up to 10 name chars, 6-bit charset A–Z a–z 0–9 space -) when a
  tone is selected on its own panel; no dump request exists (APR is not
  sent on a received Program Change — hence learned tones).
- Program: MEMORY/PRESET × BANK 1–8 × NUMBER 1–8: PC 0–63 = M-11..M-88,
  64–127 = P-11..P-88 (verified on hardware; as the synth displays them).
- Verified on hardware: IPR live params, CCs, APR sync, program select,
  RANDOM/VARY/INIT/library recall, timing during playback.

**Kawai K4 / K4r, single mode** (`k4.ts`, from Kawai's MIDI
implementation 8908M + correction sheet 8909E)
- Live: parameter send `F0 40 0n 10 00 04 <P#> <000 0ss d> <vvvvvvv> F7`
  (ss = source; d = value bit 7, wave only). Bipolar params are unsigned
  offsets (raw = display − min). RCV EXCL = ON.
- Layers: sources S1–S4; FILTER and FILTER EG are per DCF pair (S1/S2,
  S3/S4), sent with ss = 0 / 2 (Edisyn's reading — UNVERIFIED).
- Whole tone: edit-buffer write `F0 40 0n 23 00 04 00 00 s0..s130 F7`
  (not stored), checksum s130 = (0xA5 + s0..s129) & 0x7F. Source mutes
  (s14) have no parameter number: kept from the last received dump,
  otherwise 0 (Edisyn: 0 = not muted; Kawai's doc says the opposite —
  UNVERIFIED).
- Sync: the K4 never transmits edits and cannot dump its edit buffer.
  After a program change the app requests the stored single
  (`F0 40 0n 00 00 04 <00 int|02 card> <0–63> F7`; reply func 20H).
- Program: INTERNAL/CARD (`F0 40 0n 30 00 04 <00|02> F7`) + PC 0–63 =
  A-1..D-16.

**Korg microKORG (2002), synth mode** (`microkorg.ts`, from Korg's
"micro KORG MIDI Implementation" rev 1.4 + owner's manual)
- There is NO SysEx parameter change. Live: the default panel CC map,
  each preceded by Timbre Select CC95 (0 = T1, 127 = T2) for per-timbre
  params; zoned CCs (waves, filter type) are sent at the zone centre;
  ±63 values as 64-offset. Patch 1–4 source/destination via NRPN
  (CC99/98/6, 04/00–03 and 04/08–0B). FX speed/depth/delay time/depth are
  program-level CCs (no timbre select).
- Dump-only (no CC): voice mode (Single/Layer), assign, unison detune,
  transpose, tune, DWGS wave, OSC2 semitone (CC18's non-linear map is not
  modelled), filter/amp velocity, amp key track, LFO key sync, FX types,
  bend range, vibrato. They go out as a whole current-program dump.
- Whole program: `F0 42 3g 58 40 <291 bytes> F7` into the edit buffer
  (g = global channel = the tab's channel); 254 raw bytes packed 7→8
  (each group: one byte of bit 7s, bit j = byte j, then the low 7 bits).
  Built on the last program received so arpeggiator, EQ and scale are
  kept; otherwise a neutral program (arp off, flat EQ, timbre channels =
  global). Vocoder programs are ignored.
- Sync: after a program change the app sends the current-program dump
  request `F0 42 3g 58 10 F7`. Panel knob CCs from the synth update the
  faders (following its Timbre Select).
- Program: A/B × BANK 1–8 × NUMBER 1–8, no Bank Select; default PC map
  0–63 = A.11–A.88, 64–127 = b.11–b.88 (the map is user-editable in the
  synth's global settings).
- Synth settings: MIDI FILTER SystemEx + Control Change enabled.


### Persistence
- Autosave full app state (tracks, steps, tempo, port/channel choices) to
  localStorage on change (debounced). Restore on load; reselect MIDI ports by
  name with graceful fallback if a port is missing.
- Export/import the whole setup as a JSON file.

## Visual design (hardware-panel aesthetic)
- Dark faceplate panels (#2C2C2A), one panel per track, rounded corners,
  generous spacing between panels.
- Per step, vertically: LED (green when active, red on a MUTE step), knob
  (dark with light pointer line), note name, 3-position switch (traffic light:
  red = RESET top, yellow = MUTE middle, green = PLAY bottom), step number.
- Panel header: controls are arranged in visually separated groups — track
  name + Play/Stop + Mute, then MIDI port/channel, then length (8/16/32), then
  voice & groove (gate, scale root+type, swing, probability), and right-aligned
  Duplicate + Remove. Duplicate inserts a copy directly below the track.
- To the right of the step rows is an action column: Randomize, Undo, and a
  manual STEP button. Undo/redo restores the step data from before the last
  Randomize (one level; cleared on a length change).
- Per-track Swing delays the off-beat (odd) steps for a shuffle feel without
  drifting the grid; per-track Probability is the chance each PLAY step actually
  fires (rolled per trigger, so the pattern varies between loops — the step
  still keeps its LED/timing slot when skipped).
- Per-track Play/Stop starts/stops just that track, independently of the global
  transport — pressing a track's PLAY starts it even when RUN is not engaged.
  The shared clock runs whenever at least one track is playing; a track restarts
  at step 1 each time it is started. Per-track Mute keeps a track running (LEDs
  chase) but sends no notes. The button shows the action (green PLAY when
  stopped, red STOP when playing), like the global RUN/STOP button.
- Global transport bar: RUN/STOP, a global STEP button, tempo knob + BPM
  readout (the readout doubles as a tap-tempo button), clock-out port
  selection, "+ track" button.
- Manual STEP (per-track and global) advances the sequence one step while
  stopped — playing that step's note (MUTE advances silently, RESET steps are
  skipped) and lighting its LED. Disabled while running.
- Flat colors, no gradients. Knobs and switches as inline SVG.

## Touch (primary input — large touchscreen on a Windows PC)
- All interactive elements ≥ 48×48 px hit area; knobs 56–64 px diameter,
  toggles tall enough for a fingertip. Desktop mouse must still work.
- Double-tap = double-click (knob reset to C3).
- Suppress browser/OS interference: `user-select: none` globally,
  `contextmenu` preventDefault (kills long-press menu), viewport
  `user-scalable=no`, `touch-action: none` on controls,
  `touch-action: pan-y` on the page so vertical scrolling between many
  tracks still works outside controls.
- Fullscreen toggle button using the Fullscreen API (requires a user
  gesture — trigger on first tap). Recommend running Edge in kiosk mode
  for live use.
- No hover-dependent UI; every state must be visible without hover.
- Knob interaction: Pointer Events with `setPointerCapture`, vertical drag
  (~8 px per semitone — tuned to be easy to land the right note on touch).
  Track state per `pointerId` so multiple knobs can be
  turned simultaneously (multi-touch). Fine mode: Shift on mouse; on touch,
  resolution increases with horizontal finger distance from the knob.
  Set `touch-action: none` on all knobs/switches.

## Milestones (implement and verify in this order)
0. Before any code: ensure the project is a git repository with a GitHub
   remote. If `git status` fails, run `git init`, commit the scaffold +
   SPEC.md, and create the remote with
   `gh repo create knobsody --public --source . --push`.
   Commit at the end of every milestone (and after significant fixes)
   with descriptive messages.
1. MIDI out + lookahead scheduler + ONE hardcoded 8-step track (knobs + LEDs).
   Verify timing tightness against hardware before building more UI.
2. 3-position toggles with MUTE/RESET semantics; 16/32 length with
   16-per-row layout and 8/8 grouping gap.
3. Multi-track (add/remove panels), per-track port/channel, MIDI clock out.
4. Persistence (localStorage + JSON export/import), gate-length knob,
   per-track scale selector + Randomize button (scale-quantized notes +
   modes), polish.
5. Per-track Play/Stop + Mute (Play also runs a track independently of the
   global transport), green/red step LEDs, tap-tempo BPM readout, per-track
   Duplicate.
6. Knob audition (note sounds on press + on every change, in stop or run),
   lower knob sensitivity, note popup to the left of the knob.
7. Per-track Swing (off-beat delay) + Probability (per-trigger chance).

Post-v1 polish also shipped: scale changes re-quantize the sequence live;
fullscreen fit-to-screen scaling (2 columns for 5+ tracks); AudioContext
pre-warm to remove first-press latency; grouped panel header with a
Randomize / Undo / Step action column to the right of the steps.

## Build & deployment
- `npm run build` must produce TWO usable outputs from the same codebase:
  1. **Single-file build**: use `vite-plugin-singlefile` so `dist/index.html`
     is fully self-contained (all JS/CSS inlined). It must work when opened
     directly via `file://` (double-click on the desktop) — no module/CORS
     errors, no external asset requests at runtime.
  2. **Static hosting**: the same `dist/` output deploys to GitHub Pages.
     Add a GitHub Actions workflow (`.github/workflows/deploy.yml`) that
     builds and publishes `dist/` to Pages on every push to `main`.
     Set Vite `base: './'` (works for both the GitHub Pages subpath
     `/knobsody/` and the `file://` single-file build).
- No runtime network requests at all: no CDN scripts, no external fonts.
  Everything bundled.
- Document in README: known `file://` caveats (MIDI permission may be
  re-prompted per session; localStorage is tied to the file path, so moving
  the file loses saved state) and the recommended live setup:
  `msedge --kiosk https://<username>.github.io/knobsody/`.

## Non-goals (v1)
- External clock sync (slave mode), MIDI input (except the Synth
  Programmer's tone sync), CC sequencing,
  per-step velocity, per-step probability (probability is per-track),
  manual quantize-on-turn for knobs
  (the scale selector drives Randomize and re-quantizes the sequence on
  change, but the knobs stay chromatic while dragging),
  small-screen/phone
  layouts, iOS/iPadOS (no Web MIDI).
- Desktop packaging (see Future below).

## Future (v2) — desktop packaging
- Target: installable desktop app for Windows AND Linux.
- Decision: **Electron**, not Tauri. Tauri uses WebKitGTK on Linux, which
  has no Web MIDI — Electron bundles Chromium and behaves identically on
  both platforms. Add `session.setPermissionRequestHandler` to grant MIDI
  permission in the main process.
- Build via GitHub Actions (electron-builder) on version tags, publishing
  .exe (NSIS), AppImage and .deb as GitHub Release assets.
- Known caveat: unsigned Windows builds trigger SmartScreen; code signing
  (e.g. Azure Trusted Signing) only if distribution beyond personal use.
- Note: the web app already runs on Linux in Chrome/Chromium (ALSA);
  avoid the Ubuntu Chromium snap for MIDI access (sandbox restrictions) —
  use the Google Chrome .deb.