// Integer minor-unit money for the double-entry core.
//
// Amounts are integer cents (or the minor unit of the named currency).
// Floating-point major-unit values never enter the ledger: construction
// accepts only safe-integer cent counts, and arithmetic rejects results
// that leave the safe-integer range.

export type CurrencyCode = string & { readonly __currencyCodeBrand: unique symbol };

export interface Money {
  readonly cents: number;
  readonly currency: CurrencyCode;
}

export type MoneyErrorCode =
  | "INVALID_CENTS"
  | "INVALID_CURRENCY"
  | "CURRENCY_MISMATCH"
  | "OVERFLOW";

export class MoneyError extends Error {
  readonly code: MoneyErrorCode;

  constructor(code: MoneyErrorCode, message: string) {
    super(message);
    this.name = "MoneyError";
    this.code = code;
  }
}

const CURRENCY_PATTERN = /^[A-Z]{3}$/;

function normalizeCurrency(currency: string): CurrencyCode {
  if (typeof currency !== "string") {
    throw new MoneyError("INVALID_CURRENCY", "Currency must be a three-letter code string.");
  }
  const normalized = currency.trim().toUpperCase();
  if (!CURRENCY_PATTERN.test(normalized)) {
    throw new MoneyError(
      "INVALID_CURRENCY",
      `Currency must be a three-letter code, got ${JSON.stringify(currency)}.`,
    );
  }
  return normalized as CurrencyCode;
}

function assertCents(cents: number): number {
  if (typeof cents !== "number" || !Number.isSafeInteger(cents)) {
    throw new MoneyError(
      "INVALID_CENTS",
      `Cents must be a safe integer, got ${String(cents)}.`,
    );
  }
  // Normalize negative zero so equality and serialization stay canonical.
  return cents === 0 ? 0 : cents;
}

function assertSafeResult(cents: number): number {
  if (!Number.isSafeInteger(cents)) {
    throw new MoneyError("OVERFLOW", "Money arithmetic overflowed the safe-integer range.");
  }
  return cents === 0 ? 0 : cents;
}

function assertSameCurrency(left: Money, right: Money): void {
  if (left.currency !== right.currency) {
    throw new MoneyError(
      "CURRENCY_MISMATCH",
      `Cannot combine ${left.currency} with ${right.currency}.`,
    );
  }
}

export function createMoney(cents: number, currency: string): Money {
  const money: Money = {
    cents: assertCents(cents),
    currency: normalizeCurrency(currency),
  };
  return Object.freeze(money);
}

export function zeroMoney(currency: string): Money {
  return createMoney(0, currency);
}

export function isZeroMoney(money: Money): boolean {
  return money.cents === 0;
}

export function isPositiveMoney(money: Money): boolean {
  return money.cents > 0;
}

export function isNegativeMoney(money: Money): boolean {
  return money.cents < 0;
}

export function moneyEquals(left: Money, right: Money): boolean {
  return left.currency === right.currency && left.cents === right.cents;
}

export function compareMoney(left: Money, right: Money): -1 | 0 | 1 {
  assertSameCurrency(left, right);
  if (left.cents < right.cents) return -1;
  if (left.cents > right.cents) return 1;
  return 0;
}

export function addMoney(left: Money, right: Money): Money {
  assertSameCurrency(left, right);
  return createMoney(assertSafeResult(left.cents + right.cents), left.currency);
}

export function subtractMoney(left: Money, right: Money): Money {
  assertSameCurrency(left, right);
  return createMoney(assertSafeResult(left.cents - right.cents), left.currency);
}

export function negateMoney(money: Money): Money {
  return createMoney(assertSafeResult(-money.cents), money.currency);
}

export function sumMoney(values: readonly Money[], currency: string): Money {
  const target = normalizeCurrency(currency);
  let total = 0;
  for (const value of values) {
    if (value.currency !== target) {
      throw new MoneyError(
        "CURRENCY_MISMATCH",
        `Cannot sum ${value.currency} into a ${target} total.`,
      );
    }
    total = assertSafeResult(total + value.cents);
  }
  return createMoney(total, target);
}
