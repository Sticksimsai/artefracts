/** Base units (6 dp) to a display string. USDC and USDG share this scale. */
export function usd(base: bigint | number): string {
  const n = typeof base === 'bigint' ? base : BigInt(Math.round(base));
  const whole = n / 1_000_000n;
  const frac = (n % 1_000_000n).toString().padStart(6, '0').slice(0, 2);
  return `${whole}.${frac}`;
}

/** Display dollars to base units. `25` -> `25000000n`. */
export function toBase(dollars: number): bigint {
  return BigInt(Math.round(dollars * 1_000_000));
}
