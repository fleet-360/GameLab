/** Draws from the injected random source, which must return a number in [0, 1). */
import type { Rng } from './types.js';

/** One draw. A source that returns anything outside [0, 1) is a bug in the caller: it throws. */
export function draw(rng: Rng): number {
  const value = rng();
  if (!(value >= 0 && value < 1)) throw new RangeError(`the random source returned ${String(value)}, outside [0, 1)`);
  return value;
}

/** A uniform index into a list of this length (at least 1). */
export function drawIndex(rng: Rng, length: number): number {
  if (!Number.isInteger(length) || length < 1) throw new RangeError(`cannot draw from ${length} items`);
  return Math.floor(draw(rng) * length);
}
