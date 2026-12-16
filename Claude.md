# Knobsody — project instructions

- The full specification lives in SPEC.md. Read it before implementing
  any feature, and keep changes consistent with it.
- Git discipline: commit after every milestone and after significant
  fixes, with descriptive messages. Push to origin/main.
- Code comments in English.
- Never break the lookahead scheduler pattern: all MIDI events are sent
  with future timestamps; UI rendering must never block scheduling.
- Keep the documentation current with every change: SPEC.md (behaviour and
  protocol facts), README.md (user-facing features) and this file (status)
  go in the same commit as the code.
- Current status: milestones 1–7 implemented (see README). Hardware timing
  test passed. Synth Programmer (multi-synth rack, profiles in
  src/synths/): Alpha Juno (tested on hardware: live params, CCs, sync,
  program select, learned tones via NUMBER; awaiting re-test: learned
  tones via BANK and MEMORY/PRESET presses, P-xx preset naming and the
  T→P setup migration), Korg microKORG and Kawai K4/K4r (not tested on
  hardware yet). Live rig: Linux, Chrome in kiosk mode — the programmer
  fits the screen there. Rollback tag before the multi-synth work:
  `pre-synth-programmer`. Known deferred issue: a minor timing hiccup may
  occur while controls are being operated during playback — to revisit
  later.