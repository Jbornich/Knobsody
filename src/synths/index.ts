import type { SynthProfile } from './types';
import { alphaJuno } from './alphajuno';

// All synths the programmer can control. New profiles register here.
export const PROFILES: SynthProfile[] = [alphaJuno];
export const PROFILE_BY_ID = new Map(PROFILES.map(p => [p.id, p]));

export function profileOf(id: string): SynthProfile {
  return PROFILE_BY_ID.get(id) ?? alphaJuno;
}
