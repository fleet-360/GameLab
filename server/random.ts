/**
 * The random source the pipeline injects into handlers that draw (matching, and the game in
 * stage 4). The engine never calls Math.random (CLAUDE.md); tests pass a seeded source instead.
 */
import type { Rng } from '../src/engine/index.js';

const words = new Uint32Array(2);

/** A uniform number in [0, 1) with 53 random bits, from the operating system's generator. */
export const cryptoRng: Rng = () => {
  globalThis.crypto.getRandomValues(words);
  const high = words[0] ?? 0;
  const low = words[1] ?? 0;
  return (high * 2 ** 21 + (low >>> 11)) / 2 ** 53;
};
