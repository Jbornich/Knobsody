// Korg microKORG (2002) — SYNTH mode. From Korg's "micro KORG MIDI
// Implementation" rev 1.4 + owner's manual (MIDI chapter).
// The microKORG has NO SysEx parameter change. Live edits are the panel's
// Control Changes (default CC map), aimed at a timbre with Timbre Select
// (CC95: 0 = timbre 1, 127 = timbre 2), plus NRPN for patch source/dest.
// Everything else (tune, transpose, voice mode, FX types…) only goes in via
// a whole current-program dump into the edit buffer:
//   request  F0 42 3g 58 10 F7          (g = global MIDI channel)
//   dump     F0 42 3g 58 40 <291 bytes> F7   (254 bytes packed 7 -> 8)
// Synth: MIDI FILTER SystemEx + Control Change enabled; global channel =
// the channel chosen here.
import type { ParamDef, SynthProfile, Incoming, VoiceCtx, SynthInstance } from './types';
import { slots, gridProgram, gridFromProgram } from './common';

type Live =
  | { t: 'cc'; n: number; zone?: number; zoneMid?: number; signed?: boolean; sw?: boolean }
  | { t: 'nrpn'; msb: number; lsb: number; zone: number }
  | null;

interface MKParam extends ParamDef {
  off: number;          // byte offset: in the timbre block (layered) or program
  shift: number;
  width: number;
  bias: number;         // raw = value + bias (64 for the ±63 style values)
  live: Live;
}

const list = (names: string[]) => (v: number) => names[v] ?? String(v);
const signed = (v: number) => (v > 0 ? `+${v}` : String(v));
const ONOFF = list(['OFF', 'ON']);

const T = 38;            // timbre 1 block offset (timbre 2 = 146)
const TIMBRE_LEN = 108;
const PROG_LEN = 254;

function M(
  key: string, label: string, section: string, layered: boolean,
  min: number, max: number, def: number, off: number, live: Live,
  opts: { shift?: number; width?: number; bias?: number; format?: (v: number) => string } = {},
): MKParam {
  return {
    key, num: 0, label, section, min, max, def, layered,
    off, shift: opts.shift ?? 0, width: opts.width ?? 8, bias: opts.bias ?? 0, live,
    dumpOnly: live === null,
    format: opts.format ?? (min < 0 ? signed : undefined),
  };
}

const cc = (n: number, extra: Partial<Extract<Live, { t: 'cc' }>> = {}): Live => ({ t: 'cc', n, ...extra });
const B = { bias: 64 };   // "64 ± n" values

const PARAMS: MKParam[] = [
  // COMMON (program voice mode + per-timbre voice/pitch)
  M('vmode', 'MODE', 'COMMON', false, 0, 1, 0, 16, null, { shift: 4, width: 2, format: list(['SINGLE', 'LAYER']) }),
  M('assign', 'ASSIGN', 'COMMON', true, 0, 2, 1, 1, null, { shift: 6, width: 2, format: list(['MONO', 'POLY', 'UNISON']) }),
  M('unidet', 'UNI DET', 'COMMON', true, 0, 99, 10, 2, null),
  M('porta', 'PORTA', 'COMMON', true, 0, 127, 0, 15, cc(5), { width: 7 }),
  M('transp', 'TRANSP', 'COMMON', true, -24, 24, 0, 5, null, B),
  M('tune', 'TUNE', 'COMMON', true, -50, 50, 0, 3, null, B),
  // OSC 1
  M('o1wave', 'WAVE', 'OSC 1', true, 0, 7, 0, 7, cc(77, { zone: 16 }),
    { format: list(['SAW', 'PULSE', 'TRI', 'SIN', 'VOX', 'DWGS', 'NOISE', 'AUD IN']) }),
  M('o1c1', 'CTRL 1', 'OSC 1', true, 0, 127, 0, 8, cc(14)),
  M('o1c2', 'CTRL 2', 'OSC 1', true, 0, 127, 0, 9, cc(15)),
  M('o1dwgs', 'DWGS', 'OSC 1', true, 1, 64, 1, 10, null, { bias: -1 }),
  // OSC 2
  M('o2wave', 'WAVE', 'OSC 2', true, 0, 2, 0, 12, cc(78, { zone: 43 }),
    { shift: 0, width: 2, format: list(['SAW', 'SQU', 'TRI']) }),
  M('o2mod', 'MOD', 'OSC 2', true, 0, 3, 0, 12, cc(82, { zone: 32 }),
    { shift: 4, width: 2, format: list(['OFF', 'RING', 'SYNC', 'R+S']) }),
  // CC18 maps semitones non-linearly (table not in hand) -> dump only.
  M('o2semi', 'SEMI', 'OSC 2', true, -24, 24, 0, 13, null, B),
  M('o2tune', 'TUNE', 'OSC 2', true, -63, 63, 0, 14, cc(19, { signed: true }), B),
  // MIXER
  M('mo1', 'OSC 1', 'MIXER', true, 0, 127, 127, 16, cc(20)),
  M('mo2', 'OSC 2', 'MIXER', true, 0, 127, 0, 17, cc(21)),
  M('mnoise', 'NOISE', 'MIXER', true, 0, 127, 0, 18, cc(22)),
  // FILTER
  M('ftype', 'TYPE', 'FILTER', true, 0, 3, 0, 19, cc(83, { zone: 32 }),
    { format: list(['24 LPF', '12 LPF', '12 BPF', '12 HPF']) }),
  M('fcut', 'CUTOFF', 'FILTER', true, 0, 127, 70, 20, cc(74)),
  M('fres', 'RES', 'FILTER', true, 0, 127, 10, 21, cc(71)),
  M('feg', 'EG INT', 'FILTER', true, -63, 63, 0, 22, cc(79, { signed: true }), B),
  M('fkey', 'KEY TRK', 'FILTER', true, -63, 63, 0, 24, cc(85, { signed: true }), B),
  M('fvel', 'VEL', 'FILTER', true, -63, 63, 0, 23, null, B),
  // AMP
  M('alevel', 'LEVEL', 'AMP', true, 0, 127, 110, 25, cc(7)),
  M('apan', 'PAN', 'AMP', true, -64, 63, 0, 26, cc(10, { signed: true }), B),
  M('adist', 'DIST', 'AMP', true, 0, 1, 0, 27, cc(92, { sw: true }), { shift: 0, width: 1, format: ONOFF }),
  M('avel', 'VEL', 'AMP', true, -63, 63, 0, 28, null, B),
  M('akey', 'KEY TRK', 'AMP', true, -63, 63, 0, 29, null, B),
  // FILTER EG (EG1)
  M('e1a', 'ATTACK', 'FILTER EG', true, 0, 127, 0, 30, cc(23)),
  M('e1d', 'DECAY', 'FILTER EG', true, 0, 127, 64, 31, cc(24)),
  M('e1s', 'SUSTAIN', 'FILTER EG', true, 0, 127, 0, 32, cc(25)),
  M('e1r', 'RELEASE', 'FILTER EG', true, 0, 127, 0, 33, cc(26)),
  // AMP EG (EG2)
  M('e2a', 'ATTACK', 'AMP EG', true, 0, 127, 0, 34, cc(73)),
  M('e2d', 'DECAY', 'AMP EG', true, 0, 127, 64, 35, cc(75)),
  M('e2s', 'SUSTAIN', 'AMP EG', true, 0, 127, 127, 36, cc(70)),
  M('e2r', 'RELEASE', 'AMP EG', true, 0, 127, 10, 37, cc(72)),
  // LFO 1 / LFO 2
  M('l1wave', 'WAVE', 'LFO 1', true, 0, 3, 2, 38, cc(87, { zone: 32 }),
    { shift: 0, width: 2, format: list(['SAW', 'SQU', 'TRI', 'S/H']) }),
  M('l1freq', 'FREQ', 'LFO 1', true, 0, 127, 64, 39, cc(27)),
  M('l1sync', 'KEY SYN', 'LFO 1', true, 0, 2, 0, 38, null,
    { shift: 4, width: 2, format: list(['OFF', 'TIMB', 'VOICE']) }),
  M('l2wave', 'WAVE', 'LFO 2', true, 0, 3, 2, 41, cc(88, { zone: 32 }),
    { shift: 0, width: 2, format: list(['SAW', 'SQU+', 'SIN', 'S/H']) }),
  M('l2freq', 'FREQ', 'LFO 2', true, 0, 127, 64, 42, cc(76)),
  M('l2sync', 'KEY SYN', 'LFO 2', true, 0, 2, 0, 41, null,
    { shift: 4, width: 2, format: list(['OFF', 'TIMB', 'VOICE']) }),
];

// PATCH 1–4: source / destination (NRPN) + intensity (CC28–31)
const SRC = list(['EG1', 'EG2', 'LFO1', 'LFO2', 'VELO', 'KBD', 'BEND', 'MOD']);
const DST = list(['PITCH', 'OSC2', 'CTRL1', 'NOISE', 'CUTOFF', 'AMP', 'PAN', 'LFO2F']);
for (let i = 0; i < 4; i++) {
  PARAMS.push(
    M(`p${i}src`, `${i + 1} SRC`, 'PATCH', true, 0, 7, [2, 3, 0, 4][i], 44 + i * 2,
      { t: 'nrpn', msb: 4, lsb: i, zone: 16 }, { shift: 0, width: 4, format: SRC }),
    M(`p${i}dst`, `${i + 1} DST`, 'PATCH', true, 0, 7, [0, 4, 4, 5][i], 44 + i * 2,
      { t: 'nrpn', msb: 4, lsb: 8 + i, zone: 16 }, { shift: 4, width: 4, format: DST }),
    M(`p${i}int`, `${i + 1} INT`, 'PATCH', true, -63, 63, 0, 45 + i * 2, cc(28 + i, { signed: true }), B),
  );
}

PARAMS.push(
  // FX (program level, shared by both timbres)
  M('mfxt', 'MOD TYPE', 'FX', false, 0, 2, 0, 25, null, { format: list(['CHO/FLG', 'ENSEMB', 'PHASER']) }),
  M('mfxs', 'MOD SPD', 'FX', false, 0, 127, 40, 23, cc(12)),
  M('mfxd', 'MOD DEP', 'FX', false, 0, 127, 0, 24, cc(93)),
  M('dlyt', 'DLY TYPE', 'FX', false, 0, 2, 0, 22, null, { format: list(['STEREO', 'CROSS', 'L/R']) }),
  M('dlytm', 'DLY TIME', 'FX', false, 0, 127, 64, 20, cc(13)),
  M('dlyd', 'DLY DEP', 'FX', false, 0, 127, 0, 21, cc(94)),
  // CTRL (per timbre)
  M('bend', 'BEND', 'CTRL', true, -12, 12, 2, 4, null, B),
  M('vib', 'VIB INT', 'CTRL', true, -63, 63, 0, 6, null, B),
);

const BY_CC = new Map<number, MKParam>();
for (const p of PARAMS) if (p.live?.t === 'cc') BY_CC.set(p.live.n, p);

// ── Live messages ─────────────────────────────────────────────────────────

function ccValue(p: MKParam, v: number): number {
  const l = p.live as Extract<Live, { t: 'cc' }>;
  if (l.sw) return v ? 127 : 0;
  if (l.zone) return Math.min(127, v * l.zone + Math.floor(l.zone / 2));
  if (l.signed) return Math.max(0, Math.min(127, v + 64));
  return Math.max(0, Math.min(127, v));
}

function fromCc(p: MKParam, c: number): number {
  const l = p.live as Extract<Live, { t: 'cc' }>;
  let v = l.sw ? (c >= 64 ? 1 : 0) : l.zone ? Math.floor(c / l.zone) : l.signed ? c - 64 : c;
  v = Math.max(p.min ?? 0, Math.min(p.max, v));
  return v;
}

// ── Program data (254 raw bytes) ──────────────────────────────────────────

const byteOf = (p: MKParam, slot: number) => (p.layered ? T + slot * TIMBRE_LEN : 0) + p.off;

function readField(raw: ArrayLike<number>, p: MKParam, slot: number): number {
  const mask = (1 << p.width) - 1;
  let v = ((raw[byteOf(p, slot)] >> p.shift) & mask) - p.bias;
  if (p.key === 'vmode') v = v === 2 ? 1 : 0;           // 0 Single, 2 Layer (3 = vocoder)
  return Math.max(p.min ?? 0, Math.min(p.max, v));
}

function writeField(raw: number[], p: MKParam, slot: number, v: number): void {
  let r = Math.round(v) + p.bias;
  if (p.key === 'vmode') r = v ? 2 : 0;
  const i = byteOf(p, slot);
  const mask = ((1 << p.width) - 1) << p.shift;
  raw[i] = ((raw[i] & ~mask) | ((r << p.shift) & mask)) & 0xff;
}

// Korg 7-to-8 packing: each group of up to 7 raw bytes is sent as one byte
// holding their bit 7s (bit j = byte j of the group) followed by the low
// 7 bits of each byte.
export function pack(raw: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let i = 0; i < raw.length; i += 7) {
    const n = Math.min(7, raw.length - i);
    let msb = 0;
    for (let j = 0; j < n; j++) msb |= ((raw[i + j] >> 7) & 1) << j;
    out.push(msb);
    for (let j = 0; j < n; j++) out.push(raw[i + j] & 0x7f);
  }
  return out;
}

export function unpack(data: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let i = 0; i < data.length; i += 8) {
    const msb = data[i];
    for (let j = 0; j < 7 && i + 1 + j < data.length; j++) {
      out.push(data[i + 1 + j] | (((msb >> j) & 1) << 7));
    }
  }
  return out;
}

// A neutral program for when nothing has been received from the synth yet:
// arpeggiator off, flat EQ, timbre MIDI channel = global (−1).
function blankProgram(): number[] {
  const raw = new Array<number>(PROG_LEN).fill(0);
  raw[17] = 0;          // scale: C, equal temperament
  raw[26] = 12; raw[27] = 64;   // EQ hi 4 kHz, 0 dB
  raw[28] = 4; raw[29] = 64;    // EQ low 100 Hz, 0 dB
  raw[30] = 0; raw[31] = 120;   // arp tempo 120
  raw[33] = 0x00;               // arp Up, 1 octave
  raw[34] = 75;                 // arp gate
  raw[35] = 1;                  // arp 1/16
  for (const t of [T, T + TIMBRE_LEN]) raw[t] = 0xff;   // timbre channel −1 = global
  return raw;
}

const NAME_LEN = 12;

export const microKorg: SynthProfile = {
  id: 'microkorg',
  name: 'Korg microKORG',
  tab: 'KORG',
  params: PARAMS,
  layers: ['T1', 'T2'],
  layerLabel: 'TIMBRE',
  defaultPinned: ['fcut', 'fres', 'feg', 'e1d', 'e2a', 'e2r', 'l1freq', 'mfxd', 'dlyd'],
  defaultLocks: ['CTRL', 'FX'],
  notes: 'Synth: MIDI FILTER SysEx + CC enabled. Live via CC; tune/transpose/types etc. are sent as a whole-program dump. Program change re-syncs the faders (needs MIDI IN).',

  programs: {
    groups: [{ id: 'A', label: 'A' }, { id: 'b', label: 'B' }],
    banks: 8, numbers: 8, bankLabel: 'BANK', numberLabel: 'NUMBER',
    format: (g, b, n) => `${g}.${b}${n}`,
    // No Bank Select. Default PC map: 0–63 = A.11–A.88, 64–127 = b.11–b.88.
    messages: (g, b, n, ch) => [[0xc0 | ((ch - 1) & 15), gridProgram(g, b, n, ['A', 'b'], 8, 8)]],
    fromProgram: pc => gridFromProgram(pc, ['A', 'b'], 8, 8),
  },

  encode(p, value, slot, channel) {
    const mp = p as MKParam;
    const ch = (channel - 1) & 15;
    if (!mp.live) return [];
    const msgs: number[][] = [];
    if (mp.layered) msgs.push([0xb0 | ch, 95, slot === 0 ? 0 : 127]);   // timbre select
    if (mp.live.t === 'cc') {
      msgs.push([0xb0 | ch, mp.live.n, ccValue(mp, value)]);
    } else {
      const v = Math.min(127, Math.round(value) * mp.live.zone + mp.live.zone / 2);
      msgs.push([0xb0 | ch, 99, mp.live.msb], [0xb0 | ch, 98, mp.live.lsb], [0xb0 | ch, 6, v]);
    }
    return msgs;
  },

  dumpRequest: (inst: SynthInstance) => [0xf0, 0x42, 0x30 | ((inst.channel - 1) & 15), 0x58, 0x10, 0xf7],

  parse(d: Uint8Array, channel: number, ctx: VoiceCtx): Incoming | null {
    const ch = (channel - 1) & 15;
    // Panel knobs send CCs; Timbre Select decides which timbre they edit.
    if ((d[0] & 0xf0) === 0xb0 && (d[0] & 15) === ch && d.length >= 3) {
      if (d[1] === 95) { ctx.timbre = d[2] === 0 ? 0 : d[2] === 1 ? -1 : 1; return null; }
      const p = BY_CC.get(d[1]);
      if (!p) return null;
      const t = typeof ctx.timbre === 'number' && ctx.timbre >= 0 ? ctx.timbre : 0;
      return { type: 'param', sk: p.layered ? `${p.key}@${t}` : p.key, value: fromCc(p, d[2]) };
    }
    // Current program dump (reply to our request or a panel dump).
    if (d[0] !== 0xf0 || d[1] !== 0x42 || (d[2] & 0xf0) !== 0x30 || d[3] !== 0x58 || d[4] !== 0x40) return null;
    const end = d[d.length - 1] === 0xf7 ? d.length - 1 : d.length;
    const raw = unpack(d.subarray(5, end));
    if (raw.length < PROG_LEN) return null;
    ctx.base = new Uint8Array(raw.slice(0, PROG_LEN));
    if (((raw[16] >> 4) & 3) === 3) return null;   // vocoder program: not handled
    const values: Record<string, number> = {};
    for (const s of slots(microKorg)) values[s.sk] = readField(raw, s.p as MKParam, s.layer);
    const name = String.fromCharCode(...raw.slice(0, NAME_LEN).map(c => (c >= 32 && c < 127 ? c : 32))).trimEnd();
    return { type: 'tone', values, name };
  },

  // Whole program into the edit buffer. Starts from the last program received
  // so the arpeggiator, EQ, scale etc. (not modelled here) are preserved.
  toneDump(values, inst: SynthInstance, ctx: VoiceCtx) {
    const raw = ctx.base ? Array.from(ctx.base) : blankProgram();
    const name = (inst.toneName || 'KNOBSODY').padEnd(NAME_LEN).slice(0, NAME_LEN);
    for (let i = 0; i < NAME_LEN; i++) {
      const c = name.charCodeAt(i);
      raw[i] = c >= 32 && c < 127 ? c : 32;
    }
    for (const s of slots(microKorg)) {
      const v = values[s.sk];
      if (v !== undefined) writeField(raw, s.p as MKParam, s.layer, v);
    }
    return [0xf0, 0x42, 0x30 | ((inst.channel - 1) & 15), 0x58, 0x40, ...pack(raw), 0xf7];
  },

  // Audible random programs: a real oscillator wave, OSC1 + amp up, filter
  // open enough, mostly lowpass, no wild transposition.
  guard(v, free) {
    const r = (lo: number, hi: number) => lo + Math.floor(Math.random() * (hi - lo + 1));
    const set = (k: string, lo: number, hi: number) => { if (free(k)) v[k] = r(lo, hi); };
    for (const t of [0, 1]) {
      set(`o1wave@${t}`, 0, 5);
      set(`mo1@${t}`, 80, 127);
      set(`alevel@${t}`, 90, 127);
      set(`fcut@${t}`, 35, 127);
      if (free(`ftype@${t}`) && Math.random() < 0.7) v[`ftype@${t}`] = r(0, 1);
      if (free(`transp@${t}`)) v[`transp@${t}`] = [0, 0, 0, 12, -12][r(0, 4)];
      if (free(`tune@${t}`)) v[`tune@${t}`] = r(-5, 5);
      set(`e2a@${t}`, 0, 60);
      set(`apan@${t}`, -20, 20);
    }
  },
};
