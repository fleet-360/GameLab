/**
 * Result parsing shared by both drivers. Each driver keeps its own defaults (text, int2, int4,
 * bool, uuid, json and jsonb already agree) and applies these overrides on top, so Neon and
 * PGlite return the same JavaScript values for every type the schema uses, and for arrays of
 * them (PGlite builds its array parsers from the element parsers; Neon uses ARRAY_ELEMENT).
 */
import { types } from '@neondatabase/serverless';

export const OID = {
  INT8: 20,
  DATE: 1082,
  TIMESTAMP: 1114,
  TIMESTAMPTZ: 1184,
  INTERVAL: 1186,
  NUMERIC: 1700,
} as const;

/** int8 (bigint, count(*)) as a number, refusing values a number cannot hold exactly. */
export function parseInt8(text: string): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`int8 value ${text} does not fit in a JavaScript number`);
  }
  return value;
}

const asText = (text: string): string => text;

/**
 * timestamptz as a Date, with the Neon driver's own parser on both drivers. PGlite's default,
 * new Date(text), reads years before 100 as 19xx and cannot read BC dates or second offsets.
 */
const parseTimestamptz = types.getTypeParser(OID.TIMESTAMPTZ, 'text') as (text: string) => unknown;

/** Array types whose element type has an override below, mapped to that element type. */
export const ARRAY_ELEMENT: Readonly<Record<number, number>> = {
  1016: OID.INT8,
  1231: OID.NUMERIC,
  1182: OID.DATE,
  1115: OID.TIMESTAMP,
  1185: OID.TIMESTAMPTZ,
  1187: OID.INTERVAL,
};

export const PARSER_OVERRIDES: Readonly<Record<number, (text: string) => unknown>> = {
  [OID.INT8]: parseInt8,
  // Exact decimals: conversion rates, payoffs and payment amounts.
  [OID.NUMERIC]: asText,
  // Without a time zone these would be read in the function's local time; the schema uses
  // timestamptz only, so any of these is returned as written.
  [OID.DATE]: asText,
  [OID.TIMESTAMP]: asText,
  [OID.INTERVAL]: asText,
  [OID.TIMESTAMPTZ]: parseTimestamptz,
};
