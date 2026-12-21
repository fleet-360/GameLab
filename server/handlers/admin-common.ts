/**
 * Helpers the admin handlers share: error results, zod issues as field problems, path ids, and
 * the SQL that turns a JSON parameter into a text array (parameters are scalars, CLAUDE.md).
 */
import { z } from 'zod';
import { VALIDATION_TEXT } from '../../src/engine/index.js';
import type { FieldProblem } from '../../src/lib/api-types.js';
import { errorBody, type ErrorCode } from '../errors.js';
import type { HandlerResult, RequestInput } from './types.js';

export function failure(status: number, code: ErrorCode, extra: Record<string, unknown> = {}): HandlerResult {
  return { status, body: { ...errorBody(code), ...extra } };
}

/** 400 invalid_input with every failing field, for the editor to show next to each one. */
export function invalid(fields: readonly FieldProblem[]): HandlerResult {
  return failure(400, 'invalid_input', { fields });
}

/** A zod issue as a field problem. An unknown key is reported on its own field. */
export function zodProblems(error: z.ZodError): FieldProblem[] {
  return error.issues.flatMap((issue): FieldProblem[] => {
    const field = issue.path.map(String).join('.');
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => ({
        field: field === '' ? key : `${field}.${key}`,
        code: 'unknown_field',
        message: VALIDATION_TEXT.invalid,
      }));
    }
    return [{ field, code: issue.code, message: issue.message }];
  });
}

/**
 * Parses a body with a zod schema. An issue without its own Hebrew message gets the generic one,
 * so no English text reaches the screens.
 */
export function parseBody<T>(
  schema: z.ZodType<T>,
  body: unknown,
): { ok: true; data: T } | { ok: false; result: HandlerResult } {
  const parsed = schema.safeParse(body, { error: () => VALIDATION_TEXT.invalid });
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, result: invalid(zodProblems(parsed.error)) };
}

/** Any 8-4-4-4-12 hexadecimal id, as Postgres reads a uuid. */
export const idSchema = z.guid().transform((id) => id.toLowerCase());

/** The :id path parameter as a uuid, or null: the route answers 400 rather than let Postgres refuse the cast. */
export function pathId(input: RequestInput): string | null {
  const parsed = idSchema.safeParse(input.params.id);
  return parsed.success ? parsed.data : null;
}

export const BAD_ID: HandlerResult = failure(400, 'bad_request');

/** POST routes with no fields still send a JSON object, or nothing. */
export const emptyBody = z.union([z.undefined(), z.strictObject({})]);

/**
 * SQL for a text[] built from a JSON array parameter, in its order. Works the same on Neon and
 * PGlite, which have no shared way to send an array parameter.
 */
export function textArray(param: string): string {
  return `ARRAY(SELECT t.v FROM jsonb_array_elements_text(${param}) WITH ORDINALITY AS t(v, n) ORDER BY t.n)`;
}

/** Dates in responses are ISO 8601 text in UTC. */
export function iso(value: Date): string;
export function iso(value: Date | null): string | null;
export function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}
