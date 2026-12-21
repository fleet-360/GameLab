/**
 * Exact decimal arithmetic for points and money. Postgres numeric values arrive as decimal strings,
 * and binary floating point would round 1.005 × 1 down to 1.00; here every product is exact and
 * only the final rounding to agorot loses digits (Q31).
 */

/** A decimal number: units / 10^scale. */
interface Decimal {
  units: bigint;
  scale: number;
}

const PLAIN_DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * The plain decimal text of a number ("3", "-1.25"). Throws for NaN, infinities and numbers whose
 * shortest form needs an exponent; validated games never contain them (Q28).
 */
export function decimalText(value: number): string {
  const text = String(value);
  if (!Number.isFinite(value) || !PLAIN_DECIMAL.test(text)) {
    throw new RangeError(`${text} has no plain decimal form`);
  }
  return text;
}

function parse(value: string | number): Decimal {
  const text = typeof value === 'number' ? decimalText(value) : value.trim();
  const match = PLAIN_DECIMAL.exec(text);
  if (match === null) throw new RangeError(`not a decimal number: ${JSON.stringify(value)}`);
  const [, sign = '', whole = '', fraction = ''] = match;
  const units = BigInt(whole + fraction);
  return { units: sign === '-' ? -units : units, scale: fraction.length };
}

/** The exact sum of decimal values, as plain decimal text ("0.3" for 0.1 and 0.2). */
export function sumDecimals(values: ReadonlyArray<string | number>): string {
  const parts = values.map(parse);
  const scale = Math.max(0, ...parts.map((part) => part.scale));
  const units = parts.reduce((total, part) => total + part.units * 10n ** BigInt(scale - part.scale), 0n);
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = scale === 0 ? '' : `.${digits.slice(digits.length - scale)}`;
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

/** Agorot (hundredths) of value, rounded half away from zero. */
function toHundredths({ units, scale }: Decimal): bigint {
  if (scale <= 2) return units * 10n ** BigInt(2 - scale);
  const divisor = 10n ** BigInt(scale - 2);
  const magnitude = units < 0n ? -units : units;
  let rounded = magnitude / divisor;
  if ((magnitude % divisor) * 2n >= divisor) rounded += 1n;
  return units < 0n ? -rounded : rounded;
}

/** Hundredths as text with exactly two decimals, like numeric(10, 2): 125n -> "1.25", 0n -> "0.00". */
export function formatHundredths(hundredths: bigint): string {
  const negative = hundredths < 0n;
  const digits = (negative ? -hundredths : hundredths).toString().padStart(3, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/**
 * What a player is paid for these points (rule 11, Q13): points × conversion, rounded half away
 * from zero to 2 decimals, never below 0. In hundredths of a shekel.
 */
export function paymentHundredths(points: string | number, conversion: string | number): bigint {
  const a = parse(points);
  const b = parse(conversion);
  const hundredths = toHundredths({ units: a.units * b.units, scale: a.scale + b.scale });
  return hundredths > 0n ? hundredths : 0n;
}

/** paymentHundredths as text with two decimals, the form payment_amount takes. */
export function paymentAmount(points: string | number, conversion: string | number): string {
  return formatHundredths(paymentHundredths(points, conversion));
}

/** Whether text is a plain decimal (no sign, no exponent) with at most `decimals` decimal places. */
export function isPlainDecimal(text: string, decimals: number, allowNegative = false): boolean {
  const match = PLAIN_DECIMAL.exec(text);
  if (match === null) return false;
  if (match[1] === '-' && !allowNegative) return false;
  return (match[3] ?? '').length <= decimals;
}
