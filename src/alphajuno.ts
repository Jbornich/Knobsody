// Roland Alpha Juno 1/2 (and MKS-50) tone parameters, laid out in the spirit
// of the PG-300 programmer. Sound parameters are only reachable via SysEx
// "Individual Parameter" (IPR) messages:
//   F0 41 36 0n 23 20 01 pp vv F7   (n = MIDI channel 0–15, pp = param, vv = value)
// The synth must have MIDI EXCL enabled to receive them. A few performance
// controls are plain CCs (mod wheel, portamento, volume).

export type ParamKind = 'sysex' | 'cc';

export interface ParamDef {
  key: string;          // stable id used in state/persistence ("p16", "cc1")
  kind: ParamKind;
  num: number;          // IPR parameter number or CC number
  label: string;        // short panel label
  section: string;      // PG-300-style section header
  max: number;          // value range 0..max (as the synth expects it)
  def: number;          // init-patch value (double-tap reset)
  format?: (v: number) => string;
  ccScale?: number;     // CC switches: value sent = v * ccScale (0/127)
}

const ENV_MODE = (v: number) => String(v + 1);
const RANGE = (v: number) => ["4'", "8'", "16'", "32'"][v] ?? String(v);
const ONOFF = (v: number) => (v ? 'ON' : 'OFF');

// Section order = panel order. The panel wraps sections onto rows as needed.
export const PARAMS: ParamDef[] = [
  // DCO
  { key: 'p6',  kind: 'sysex', num: 6,  label: 'RANGE',   section: 'DCO', max: 3,   def: 1, format: RANGE },
  { key: 'p3',  kind: 'sysex', num: 3,  label: 'PULSE',   section: 'DCO', max: 3,   def: 0 },
  { key: 'p4',  kind: 'sysex', num: 4,  label: 'SAW',     section: 'DCO', max: 5,   def: 1 },
  { key: 'p5',  kind: 'sysex', num: 5,  label: 'SUB',     section: 'DCO', max: 5,   def: 0 },
  { key: 'p7',  kind: 'sysex', num: 7,  label: 'SUB LVL', section: 'DCO', max: 3,   def: 0 },
  { key: 'p8',  kind: 'sysex', num: 8,  label: 'NOISE',   section: 'DCO', max: 3,   def: 0 },
  { key: 'p0',  kind: 'sysex', num: 0,  label: 'ENV MD',  section: 'DCO', max: 3,   def: 0, format: ENV_MODE },
  { key: 'p11', kind: 'sysex', num: 11, label: 'LFO',     section: 'DCO', max: 127, def: 0 },
  { key: 'p12', kind: 'sysex', num: 12, label: 'ENV',     section: 'DCO', max: 127, def: 0 },
  { key: 'p13', kind: 'sysex', num: 13, label: 'AFTER',   section: 'DCO', max: 127, def: 0 },
  { key: 'p14', kind: 'sysex', num: 14, label: 'PW/PWM',  section: 'DCO', max: 127, def: 0 },
  { key: 'p15', kind: 'sysex', num: 15, label: 'PWM RT',  section: 'DCO', max: 127, def: 0 },
  // HPF
  { key: 'p9',  kind: 'sysex', num: 9,  label: 'CUTOFF',  section: 'HPF', max: 3,   def: 0 },
  // VCF
  { key: 'p16', kind: 'sysex', num: 16, label: 'CUTOFF',  section: 'VCF', max: 127, def: 80 },
  { key: 'p17', kind: 'sysex', num: 17, label: 'RES',     section: 'VCF', max: 127, def: 20 },
  { key: 'p1',  kind: 'sysex', num: 1,  label: 'ENV MD',  section: 'VCF', max: 3,   def: 0, format: ENV_MODE },
  { key: 'p19', kind: 'sysex', num: 19, label: 'ENV',     section: 'VCF', max: 127, def: 40 },
  { key: 'p18', kind: 'sysex', num: 18, label: 'LFO',     section: 'VCF', max: 127, def: 0 },
  { key: 'p20', kind: 'sysex', num: 20, label: 'KEY',     section: 'VCF', max: 127, def: 0 },
  { key: 'p21', kind: 'sysex', num: 21, label: 'AFTER',   section: 'VCF', max: 127, def: 0 },
  // VCA
  { key: 'p2',  kind: 'sysex', num: 2,  label: 'ENV MD',  section: 'VCA', max: 3,   def: 0, format: ENV_MODE },
  { key: 'p22', kind: 'sysex', num: 22, label: 'LEVEL',   section: 'VCA', max: 127, def: 100 },
  { key: 'p23', kind: 'sysex', num: 23, label: 'AFTER',   section: 'VCA', max: 127, def: 0 },
  // LFO
  { key: 'p24', kind: 'sysex', num: 24, label: 'RATE',    section: 'LFO', max: 127, def: 60 },
  { key: 'p25', kind: 'sysex', num: 25, label: 'DELAY',   section: 'LFO', max: 127, def: 0 },
  // ENV
  { key: 'p26', kind: 'sysex', num: 26, label: 'T1',      section: 'ENV', max: 127, def: 0 },
  { key: 'p27', kind: 'sysex', num: 27, label: 'L1',      section: 'ENV', max: 127, def: 127 },
  { key: 'p28', kind: 'sysex', num: 28, label: 'T2',      section: 'ENV', max: 127, def: 50 },
  { key: 'p29', kind: 'sysex', num: 29, label: 'L2',      section: 'ENV', max: 127, def: 90 },
  { key: 'p30', kind: 'sysex', num: 30, label: 'T3',      section: 'ENV', max: 127, def: 50 },
  { key: 'p31', kind: 'sysex', num: 31, label: 'L3',      section: 'ENV', max: 127, def: 80 },
  { key: 'p32', kind: 'sysex', num: 32, label: 'T4',      section: 'ENV', max: 127, def: 30 },
  { key: 'p33', kind: 'sysex', num: 33, label: 'KEY',     section: 'ENV', max: 127, def: 0 },
  // CHORUS
  { key: 'p10', kind: 'sysex', num: 10, label: 'ON',      section: 'CHORUS', max: 1,   def: 0, format: ONOFF },
  { key: 'p34', kind: 'sysex', num: 34, label: 'RATE',    section: 'CHORUS', max: 127, def: 40 },
  // Bender range lives with the performance controls on the PG-300 side.
  { key: 'p35', kind: 'sysex', num: 35, label: 'BEND',    section: 'CTRL', max: 12, def: 2 },
  // Plain CC performance controls (sent on the same channel).
  { key: 'cc1',  kind: 'cc', num: 1,  label: 'MOD',     section: 'CTRL', max: 127, def: 0 },
  { key: 'cc5',  kind: 'cc', num: 5,  label: 'PORTA',   section: 'CTRL', max: 127, def: 0 },
  { key: 'cc65', kind: 'cc', num: 65, label: 'PORT SW', section: 'CTRL', max: 1,   def: 0, format: ONOFF, ccScale: 127 },
  { key: 'cc7',  kind: 'cc', num: 7,  label: 'VOLUME',  section: 'CTRL', max: 127, def: 100 },
];

export const PARAM_BY_KEY = new Map(PARAMS.map(p => [p.key, p]));

// Default set of controls pinned to the always-visible performance strip.
export const DEFAULT_PINNED = ['p16', 'p17', 'p19', 'p18', 'p24', 'p26', 'p32', 'p34', 'cc1', 'cc5'];

export type ToneGroup = 'T' | 'M';   // PRESET (T-xx) / MEMORY (M-xx), as on the LCD

// A sound stored in Knobsody's own patch library (and the morph slots).
export interface Patch {
  name: string;
  values: Record<string, number>;
}

export interface SynthState {
  portName: string | null;
  inPortName: string | null;       // MIDI IN from the synth (optional sync)
  channel: number;                 // 1–16
  values: Record<string, number>;  // param key -> value
  pinned: string[];                // keys shown in the performance strip
  open: boolean;                   // full programmer panel unfolded
  hidden: boolean;                 // everything folded away (only a small tab)
  toneName: string;                // name shown in the display
  edited: boolean;                 // values changed since the tone was loaded
  group: ToneGroup;                // program selector state
  bank: number;                    // 1–8
  number: number;                  // 1–8
  patches: Patch[];                // Knobsody patch library
  morphA: Patch | null;
  morphB: Patch | null;
  morph: number;                   // 0 (A) – 127 (B)
  locks: string[];                 // sections RANDOM/VARY must not touch
}

export const SECTIONS = [...new Set(PARAMS.map(p => p.section))];

export function defaultSynthState(): SynthState {
  return {
    portName: null, inPortName: null, channel: 1,
    values: initValues(), pinned: [...DEFAULT_PINNED], open: false, hidden: false,
    toneName: 'INIT', edited: false,
    group: 'M', bank: 1, number: 1,
    patches: [], morphA: null, morphB: null, morph: 0,
    locks: ['CTRL'],
  };
}

export function initValues(): Record<string, number> {
  const values: Record<string, number> = {};
  for (const p of PARAMS) values[p.key] = p.def;
  return values;
}

// Build the MIDI bytes for one parameter change.
export function paramMessage(p: ParamDef, value: number, channel: number): number[] {
  const ch = (channel - 1) & 0x0f;
  const v = Math.max(0, Math.min(p.max, Math.round(value)));
  if (p.kind === 'cc') {
    return [0xb0 | ch, p.num, Math.min(127, v * (p.ccScale ?? 1))];
  }
  return [0xf0, 0x41, 0x36, ch, 0x23, 0x20, 0x01, p.num & 0x7f, v & 0x7f, 0xf7];
}

// ── Program change ────────────────────────────────────────────────────────

// UNVERIFIED on hardware: assumes Program Change 0–63 selects MEMORY M-11..M-88
// and 64–127 PRESET T-11..T-88 (bank-major). Adjust here if the synth disagrees.
export const GROUP_PC_OFFSET: Record<ToneGroup, number> = { M: 0, T: 64 };

export function programNumber(group: ToneGroup, bank: number, number: number): number {
  return GROUP_PC_OFFSET[group] + (bank - 1) * 8 + (number - 1);
}

export function programFromNumber(pc: number): { group: ToneGroup; bank: number; number: number } {
  const group: ToneGroup = pc >= GROUP_PC_OFFSET.T ? 'T' : 'M';
  const i = (pc - GROUP_PC_OFFSET[group]) & 63;
  return { group, bank: Math.floor(i / 8) + 1, number: (i % 8) + 1 };
}

// ── Incoming SysEx (MIDI IN sync) ─────────────────────────────────────────

// Tone-name character set used by the MKS-50 / Alpha Juno family
// (6-bit codes). Codes outside the table decode as '?'.
const NAME_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 -';

export function decodeToneName(bytes: ArrayLike<number>): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += NAME_CHARS[bytes[i]] ?? '?';
  return s.trimEnd();
}

export type Incoming =
  | { type: 'apr'; channel: number; values: Record<string, number>; name: string }
  | { type: 'ipr'; channel: number; key: string; value: number };

const SYSEX_PARAMS = PARAMS.filter(p => p.kind === 'sysex');
const SYSEX_BY_NUM = new Map(SYSEX_PARAMS.map(p => [p.num, p]));

// Parse an Alpha Juno tone message:
//   APR  F0 41 35 0n 23 20 01 <36 params, in IPR order> <name, up to 10> F7
//   IPR  F0 41 36 0n 23 20 01 pp vv F7
// The APR layout (36 values then the name) follows the MKS-50 documentation and
// is parsed tolerantly: a missing/short name still yields the parameters.
export function parseToneSysex(d: Uint8Array): Incoming | null {
  if (d.length < 10 || d[0] !== 0xf0 || d[1] !== 0x41) return null;
  if (d[4] !== 0x23 || d[5] !== 0x20 || d[6] !== 0x01) return null;
  const channel = (d[3] & 0x0f) + 1;
  const end = d[d.length - 1] === 0xf7 ? d.length - 1 : d.length;

  if (d[2] === 0x36) {
    const p = SYSEX_BY_NUM.get(d[7]);
    if (!p) return null;
    return { type: 'ipr', channel, key: p.key, value: Math.min(p.max, d[8]) };
  }
  if (d[2] === 0x35 && end - 7 >= 36) {
    const values: Record<string, number> = {};
    for (let n = 0; n < 36; n++) {
      const p = SYSEX_BY_NUM.get(n);
      if (p) values[p.key] = Math.min(p.max, d[7 + n]);
    }
    const name = decodeToneName(d.subarray(7 + 36, Math.min(end, 7 + 36 + 10)));
    return { type: 'apr', channel, values, name };
  }
  return null;
}

// ── Randomize / vary / morph ──────────────────────────────────────────────

const rnd = (lo: number, hi: number) => lo + Math.floor(Math.random() * (hi - lo + 1));

// A fresh random tone that is still likely to make a usable sound: the VCA and
// filter stay open enough, the envelope rises, and at least one waveform is on.
// Locked sections keep their current values.
export function randomTone(current: Record<string, number>, locks: string[]): Record<string, number> {
  const out = { ...current };
  for (const p of PARAMS) {
    if (locks.includes(p.section) || p.kind === 'cc') continue;
    out[p.key] = rnd(0, p.max);
  }
  const free = (key: string) => !locks.includes(PARAM_BY_KEY.get(key)!.section);
  const set = (key: string, lo: number, hi: number) => { if (free(key)) out[key] = rnd(lo, hi); };
  set('p22', 90, 127);            // VCA level
  set('p16', 30, 127);            // VCF cutoff
  set('p27', 70, 127);            // ENV L1 (attack peak)
  set('p6', 1, 2);                // DCO range 8'/16'
  set('p11', 0, 25);              // DCO LFO (vibrato) — subtle
  set('p12', 0, 30);              // DCO ENV mod — subtle
  if (free('p8') && Math.random() < 0.7) out.p8 = 0;   // mostly no noise
  if (free('p3') && out.p3 + out.p4 + out.p5 === 0) out.p4 = rnd(1, 5);
  return out;
}

// Nudge the current tone: continuous params move up to ±amount of their range,
// stepped params occasionally move one step.
export function varyTone(current: Record<string, number>, locks: string[], amount = 0.12): Record<string, number> {
  const out = { ...current };
  for (const p of PARAMS) {
    if (locks.includes(p.section) || p.kind === 'cc') continue;
    const v = current[p.key] ?? p.def;
    if (p.max > 12) {
      out[p.key] = Math.max(0, Math.min(p.max, v + Math.round((Math.random() * 2 - 1) * amount * p.max)));
    } else if (Math.random() < 0.15) {
      out[p.key] = Math.max(0, Math.min(p.max, v + (Math.random() < 0.5 ? -1 : 1)));
    }
  }
  return out;
}

// Interpolate tone parameters between two patches (t = 0..1). Stepped params
// switch at the midpoint. CC performance controls are left alone.
export function morphTone(a: Patch, b: Patch, t: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of SYSEX_PARAMS) {
    const va = a.values[p.key] ?? p.def;
    const vb = b.values[p.key] ?? p.def;
    out[p.key] = Math.round(va + (vb - va) * t);
  }
  return out;
}
