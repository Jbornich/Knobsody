// A synth profile describes one hardware synth to the Synth Programmer: its
// parameters (grouped in the shared section order), how a value becomes MIDI
// bytes, how its replies are parsed, and its program-selector layout. The UI,
// sender, library, morph and randomizer are generic and shared by all synths.

// Shared section order across synths, so every programmer reads the same way
// (sources first, then filter, amp, envelopes, modulation, effects, control).
export const SECTION_ORDER = [
  'COMMON', 'OSC', 'OSC 1', 'OSC 2', 'MIXER', 'FILTER', 'AMP', 'ENV', 'EG 1', 'EG 2',
  'LFO', 'LFO 1', 'LFO 2', 'VIBRATO', 'PATCH', 'FX', 'CTRL',
];

export interface ParamDef {
  key: string;          // stable id ("p16"); layered params are stored per layer
  label: string;        // short fader label
  section: string;      // one of SECTION_ORDER
  min?: number;         // default 0 (display/stored value, e.g. -50)
  max: number;
  def: number;          // init value (double-tap reset)
  slotDefs?: number[];  // per-slot init values (e.g. only source 1 audible)
  num: number;          // profile-specific address (IPR number, CC, param id)
  cc?: boolean;         // plain Control Change (not part of morph/random)
  ccScale?: number;     // CC switches: sent = v * ccScale
  layered?: boolean;    // exists once per layer (timbre / source)
  layerDiv?: number;    // layered per group of layers (K4 DCF: 2 = one per source pair)
  dumpOnly?: boolean;   // no live message exists: changes go out as a whole-tone dump
  format?: (v: number) => string;
}

export interface ProgramGroup { id: string; label: string; }

export interface ProgramLayout {
  groups: ProgramGroup[];          // e.g. PRESET/MEMORY, A/B, INT/EXT
  banks: number;                   // bank keys (≤ 8 shown per row)
  numbers: number;                 // number keys
  bankLabel: string;
  numberLabel: string;
  bankNames?: string[];            // key captions (default "1".."n")
  format(group: string, bank: number, number: number): string;
  // Messages that select the program (Bank Select and/or Program Change).
  messages(group: string, bank: number, number: number, channel: number): number[][];
  // Program Change received from the synth -> selector position.
  fromProgram(pc: number): { group: string; bank: number; number: number } | null;
}

export type Incoming =
  | { type: 'tone'; values: Record<string, number>; name: string }  // full tone (storage keys)
  | { type: 'param'; sk: string; value: number };

export interface SynthProfile {
  id: string;
  name: string;                    // "Roland Alpha Juno"
  tab: string;                     // short tab label "JUNO"
  params: ParamDef[];
  layers: string[] | null;         // e.g. ['S1','S2','S3','S4'] or ['T1','T2']
  layerLabel?: string;             // "SOURCE" / "TIMBRE"
  defaultPinned: string[];
  defaultLocks: string[];
  programs: ProgramLayout;
  // One parameter change -> MIDI messages. slot is the 0-based layer slot
  // (source / timbre / DCF pair; 0 if unlayered).
  encode(p: ParamDef, value: number, slot: number, channel: number): number[][];
  // Parse a message from the synth (anything but Program Change). ctx is
  // per-synth scratch state (e.g. last raw dump, timbre select). null = ignore.
  parse(data: Uint8Array, channel: number, ctx: VoiceCtx): Incoming | null;
  // Ask the synth for its current tone (if it supports dump requests).
  dumpRequest?(inst: SynthInstance): number[];
  // The whole tone as one message (bulk recall / dump-only params).
  toneDump?(values: Record<string, number>, inst: SynthInstance, ctx: VoiceCtx): number[];
  // Make a random tone usable (audible). isFree(sk) = not locked.
  guard?(values: Record<string, number>, isFree: (sk: string) => boolean, layers: number): void;
  notes?: string;                  // hint shown in the programmer
}

// Per-synth runtime scratch state owned by the profile (not persisted).
export interface VoiceCtx {
  base?: Uint8Array;                  // last raw tone data received from the synth
  [k: string]: unknown;
}

export interface Patch {
  name: string;
  values: Record<string, number>;  // storage keys
}

// Per-synth instance state (one tab in the rack).
export interface SynthInstance {
  profile: string;
  portName: string | null;
  inPortName: string | null;
  channel: number;
  values: Record<string, number>;
  pinned: string[];                // param keys (layered ones follow the layer)
  toneName: string;
  edited: boolean;
  group: string;
  bank: number;
  number: number;
  morphA: Patch | null;
  morphB: Patch | null;
  morph: number;                   // 0..127
  locks: string[];                 // sections RANDOM/VARY keep
  layer: number;                   // edited layer; -1 = ALL layers at once
  // Tones learned from the synth, keyed by program location ("M-11"). Used by
  // synths without a dump request: selecting a learned location from the app
  // restores its name and faders.
  tones: Record<string, Patch>;
}

export interface RackState {
  instances: SynthInstance[];
  active: number;
  open: boolean;
  hidden: boolean;
  library: Record<string, Patch[]>;   // per profile id
}
