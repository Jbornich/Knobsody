import type { ParamDef, Patch, SynthInstance, SynthProfile } from './types';

// Slot index of a parameter for a UI layer: unlayered = 0, layered = the
// layer, or the layer group for params shared by several layers (K4 DCF
// pairs: S1/S2 -> 0, S3/S4 -> 1).
export function slotIndex(p: ParamDef, layer: number): number {
  return p.layered ? Math.floor(layer / (p.layerDiv ?? 1)) : 0;
}

// Storage key of a parameter for a UI layer. Unlayered params use the bare
// key, so Alpha Juno setups saved before the rack existed keep working.
export function sk(p: ParamDef, layer: number): string {
  return p.layered ? `${p.key}@${slotIndex(p, layer)}` : p.key;
}

export interface Slot { sk: string; p: ParamDef; layer: number; }   // layer = slot index

// Every stored value of a profile (layered params once per slot).
export function slots(profile: SynthProfile): Slot[] {
  const out: Slot[] = [];
  const n = profile.layers?.length ?? 1;
  for (const p of profile.params) {
    if (p.layered) {
      const div = p.layerDiv ?? 1;
      for (let s = 0; s < Math.ceil(n / div); s++) out.push({ sk: `${p.key}@${s}`, p, layer: s });
    } else out.push({ sk: p.key, p, layer: 0 });
  }
  return out;
}

const slotCache = new Map<string, Map<string, Slot>>();
export function slotOf(profile: SynthProfile, storageKey: string): Slot | undefined {
  let m = slotCache.get(profile.id);
  if (!m) {
    m = new Map(slots(profile).map(s => [s.sk, s]));
    slotCache.set(profile.id, m);
  }
  return m.get(storageKey);
}

export const pmin = (p: ParamDef) => p.min ?? 0;
export const clampParam = (p: ParamDef, v: number) => Math.max(pmin(p), Math.min(p.max, Math.round(v)));

export function initValues(profile: SynthProfile): Record<string, number> {
  const v: Record<string, number> = {};
  for (const s of slots(profile)) v[s.sk] = s.p.slotDefs?.[s.layer] ?? s.p.def;
  return v;
}

export function sanitizeValues(profile: SynthProfile, data: unknown): Record<string, number> {
  const src = (typeof data === 'object' && data !== null) ? (data as Record<string, unknown>) : {};
  const out: Record<string, number> = {};
  for (const s of slots(profile)) {
    const raw = src[s.sk];
    out[s.sk] = typeof raw === 'number' && Number.isFinite(raw)
      ? clampParam(s.p, raw) : (s.p.slotDefs?.[s.layer] ?? s.p.def);
  }
  return out;
}

export function sectionsOf(profile: SynthProfile): string[] {
  return [...new Set(profile.params.map(p => p.section))];
}

export function newInstance(profile: SynthProfile): SynthInstance {
  const g = profile.programs.groups[0]?.id ?? '';
  return {
    profile: profile.id, portName: null, inPortName: null, channel: 1,
    values: initValues(profile), pinned: [...profile.defaultPinned],
    toneName: 'INIT', edited: false, group: g, bank: 1, number: 1,
    morphA: null, morphB: null, morph: 0,
    locks: [...profile.defaultLocks], layer: profile.layers ? -1 : 0,
    tones: {},
  };
}

// ── Randomize / vary / morph (generic over profiles) ─────────────────────

const rnd = (lo: number, hi: number) => lo + Math.floor(Math.random() * (hi - lo + 1));

export function randomTone(
  profile: SynthProfile, current: Record<string, number>, locks: string[],
): Record<string, number> {
  const out = { ...current };
  const free = (key: string) => {
    const s = slotOf(profile, key);
    return !!s && !s.p.cc && !locks.includes(s.p.section);
  };
  for (const s of slots(profile)) if (free(s.sk)) out[s.sk] = rnd(pmin(s.p), s.p.max);
  profile.guard?.(out, free, profile.layers?.length ?? 1);
  return out;
}

// Continuous params move up to ±amount of their range; stepped ones
// occasionally move one step.
export function varyTone(
  profile: SynthProfile, current: Record<string, number>, locks: string[], amount = 0.12,
): Record<string, number> {
  const out = { ...current };
  for (const s of slots(profile)) {
    if (s.p.cc || locks.includes(s.p.section)) continue;
    const range = s.p.max - pmin(s.p);
    const v = current[s.sk] ?? s.p.def;
    if (range > 12) {
      out[s.sk] = clampParam(s.p, v + (Math.random() * 2 - 1) * amount * range);
    } else if (Math.random() < 0.15) {
      out[s.sk] = clampParam(s.p, v + (Math.random() < 0.5 ? -1 : 1));
    }
  }
  return out;
}

// Interpolate every tone value from A to B; stepped params switch at the
// midpoint; CC performance controls and dump-only params are left alone.
export function morphTone(profile: SynthProfile, a: Patch, b: Patch, t: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of slots(profile)) {
    if (s.p.cc || s.p.dumpOnly) continue;   // only live-sendable params glide
    const va = a.values[s.sk] ?? s.p.def;
    const vb = b.values[s.sk] ?? s.p.def;
    out[s.sk] = Math.round(va + (vb - va) * t);
  }
  return out;
}

// Plain 8×8 program grid: groups × banks × numbers mapped bank-major onto
// Program Change, each group taking a block of banks*numbers programs.
export function gridProgram(
  group: string, bank: number, number: number,
  groups: string[], banks: number, numbers: number,
): number {
  const gi = Math.max(0, groups.indexOf(group));
  return gi * banks * numbers + (bank - 1) * numbers + (number - 1);
}

export function gridFromProgram(
  pc: number, groups: string[], banks: number, numbers: number,
): { group: string; bank: number; number: number } | null {
  const per = banks * numbers;
  const gi = Math.floor(pc / per);
  if (gi >= groups.length) return null;
  const i = pc % per;
  return { group: groups[gi], bank: Math.floor(i / numbers) + 1, number: (i % numbers) + 1 };
}
