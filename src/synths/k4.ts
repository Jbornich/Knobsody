// Kawai K4 / K4r — SINGLE mode. From Kawai's "K4 MIDI Implementation"
// (8908M) + its correction sheet (8909E).
//   Parameter send:  F0 40 0n 10 00 04 <P#> <000 0ss d> <vvvvvvv> F7
//                    ss = source S1–S4 (DCF pair F2 uses ss=2, as Edisyn does —
//                    unverified), d = value bit 7 (wave select only).
//   Single dump:     F0 40 0n 20 00 04 <00 int|02 ext> <0–63> s0..s130 F7
//   Edit buffer:     F0 40 0n 23 00 04 00 00 s0..s130 F7 (not stored)
//   Checksum s130 = (0xA5 + s0..s129) & 0x7F. Needs RCV EXCL = ON.
// The K4 never transmits parameter changes and cannot dump its edit buffer:
// sync works by requesting the stored single after a program change.
// Bipolar params are sent as unsigned offsets; here the fader shows the
// display value (e.g. −50..+50) and raw = value − min.
import type { ParamDef, SynthProfile, Incoming, VoiceCtx, SynthInstance } from './types';
import { slots } from './common';

type Kind = 'c' | 's' | 'f';   // common, per source (4 bytes), per DCF pair (2 bytes)

interface K4Param extends ParamDef {
  kind: Kind;
  off: number;        // byte offset of S1 / F1 (or the common byte)
  shift: number;      // bit field inside the byte
  width: number;
}

const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const list = (names: string[]) => (v: number) => names[v] ?? String(v);
const ONOFF = list(['OFF', 'ON']);
const SHAPE = list(['TRI', 'SAW', 'SQR', 'RND']);
const signed = (v: number) => (v > 0 ? `+${v}` : String(v));

function K(
  key: string, num: number, label: string, section: string, kind: Kind,
  min: number, max: number, def: number, off: number,
  shift = 0, width = 7, format?: (v: number) => string,
): K4Param {
  return {
    key, num, label, section, min, max, def, kind, off, shift, width,
    layered: kind !== 'c', layerDiv: kind === 'f' ? 2 : undefined,
    format: format ?? (min < 0 ? signed : undefined),
  };
}

const PARAMS: K4Param[] = [
  // COMMON
  K('k10', 10, 'VOLUME', 'COMMON', 'c', 0, 100, 80, 10),
  K('k13', 13, 'SRC MODE', 'COMMON', 'c', 0, 2, 0, 13, 0, 2, list(['NORM', 'TWIN', 'DBL'])),
  K('k14', 14, 'POLY', 'COMMON', 'c', 0, 3, 0, 13, 2, 2, list(['PL1', 'PL2', 'SOLO1', 'SOLO2'])),
  K('k15', 15, 'AM 1>2', 'COMMON', 'c', 0, 1, 0, 13, 4, 1, ONOFF),
  K('k16', 16, 'AM 3>4', 'COMMON', 'c', 0, 1, 0, 13, 5, 1, ONOFF),
  K('k12', 12, 'OUT', 'COMMON', 'c', 0, 7, 0, 12, 0, 3, list(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'])),
  // OSC (per source)
  K('k36', 36, 'WAVE', 'OSC', 's', 1, 256, 10, 38),          // special: 8 bits split over two bytes
  K('k37', 37, 'COARSE', 'OSC', 's', -24, 24, 0, 42, 0, 6),
  K('k40', 40, 'FINE', 'OSC', 's', -50, 50, 0, 50),
  K('k38', 38, 'KEY TRK', 'OSC', 's', 0, 1, 1, 42, 6, 1, ONOFF),
  K('k39', 39, 'FIX KEY', 'OSC', 's', 0, 115, 60, 46, 0, 7, v => NOTES[v % 12] + (Math.floor(v / 12) - 1)),
  K('k34', 34, 'DELAY', 'OSC', 's', 0, 100, 0, 30),
  K('k35', 35, 'KS CRV', 'OSC', 's', 1, 8, 1, 34, 4, 3),
  K('k43', 43, 'VEL CRV', 'OSC', 's', 1, 8, 1, 54, 2, 3),
  K('k41', 41, 'PRS>FRQ', 'OSC', 's', 0, 1, 0, 54, 0, 1, ONOFF),
  K('k42', 42, 'VIB/AB', 'OSC', 's', 0, 1, 1, 54, 1, 1, ONOFF),
  // FILTER (DCF, one per source pair)
  K('k55', 55, 'CUTOFF', 'FILTER', 'f', 0, 100, 70, 102),
  K('k56', 56, 'RES', 'FILTER', 'f', 1, 8, 1, 104, 0, 3),
  K('k61', 61, 'ENV DEP', 'FILTER', 'f', -50, 50, 20, 112),
  K('k62', 62, 'ENV VEL', 'FILTER', 'f', -50, 50, 0, 114),
  K('k58', 58, 'VEL', 'FILTER', 'f', -50, 50, 0, 106),
  K('k59', 59, 'PRS', 'FILTER', 'f', -50, 50, 0, 108),
  K('k60', 60, 'KS', 'FILTER', 'f', -50, 50, 0, 110),
  K('k57', 57, 'LFO SW', 'FILTER', 'f', 0, 1, 0, 104, 3, 1, ONOFF),
  // AMP (DCA, per source)
  K('k44', 44, 'LEVEL', 'AMP', 's', 0, 100, 75, 58),
  K('k49', 49, 'VEL', 'AMP', 's', -50, 50, 15, 78),
  K('k50', 50, 'PRS', 'AMP', 's', -50, 50, 0, 82),
  K('k51', 51, 'KS', 'AMP', 's', -50, 50, 0, 86),
  // FILTER EG (per pair)
  K('k63', 63, 'ATTACK', 'FILTER EG', 'f', 0, 100, 0, 116),
  K('k64', 64, 'DECAY', 'FILTER EG', 'f', 0, 100, 50, 118),
  K('k65', 65, 'SUSTAIN', 'FILTER EG', 'f', 0, 100, 40, 120),
  K('k66', 66, 'RELEASE', 'FILTER EG', 'f', 0, 100, 30, 122),
  K('k67', 67, 'T ONVEL', 'FILTER EG', 'f', -50, 50, 0, 124),
  K('k68', 68, 'T OFFVL', 'FILTER EG', 'f', -50, 50, 0, 126),
  K('k69', 69, 'T KS', 'FILTER EG', 'f', -50, 50, 0, 128),
  // AMP EG (per source)
  K('k45', 45, 'ATTACK', 'AMP EG', 's', 0, 100, 0, 62),
  K('k46', 46, 'DECAY', 'AMP EG', 's', 0, 100, 50, 66),
  K('k47', 47, 'SUSTAIN', 'AMP EG', 's', 0, 100, 80, 70),
  K('k48', 48, 'RELEASE', 'AMP EG', 's', 0, 100, 30, 74),
  K('k52', 52, 'T ONVEL', 'AMP EG', 's', -50, 50, 0, 90),
  K('k53', 53, 'T OFFVL', 'AMP EG', 's', -50, 50, 0, 94),
  K('k54', 54, 'T KS', 'AMP EG', 's', -50, 50, 0, 98),
  // LFO
  K('k28', 28, 'SHAPE', 'LFO', 'c', 0, 3, 0, 24, 0, 2, SHAPE),
  K('k29', 29, 'SPEED', 'LFO', 'c', 0, 100, 50, 25),
  K('k30', 30, 'DELAY', 'LFO', 'c', 0, 100, 0, 26),
  K('k31', 31, 'DEPTH', 'LFO', 'c', -50, 50, 0, 27),
  K('k32', 32, 'PRS>DEP', 'LFO', 'c', -50, 50, 0, 28),
  // VIBRATO
  K('k17', 17, 'SHAPE', 'VIBRATO', 'c', 0, 3, 0, 14, 4, 2, SHAPE),
  K('k20', 20, 'SPEED', 'VIBRATO', 'c', 0, 100, 50, 16),
  K('k27', 27, 'DEPTH', 'VIBRATO', 'c', -50, 50, 0, 23),
  K('k26', 26, 'PRS>VIB', 'VIBRATO', 'c', -50, 50, 0, 22),
  // FX
  K('k11', 11, 'EFFECT', 'FX', 'c', 1, 32, 1, 11, 0, 5),
  // CTRL
  K('k18', 18, 'BEND', 'CTRL', 'c', 0, 12, 2, 15, 0, 4),
  K('k19', 19, 'WHEEL', 'CTRL', 'c', 0, 2, 0, 15, 4, 2, list(['VIB', 'LFO', 'DCF'])),
  K('k21', 21, 'WHL DEP', 'CTRL', 'c', -50, 50, 10, 17),
  K('k33', 33, 'PRS>FRQ', 'CTRL', 'c', -50, 50, 0, 29),
  K('k22', 22, 'AB TIME', 'CTRL', 'c', 0, 100, 0, 18),
  K('k23', 23, 'AB DEP', 'CTRL', 'c', -50, 50, 0, 19),
  K('k24', 24, 'AB KS>T', 'CTRL', 'c', -50, 50, 0, 20),
  K('k25', 25, 'AB VL>D', 'CTRL', 'c', -50, 50, 0, 21),
];
// Only source 1 sounds in the init tone.
PARAMS.find(p => p.key === 'k44')!.slotDefs = [75, 0, 0, 0];

const SINGLE_LEN = 131;

// Byte index of a param in the single data for a slot (source 0–3 / pair 0–1).
const byteOf = (p: K4Param, slot: number) => p.off + (p.kind === 'c' ? 0 : slot);

function readField(s: ArrayLike<number>, p: K4Param, slot: number): number {
  if (p.key === 'k36') return ((s[30 + 4 + slot] & 1) << 7 | (s[38 + slot] & 0x7f)) + 1;   // s34+slot bit0, s38+slot
  const raw = (s[byteOf(p, slot)] >> p.shift) & ((1 << p.width) - 1);
  return Math.max(p.min!, Math.min(p.max, raw + p.min!));
}

function writeField(s: number[], p: K4Param, slot: number, v: number): void {
  const raw = Math.round(v) - p.min!;
  if (p.key === 'k36') {
    s[34 + slot] = (s[34 + slot] & ~1) | ((raw >> 7) & 1);
    s[38 + slot] = raw & 0x7f;
    return;
  }
  const i = byteOf(p, slot);
  const mask = ((1 << p.width) - 1) << p.shift;
  s[i] = ((s[i] & ~mask) | ((raw << p.shift) & mask)) & 0x7f;
}

const checksum = (s: ArrayLike<number>) => {
  let sum = 0xa5;
  for (let i = 0; i < 130; i++) sum += s[i];
  return sum & 0x7f;
};

const GROUP_BYTE: Record<string, number> = { I: 0x00, E: 0x02 };
const pcOf = (bank: number, number: number) => (bank - 1) * 16 + (number - 1);

export const k4: SynthProfile = {
  id: 'k4',
  name: 'Kawai K4 / K4r',
  tab: 'K4',
  params: PARAMS,
  layers: ['S1', 'S2', 'S3', 'S4'],
  layerLabel: 'SOURCE',
  defaultPinned: ['k55', 'k56', 'k61', 'k63', 'k66', 'k45', 'k48', 'k29', 'k31'],
  defaultLocks: ['CTRL', 'FX'],
  notes: 'Synth: RCV EXCL = ON. Faders sync by requesting the stored single after a program change (needs MIDI IN). Filter = DCF pair (S1/S2, S3/S4).',

  programs: {
    groups: [{ id: 'I', label: 'INTERNAL' }, { id: 'E', label: 'CARD' }],
    banks: 4, numbers: 16, bankLabel: 'BANK', numberLabel: 'NUMBER',
    bankNames: ['A', 'B', 'C', 'D'],
    format: (g, b, n) => `${g}-${'ABCD'[b - 1]}${n}`,
    // Select int/ext, then Program Change 0–63 = A-1..D-16.
    messages: (g, b, n, ch) => {
      const c = (ch - 1) & 15;
      return [[0xf0, 0x40, c, 0x30, 0x00, 0x04, GROUP_BYTE[g] ?? 0, 0xf7], [0xc0 | c, pcOf(b, n)]];
    },
    fromProgram: pc => (pc < 64 ? { group: 'I', bank: Math.floor(pc / 16) + 1, number: (pc % 16) + 1 } : null),
  },

  encode(p, value, slot, channel) {
    const kp = p as K4Param;
    const raw = Math.round(value) - (p.min ?? 0);
    const ss = kp.kind === 's' ? slot : kp.kind === 'f' ? slot * 2 : 0;
    return [[0xf0, 0x40, (channel - 1) & 15, 0x10, 0x00, 0x04, p.num, (ss << 1) | ((raw >> 7) & 1), raw & 0x7f, 0xf7]];
  },

  dumpRequest(inst: SynthInstance) {
    return [0xf0, 0x40, (inst.channel - 1) & 15, 0x00, 0x00, 0x04,
      GROUP_BYTE[inst.group] ?? 0, pcOf(inst.bank, inst.number), 0xf7];
  },

  parse(d: Uint8Array, channel: number, ctx: VoiceCtx): Incoming | null {
    // One-single dump (reply to our request or MIDI DUMP from the panel).
    if (d[0] !== 0xf0 || d[1] !== 0x40 || (d[2] & 15) !== channel - 1) return null;
    if (d[3] !== 0x20 || d[4] !== 0x00 || d[5] !== 0x04 || d[7] >= 64) return null;
    if (d.length < 8 + SINGLE_LEN) return null;
    const s = d.subarray(8, 8 + SINGLE_LEN);
    ctx.base = new Uint8Array(s);
    const values: Record<string, number> = {};
    for (const slot of slots(k4)) values[slot.sk] = readField(s, slot.p as K4Param, slot.layer);
    const name = String.fromCharCode(...Array.from(s.subarray(0, 10), c => (c >= 32 && c < 127 ? c : 32))).trimEnd();
    return { type: 'tone', values, name };
  },

  // Whole single into the edit buffer (not stored). Starts from the last
  // dump received so unmodelled bits (source mutes) are kept; otherwise
  // all sources unmuted (bits 0 — Edisyn's reading of the disputed polarity).
  toneDump(values, inst: SynthInstance, ctx: VoiceCtx) {
    const s = ctx.base ? Array.from(ctx.base) : new Array<number>(SINGLE_LEN).fill(0);
    const name = (inst.toneName || 'KNOBSODY').padEnd(10).slice(0, 10);
    for (let i = 0; i < 10; i++) {
      const c = name.charCodeAt(i);
      s[i] = c >= 32 && c < 127 ? c : 32;
    }
    for (const slot of slots(k4)) {
      const v = values[slot.sk];
      if (v !== undefined) writeField(s, slot.p as K4Param, slot.layer, v);
    }
    s[130] = checksum(s);
    return [0xf0, 0x40, (inst.channel - 1) & 15, 0x23, 0x00, 0x04, 0x00, 0x00, ...s.slice(0, SINGLE_LEN), 0xf7];
  },

  // Audible random tones: source 1 loud, filter 1 reasonably open, coarse
  // tuning mostly near unison, moderate attack times.
  guard(v, free) {
    const r = (lo: number, hi: number) => lo + Math.floor(Math.random() * (hi - lo + 1));
    const set = (k: string, lo: number, hi: number) => { if (free(k)) v[k] = r(lo, hi); };
    set('k44@0', 60, 100);
    set('k55@0', 35, 100);
    set('k10', 70, 90);
    for (let i = 0; i < 4; i++) {
      if (free(`k37@${i}`) && Math.random() < 0.7) v[`k37@${i}`] = [0, 0, 12, -12, 7][r(0, 4)];
      set(`k45@${i}`, 0, 40);
      if (free(`k38@${i}`)) v[`k38@${i}`] = 1;      // key tracking on, or it plays one pitch
    }
  },
};

