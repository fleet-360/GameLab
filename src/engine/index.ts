/** The game engine: pure functions, no I/O, no clock, no Math.random (CLAUDE.md, "Engineering rules"). */
export * from './constants.js';
export { formatHundredths, paymentAmount, paymentHundredths } from './decimal.js';
export * from './game.js';
export * from './interaction.js';
export * from './matching.js';
export * from './participant.js';
export * from './payment.js';
export { type InteractionState, MUTABLE_COLUMNS, otherRole, TIMEOUT_EVENTS } from './state.js';
export type * from './types.js';
export * from './validation.js';
export * from './view.js';
