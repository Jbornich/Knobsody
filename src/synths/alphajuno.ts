// Roland Alpha Juno 1/2 (and MKS-50 tone section).
// Tone parameters are SysEx "Individual Parameter" (IPR) messages:
//   F0 41 36 0n 23 20 01 pp vv F7   (n = MIDI channel 0–15)
// The synth needs MIDI EXCL on. It transmits its whole tone (APR) when a tone
// is selected on its own panel:
//   F0 41 35 0n 23 20 01 <36 params in IPR order> <up to 10 name chars> F7
import type { ParamDef, SynthProfile, Incoming, VoiceCtx } from './types';
import { gridProgram, gridFromProgram } from './common';

const ENV_MODE = (v: number) => String(v + 1);
const RANGE = (v: number) => ["4'", "8'", "16'", "32'"][v] ?? String(v);
const ONOFF = (v: number) => (v ? 'ON' : 'OFF');

const P = (key: string, num: number, label: string, section: string, max: number, def: number,
  format?: (v: number) => string): ParamDef => ({ key, num, label, section, max, def, format });

// Keys are kept from the first version ("p" + IPR number) so saved setups load.
const PARAMS: ParamDef[] = [
  // OSC (DCO)
  P('p6', 6, 'RANGE', 'OSC', 3, 1, RANGE),
  P('p3', 3, 'PULSE', 'OSC', 3, 0),
  P('p4', 4, 'SAW', 'OSC', 5, 1),
  P('p5', 5, 'SUB', 'OSC', 5, 0),
  P('p7', 7, 'SUB LVL', 'OSC', 3, 0),
  P('p8', 8, 'NOISE', 'OSC', 3, 0),
  P('p0', 0, 'ENV MD', 'OSC', 3, 0, ENV_MODE),
  P('p11', 11, 'LFO', 'OSC', 127, 0),
  P('p12', 12, 'ENV', 'OSC', 127, 0),
  P('p13', 13, 'AFTER', 'OSC', 127, 0),
  P('p14', 14, 'PW/PWM', 'OSC', 127, 0),
  P('p15', 15, 'PWM RT', 'OSC', 127, 0),
  // FILTER (HPF + VCF)
  P('p9', 9, 'HPF', 'FILTER', 3, 0),
  P('p16', 16, 'CUTOFF', 'FILTER', 127, 80),
  P('p17', 17, 'RES', 'FILTER', 127, 20),
  P('p1', 1, 'ENV MD', 'FILTER', 3, 0, ENV_MODE),
  P('p19', 19, 'ENV', 'FILTER', 127, 40),
  P('p18', 18, 'LFO', 'FILTER', 127, 0),
  P('p20', 20, 'KEY', 'FILTER', 127, 0),
  P('p21', 21, 'AFTER', 'FILTER', 127, 0),
  // AMP (VCA)
  P('p2', 2, 'ENV MD', 'AMP', 3, 0, ENV_MODE),
  P('p22', 22, 'LEVEL', 'AMP', 127, 100),
  P('p23', 23, 'AFTER', 'AMP', 127, 0),
  // ENV
  P('p26', 26, 'T1', 'ENV', 127, 0),
  P('p27', 27, 'L1', 'ENV', 127, 127),
  P('p28', 28, 'T2', 'ENV', 127, 50),
  P('p29', 29, 'L2', 'ENV', 127, 90),
  P('p30', 30, 'T3', 'ENV', 127, 50),
  P('p31', 31, 'L3', 'ENV', 127, 80),
  P('p32', 32, 'T4', 'ENV', 127, 30),
  P('p33', 33, 'KEY', 'ENV', 127, 0),
  // LFO
  P('p24', 24, 'RATE', 'LFO', 127, 60),
  P('p25', 25, 'DELAY', 'LFO', 127, 0),
  // FX (chorus)
  P('p10', 10, 'CHORUS', 'FX', 1, 0, ONOFF),
  P('p34', 34, 'RATE', 'FX', 127, 40),
  // CTRL
  P('p35', 35, 'BEND', 'CTRL', 12, 2),
  { key: 'cc1', num: 1, label: 'MOD', section: 'CTRL', max: 127, def: 0, cc: true },
  { key: 'cc5', num: 5, label: 'PORTA', section: 'CTRL', max: 127, def: 0, cc: true },
  { key: 'cc65', num: 65, label: 'PORT SW', section: 'CTRL', max: 1, def: 0, cc: true, ccScale: 127, format: ONOFF },
  { key: 'cc7', num: 7, label: 'VOLUME', section: 'CTRL', max: 127, def: 100, cc: true },
];

const BY_NUM = new Map(PARAMS.filter(p => !p.cc).map(p => [p.num, p]));

// Tone-name character set of the MKS-50 / Alpha Juno family (6-bit codes).
const NAME_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 -';
export function decodeToneName(bytes: ArrayLike<number>): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += NAME_CHARS[bytes[i]] ?? '?';
  return s.trimEnd();
}

// Verified on hardware: PC 0–63 = MEMORY M-11..M-88, 64–127 = PRESET P-11..P-88
// (as the synth's display shows them).
const GROUPS = ['M', 'P'];

export const alphaJuno: SynthProfile = {
  id: 'alphajuno',
  name: 'Roland Alpha Juno',
  tab: 'JUNO',
  params: PARAMS,
  layers: null,
  defaultPinned: ['p16', 'p17', 'p19', 'p18', 'p24', 'p26', 'p32', 'p34', 'cc1', 'cc5'],
  defaultLocks: ['CTRL'],
  notes: 'Synth: MIDI EXCL = ON. Selecting a tone on the synth syncs the faders (needs MIDI IN).',

  programs: {
    groups: [{ id: 'M', label: 'MEMORY' }, { id: 'P', label: 'PRESET' }],
    banks: 8, numbers: 8, bankLabel: 'BANK', numberLabel: 'NUMBER',
    format: (g, b, n) => `${g}-${b}${n}`,
    messages: (g, b, n, ch) => [[0xc0 | ((ch - 1) & 15), gridProgram(g, b, n, GROUPS, 8, 8)]],
    fromProgram: pc => gridFromProgram(pc, GROUPS, 8, 8),
  },

  encode(p, value, _layer, channel) {
    const ch = (channel - 1) & 0x0f;
    const v = Math.max(0, Math.min(p.max, Math.round(value)));
    if (p.cc) return [[0xb0 | ch, p.num, Math.min(127, v * (p.ccScale ?? 1))]];
    return [[0xf0, 0x41, 0x36, ch, 0x23, 0x20, 0x01, p.num & 0x7f, v & 0x7f, 0xf7]];
  },

  parse(d: Uint8Array, channel: number, _ctx: VoiceCtx): Incoming | null {
    if (d[0] !== 0xf0) return null;
    if (d.length < 10 || d[1] !== 0x41 || d[4] !== 0x23 || d[5] !== 0x20 || d[6] !== 0x01) return null;
    if ((d[3] & 0x0f) !== channel - 1) return null;
    const end = d[d.length - 1] === 0xf7 ? d.length - 1 : d.length;
    if (d[2] === 0x36) {
      const p = BY_NUM.get(d[7]);
      return p ? { type: 'param', sk: p.key, value: Math.min(p.max, d[8]) } : null;
    }
    if (d[2] === 0x35 && end - 7 >= 36) {
      const values: Record<string, number> = {};
      for (let n = 0; n < 36; n++) {
        const p = BY_NUM.get(n);
        if (p) values[p.key] = Math.min(p.max, d[7 + n]);
      }
      return { type: 'tone', values, name: decodeToneName(d.subarray(43, Math.min(end, 53))) };
    }
    return null;
  },

  // Audible random tones: VCA/filter open enough, rising envelope, a waveform on.
  guard(v, free) {
    const r = (lo: number, hi: number) => lo + Math.floor(Math.random() * (hi - lo + 1));
    const set = (k: string, lo: number, hi: number) => { if (free(k)) v[k] = r(lo, hi); };
    set('p22', 90, 127);
    set('p16', 30, 127);
    set('p27', 70, 127);
    set('p6', 1, 2);
    set('p11', 0, 25);
    set('p12', 0, 30);
    if (free('p8') && Math.random() < 0.7) v.p8 = 0;
    if (free('p4') && v.p3 + v.p4 + v.p5 === 0) v.p4 = r(1, 5);
  },
};
