import type { SynthProfile } from './types';
import { alphaJuno } from './alphajuno';
import { k4 } from './k4';
import { microKorg } from './microkorg';

// All synths the programmer can control. New profiles register here.
export const PROFILES: SynthProfile[] = [alphaJuno, microKorg, k4];
export const PROFILE_BY_ID = new Map(PROFILES.map(p => [p.id, p]));

export function profileOf(id: string): SynthProfile {
  return PROFILE_BY_ID.get(id) ?? alphaJuno;
}
