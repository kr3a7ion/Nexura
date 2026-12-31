// Every amount in the database, in an API answer and in a sum is a whole number of
// kobo (₦1 = 100 kobo), so sums are exact. Naira appear only where a person types an
// amount (parseNairaInput, toKobo) or reads one (formatNaira, fromKobo).

/** A whole number of kobo. The functions below refuse anything else. */
export type Kobo = number;

/** A rate in hundredths of a percent: 7.5% is 750. */
export type BasisPoints = number;

export class MoneyError extends Error {
  override name = "MoneyError";
}

function assertWhole(value: number, label: string): void {
  // A part of a kobo means a mistake earlier on. Rounding it here would hide that mistake.
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} must be a whole number within the safe range, got ${String(value)}`);
  }
}

function assertFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) throw new MoneyError(`${label} must be a number, got ${String(value)}`);
}

/**
 * Rounds half away from zero: 7.5 to 8, and -7.5 to -8. Math.round gives -7 for the
 * second, and then a reversal would not cancel its charge exactly.
 */
function round(value: number): number {
  const rounded = value < 0 ? -Math.round(-value) : Math.round(value);
  return rounded + 0; // turns -0 into 0
}

/** Removes the tiny error floating point leaves (19.99 * 100 is 1998.9999999999998), then rounds. */
function roundDecimal(value: number): number {
  return round(Number(value.toFixed(4)));
}

export function toKobo(naira: number): Kobo {
  assertFinite(naira, "Naira");
  return roundDecimal(naira * 100);
}

/** For showing only. Never store, add up or send the result. */
export function fromKobo(kobo: Kobo): number {
  assertWhole(kobo, "Kobo");
  return kobo / 100;
}

/** 123456 becomes "₦1,234.56". Without decimals, the kobo are left off, not rounded. */
export function formatNaira(kobo: Kobo, options: { symbol?: boolean; decimals?: boolean } = {}): string {
  assertWhole(kobo, "Kobo");
  const { symbol = true, decimals = true } = options;
  const amount = Math.abs(kobo);
  const naira = Math.floor(amount / 100).toLocaleString("en-NG");
  const fraction = decimals ? `.${String(amount % 100).padStart(2, "0")}` : "";
  return `${kobo < 0 ? "-" : ""}${symbol ? "₦" : ""}${naira}${fraction}`;
}

/**
 * Reads an amount a person typed, such as "₦1,234.56". Anything unclear is refused,
 * because a wrong guess becomes a wrong charge on a guest's bill.
 */
export function parseNairaInput(input: string): Kobo {
  const text = input.replace(/[₦\s]/g, "");
  const match = /^([+-]?)(\d*|\d{1,3}(?:,\d{3})+)(?:\.(\d{0,2}))?$/.exec(text);
  const [, sign, naira = "", kobo = ""] = match ?? [];
  if (naira === "" && kobo === "") throw new MoneyError(`Not a valid amount: ${JSON.stringify(input)}`);

  const total = Number(naira.replaceAll(",", "")) * 100 + Number(kobo.padEnd(2, "0"));
  assertWhole(total, "Amount");
  return sign === "-" ? 0 - total : total;
}

export function addKobo(...amounts: Kobo[]): Kobo {
  let total = 0;
  for (const amount of amounts) {
    assertWhole(amount, "Amount");
    total += amount;
  }
  assertWhole(total, "Sum");
  return total;
}

/** May be negative: a credit or a reversal is. */
export function subKobo(a: Kobo, b: Kobo): Kobo {
  return addKobo(a, 0 - b);
}

/** For a count that is always whole, such as nights or plates. A part of one is refused. */
export function mulKobo(kobo: Kobo, count: number): Kobo {
  assertWhole(kobo, "Amount");
  assertWhole(count, "Count");
  const product = kobo * count;
  assertWhole(product, "Product");
  return product;
}

/** For stock that comes in parts, such as 2.5 kg. */
export function valueKobo(unitKobo: Kobo, quantity: number): Kobo {
  assertWhole(unitKobo, "Unit price");
  assertFinite(quantity, "Quantity");
  const value = roundDecimal(unitKobo * quantity);
  assertWhole(value, "Value");
  return value;
}

/** Applies a rate, such as a tax or a discount in percent. */
export function mulRate(kobo: Kobo, basisPoints: BasisPoints): Kobo {
  assertWhole(kobo, "Amount");
  assertWhole(basisPoints, "Basis points");
  const product = kobo * basisPoints;
  assertWhole(product, "Product");
  return round(product / 10_000);
}

/** Splits an amount into whole shares that add up to it exactly: 10001 by 3 is 3334, 3334 and 3333. */
export function splitKobo(kobo: Kobo, parts: number): Kobo[] {
  assertWhole(kobo, "Amount");
  if (!Number.isInteger(parts) || parts < 1) throw new MoneyError(`Parts must be 1 or more, got ${parts}`);
  const share = Math.trunc(kobo / parts) + 0;
  const left = kobo - share * parts;
  return Array.from({ length: parts }, (_, i) => (i < Math.abs(left) ? share + Math.sign(left) : share));
}

export function percentToBasisPoints(percent: number): BasisPoints {
  assertFinite(percent, "Percent");
  return roundDecimal(percent * 100);
}

/** For showing only. */
export function basisPointsToPercent(basisPoints: BasisPoints): number {
  assertWhole(basisPoints, "Basis points");
  return basisPoints / 100;
}
