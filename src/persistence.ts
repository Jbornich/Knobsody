import type { StepData, TrackState, ScaleType } from './types';
import { PROFILE_BY_ID, profileOf } from './synths';
import { alphaJuno } from './synths/alphajuno';
import { newInstance, sanitizeValues, sectionsOf } from './synths/common';
import type { Patch, RackState, SynthInstance, SynthProfile } from './synths/types';

// Full app state serialized for localStorage + JSON export. MIDI ports are
// stored by NAME (ids are not stable across sessions or replugs); they are
// re-resolved on load with graceful fallback to "no output".
const STORAGE_KEY = 'knobsody-state-v1';
const VERSION = 1;

export interface SerializedTrack {
  name: string;
  steps: StepData[];
  length: 8 | 16 | 32;
  portName: string | null;
  channel: number;
  gateLength: number;
  scaleRoot: number;
  scaleType: ScaleType;
  swing: number;
  probability: number;
  muted: boolean;
  enabled: boolean;
}

export interface SerializedState {
  version: number;
  bpm: number;
  clockPortNames: string[];
  tracks: SerializedTrack[];
  synths: RackState;   // Synth Programmer rack (older files: single "synth")
}

export function serialize(
  tracks: TrackState[],
  bpm: number,
  clockPortNames: string[],
  synths: RackState,
): SerializedState {
  return {
    version: VERSION,
    bpm,
    clockPortNames,
    // Deep copy so later edits never mutate an exported snapshot.
    synths: JSON.parse(JSON.stringify(synths)) as RackState,
    tracks: tracks.map(t => ({
      name: t.name,
      steps: t.steps.map(s => ({ note: s.note, mode: s.mode })),
      length: t.length,
      portName: t.midiOutput ? (t.midiOutput.name ?? null) : (t.desiredPortName ?? null),
      channel: t.midiChannel,
      gateLength: t.gateLength,
      scaleRoot: t.scaleRoot,
      scaleType: t.scaleType,
      swing: t.swing,
      probability: t.probability,
      muted: t.muted,
      enabled: t.enabled,
    })),
  };
}

export function save(state: SerializedState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // localStorage may be unavailable (e.g. some file:// contexts) — non-fatal.
  }
}

export function load(): SerializedState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return sanitize(JSON.parse(raw));
  } catch {
    return null;
  }
}

// Validate + coerce arbitrary parsed JSON (localStorage or imported file) into a
// safe SerializedState, or null if it is unusable. Defensive so a corrupt or
// hand-edited file can never crash startup.
export function sanitize(data: unknown): SerializedState | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.tracks)) return null;

  const validLengths = [8, 16, 32];
  const validModes = ['play', 'mute', 'reset'];
  const validScales: ScaleType[] = ['chromatic', 'major', 'minor', 'pentatonic'];

  const tracks: SerializedTrack[] = [];
  for (const t of d.tracks as Record<string, unknown>[]) {
    if (typeof t !== 'object' || t === null) continue;
    const length = validLengths.includes(t.length as number) ? (t.length as 8 | 16 | 32) : 8;
    const rawSteps = Array.isArray(t.steps) ? (t.steps as Record<string, unknown>[]) : [];
    const steps: StepData[] = rawSteps.map(s => ({
      note: clampInt(s?.note, 36, 96, 60),
      mode: validModes.includes(s?.mode as string) ? (s.mode as StepData['mode']) : 'play',
    }));
    // Ensure the step array is at least `length` long.
    while (steps.length < length) steps.push({ note: 60, mode: 'play' });

    tracks.push({
      name: typeof t.name === 'string' ? t.name : 'Track',
      steps,
      length,
      portName: typeof t.portName === 'string' ? t.portName : null,
      channel: clampInt(t.channel, 1, 16, 1),
      gateLength: clampNum(t.gateLength, 0.1, 0.95, 0.5),
      scaleRoot: clampInt(t.scaleRoot, 0, 11, 0),
      scaleType: validScales.includes(t.scaleType as ScaleType) ? (t.scaleType as ScaleType) : 'chromatic',
      swing: clampNum(t.swing, 0, 1, 0),
      probability: clampNum(t.probability, 0, 1, 1),
      muted: t.muted === true,
      enabled: false, // "playing" never persists — tracks load stopped
    });
  }

  return {
    version: VERSION,
    bpm: clampInt(d.bpm, 40, 240, 120),
    clockPortNames: Array.isArray(d.clockPortNames)
      ? (d.clockPortNames as unknown[]).filter((n): n is string => typeof n === 'string')
      : [],
    tracks,
    synths: sanitizeRack(d.synths, d.synth),
  };
}

// The synth rack. Setups saved before the rack existed carry a single Alpha
// Juno under "synth"; they are migrated into a one-synth rack.
function sanitizeRack(data: unknown, legacy: unknown): RackState {
  const rack: RackState = {
    instances: [], active: 0, open: false, hidden: false, library: {},
  };
  const src = (typeof data === 'object' && data !== null) ? data as Record<string, unknown> : null;
  if (src && Array.isArray(src.instances)) {
    for (const raw of src.instances as unknown[]) {
      const inst = sanitizeInstance(raw);
      if (inst) rack.instances.push(inst);
    }
    rack.open = src.open === true;
    rack.hidden = src.hidden === true;
    const lib = (typeof src.library === 'object' && src.library !== null) ? src.library as Record<string, unknown> : {};
    for (const [id, list] of Object.entries(lib)) {
      if (!PROFILE_BY_ID.has(id) || !Array.isArray(list)) continue;
      rack.library[id] = list.map(p => sanitizePatch(profileOf(id), p)).filter((p): p is Patch => p !== null);
    }
    rack.active = clampInt(src.active, 0, Math.max(0, rack.instances.length - 1), 0);
  } else if (typeof legacy === 'object' && legacy !== null) {
    const l = legacy as Record<string, unknown>;
    const inst = sanitizeInstance({ ...l, profile: 'alphajuno' });
    if (inst) rack.instances.push(inst);
    rack.open = l.open === true;
    rack.hidden = l.hidden === true;
    if (Array.isArray(l.patches)) {
      rack.library.alphajuno = (l.patches as unknown[])
        .map(p => sanitizePatch(alphaJuno, p)).filter((p): p is Patch => p !== null);
    }
  }
  if (rack.instances.length === 0) rack.instances.push(newInstance(alphaJuno));
  return rack;
}

function sanitizeInstance(data: unknown): SynthInstance | null {
  if (typeof data !== 'object' || data === null) return null;
  const s = data as Record<string, unknown>;
  const id = typeof s.profile === 'string' ? s.profile : '';
  if (!PROFILE_BY_ID.has(id)) return null;
  const profile = profileOf(id);
  const inst = newInstance(profile);
  const keys = new Set(profile.params.map(p => p.key));
  const sections = sectionsOf(profile);
  const pl = profile.programs;

  inst.portName = typeof s.portName === 'string' ? s.portName : null;
  inst.inPortName = typeof s.inPortName === 'string' ? s.inPortName : null;
  inst.channel = clampInt(s.channel, 1, 16, 1);
  inst.values = sanitizeValues(profile, s.values);
  if (Array.isArray(s.pinned)) {
    inst.pinned = (s.pinned as unknown[]).filter(
      (k, i, arr): k is string => typeof k === 'string' && keys.has(k) && arr.indexOf(k) === i,
    );
  }
  if (typeof s.toneName === 'string') inst.toneName = s.toneName.slice(0, 24);
  inst.edited = s.edited === true;
  // Alpha Juno presets were first called "T" (T-11); the synth shows "P-11".
  const legacy = (g: string) => (id === 'alphajuno' && g === 'T' ? 'P' : g);
  const group = typeof s.group === 'string' ? legacy(s.group) : '';
  if (pl.groups.some(g => g.id === group)) inst.group = group;
  inst.bank = clampInt(s.bank, 1, pl.banks, 1);
  inst.number = clampInt(s.number, 1, pl.numbers, 1);
  inst.morphA = sanitizePatch(profile, s.morphA);
  inst.morphB = sanitizePatch(profile, s.morphB);
  inst.morph = clampInt(s.morph, 0, 127, 0);
  if (Array.isArray(s.locks)) {
    inst.locks = (s.locks as unknown[]).filter((k): k is string => typeof k === 'string' && sections.includes(k));
  }
  const nLayers = profile.layers?.length ?? 0;
  inst.layer = nLayers ? clampInt(s.layer, -1, nLayers - 1, -1) : 0;
  if (typeof s.tones === 'object' && s.tones !== null) {
    for (const [loc, t] of Object.entries(s.tones as Record<string, unknown>).slice(0, 512)) {
      const patch = sanitizePatch(profile, t);
      const [g, ...rest] = loc.split('-');
      const key = rest.length ? [legacy(g), ...rest].join('-') : loc;
      if (patch && key.length <= 16) inst.tones[key] = patch;
    }
  }
  return inst;
}

function sanitizePatch(profile: SynthProfile, data: unknown): Patch | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  return {
    name: typeof d.name === 'string' ? d.name.slice(0, 24) : 'PATCH',
    values: sanitizeValues(profile, d.values),
  };
}

function clampInt(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof v === 'number' ? Math.round(v) : NaN;
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
}

function clampNum(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
}
