// Deterministic payout and settlement reconciliation.
//
// Two settlement shapes share one pure function:
// - "net" mode: processor fees and refunds are netted before deposit, so
//   the expected deposit is charges minus refunds minus fees.
// - "gross" mode: the gross batch settles intact and fees debit
//   separately, so the expected deposit is charges minus refunds and the
//   fee total is reported for separate tie-out.
//
// Re-running reconcilePayout with identical input returns an identical
// result. Duplicate transaction ids keep the first occurrence, skip later
// copies when computing totals, and surface in the duplicates list.
// Status precedence is fixed: currency_mismatch, then unbalanced, then
// duplicate, then matched.

import {
  createMoney,
  subtractMoney,
  type CurrencyCode,
  type Money,
} from "./money.ts";

export type PayoutItemKind = "charge" | "refund";

export type PayoutMode = "net" | "gross";

export interface PayoutItemInput {
  readonly transactionId: string;
  readonly kind: PayoutItemKind;
  readonly gross: Money;
  readonly fee: Money;
}

export interface PayoutSettlementInput {
  readonly payoutId: string;
  readonly mode: PayoutMode;
  readonly items: readonly PayoutItemInput[];
  readonly reportedNet: Money;
  readonly expectedFees?: Money;
}

export type ReconcileStatus = "matched" | "unbalanced" | "duplicate" | "currency_mismatch";

export interface ReconcileResult {
  readonly payoutId: string;
  readonly mode: PayoutMode;
  readonly status: ReconcileStatus;
  readonly expectedNet: Money | null;
  readonly reportedNet: Money;
  readonly delta: Money | null;
  readonly feesTotal: Money;
  readonly feeDelta: Money | null;
  readonly duplicates: readonly string[];
  readonly countedItems: number;
}

export type ReconcileErrorCode =
  | "EMPTY_PAYOUT_ID"
  | "EMPTY_TRANSACTION_ID"
  | "INVALID_KIND"
  | "INVALID_MODE"
  | "NON_POSITIVE_GROSS"
  | "NEGATIVE_FEE"
  | "INVALID_MONEY"
  | "MIXED_CURRENCIES"
  | "OVERFLOW";

export class ReconcileError extends Error {
  readonly code: ReconcileErrorCode;

  constructor(code: ReconcileErrorCode, message: string) {
    super(message);
    this.name = "ReconcileError";
    this.code = code;
  }
}

function requireSafeMoney(money: Money, label: string): void {
  if (!Number.isSafeInteger(money.cents)) {
    throw new ReconcileError(
      "INVALID_MONEY",
      `${label} must carry a safe-integer cent count.`,
    );
  }
}

function addCents(total: number, next: number): number {
  const result = total + next;
  if (!Number.isSafeInteger(result)) {
    throw new ReconcileError("OVERFLOW", "Settlement totals overflowed the safe-integer range.");
  }
  return result === 0 ? 0 : result;
}

export function reconcilePayout(input: PayoutSettlementInput): ReconcileResult {
  const payoutId = typeof input.payoutId === "string" ? input.payoutId.trim() : "";
  if (payoutId.length === 0) {
    throw new ReconcileError("EMPTY_PAYOUT_ID", "payoutId must be a non-empty string.");
  }
  if (input.mode !== "net" && input.mode !== "gross") {
    throw new ReconcileError(
      "INVALID_MODE",
      `mode must be "net" or "gross", got ${JSON.stringify(input.mode)}.`,
    );
  }
  requireSafeMoney(input.reportedNet, "reportedNet");
  if (input.expectedFees !== undefined) {
    requireSafeMoney(input.expectedFees, "expectedFees");
  }

  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  const duplicateSeen = new Set<string>();
  const counted: PayoutItemInput[] = [];
  let itemCurrency: CurrencyCode | null = null;

  for (const item of input.items) {
    const transactionId =
      typeof item.transactionId === "string" ? item.transactionId.trim() : "";
    if (transactionId.length === 0) {
      throw new ReconcileError(
        "EMPTY_TRANSACTION_ID",
        "Every settlement item needs a non-empty transactionId.",
      );
    }
    if (item.kind !== "charge" && item.kind !== "refund") {
      throw new ReconcileError(
        "INVALID_KIND",
        `Item kind must be "charge" or "refund", got ${JSON.stringify(item.kind)}.`,
      );
    }
    requireSafeMoney(item.gross, "item gross");
    requireSafeMoney(item.fee, "item fee");
    if (item.gross.cents <= 0) {
      throw new ReconcileError(
        "NON_POSITIVE_GROSS",
        `Item ${transactionId} gross must be positive.`,
      );
    }
    if (item.fee.cents < 0) {
      throw new ReconcileError(
        "NEGATIVE_FEE",
        `Item ${transactionId} fee must not be negative.`,
      );
    }
    if (item.fee.currency !== item.gross.currency) {
      throw new ReconcileError(
        "MIXED_CURRENCIES",
        `Item ${transactionId} gross currency differs from its fee currency.`,
      );
    }
    if (itemCurrency === null) {
      itemCurrency = item.gross.currency;
    } else if (item.gross.currency !== itemCurrency) {
      throw new ReconcileError(
        "MIXED_CURRENCIES",
        "Every item inside one settlement must share a single currency.",
      );
    }
    if (seen.has(transactionId)) {
      if (!duplicateSeen.has(transactionId)) {
        duplicateSeen.add(transactionId);
        duplicateIds.push(transactionId);
      }
      continue;
    }
    seen.add(transactionId);
    counted.push(item);
  }

  const settlementCurrency: CurrencyCode = itemCurrency ?? input.reportedNet.currency;
  let chargeGrossCents = 0;
  let refundGrossCents = 0;
  let feesCents = 0;
  for (const item of counted) {
    feesCents = addCents(feesCents, item.fee.cents);
    if (item.kind === "charge") {
      chargeGrossCents = addCents(chargeGrossCents, item.gross.cents);
    } else {
      refundGrossCents = addCents(refundGrossCents, item.gross.cents);
    }
  }
  const feesTotal = createMoney(feesCents, settlementCurrency);
  const duplicates: readonly string[] = Object.freeze([...duplicateIds]);

  const expectedFeesMismatch =
    input.expectedFees !== undefined &&
    input.expectedFees.currency !== input.reportedNet.currency;
  const currencyMismatch =
    settlementCurrency !== input.reportedNet.currency || expectedFeesMismatch;

  if (currencyMismatch) {
    return Object.freeze({
      payoutId,
      mode: input.mode,
      status: "currency_mismatch" as ReconcileStatus,
      expectedNet: null,
      reportedNet: input.reportedNet,
      delta: null,
      feesTotal,
      feeDelta: null,
      duplicates,
      countedItems: counted.length,
    });
  }

  const grossNetCents = addCents(chargeGrossCents, -refundGrossCents);
  const expectedNetCents =
    input.mode === "net" ? addCents(grossNetCents, -feesCents) : grossNetCents;
  const expectedNet = createMoney(expectedNetCents, input.reportedNet.currency);
  const delta = subtractMoney(input.reportedNet, expectedNet);
  const feeDelta =
    input.expectedFees === undefined
      ? null
      : subtractMoney(feesTotal, input.expectedFees);

  let status: ReconcileStatus = "matched";
  if (delta.cents !== 0 || (feeDelta !== null && feeDelta.cents !== 0)) {
    status = "unbalanced";
  } else if (duplicates.length > 0) {
    status = "duplicate";
  }

  return Object.freeze({
    payoutId,
    mode: input.mode,
    status,
    expectedNet,
    reportedNet: input.reportedNet,
    delta,
    feesTotal,
    feeDelta,
    duplicates,
    countedItems: counted.length,
  });
}
