// Balanced double-entry journal validation.
//
// A journal entry is valid only when every currency inside the entry
// balances exactly: total debits equal total credits, with at least one
// debit line and one credit line per currency. Line amounts must be
// positive Money values. Validation returns a frozen copy; callers keep
// the original input untouched.

import { createMoney, type CurrencyCode, type Money } from "./money.ts";

export type PostingSide = "debit" | "credit";

export interface PostingLineInput {
  readonly accountId: string;
  readonly side: PostingSide;
  readonly amount: Money;
}

export interface JournalEntryInput {
  readonly id: string;
  readonly transactionDate: string;
  readonly settledDate?: string;
  readonly memo?: string;
  readonly lines: readonly PostingLineInput[];
}

export interface JournalEntry {
  readonly id: string;
  readonly transactionDate: string;
  readonly settledDate?: string | undefined;
  readonly memo?: string | undefined;
  readonly lines: readonly PostingLineInput[];
}

export interface CurrencyTotal {
  readonly currency: CurrencyCode;
  readonly debitTotal: Money;
  readonly creditTotal: Money;
}

export type JournalErrorCode =
  | "EMPTY_ID"
  | "EMPTY_LINES"
  | "TOO_FEW_LINES"
  | "EMPTY_ACCOUNT"
  | "INVALID_SIDE"
  | "NON_POSITIVE_AMOUNT"
  | "INVALID_TRANSACTION_DATE"
  | "INVALID_SETTLED_DATE"
  | "SETTLED_BEFORE_TRANSACTION"
  | "OVERFLOW"
  | "MISSING_DEBIT"
  | "MISSING_CREDIT"
  | "UNBALANCED";

export class JournalError extends Error {
  readonly code: JournalErrorCode;

  constructor(code: JournalErrorCode, message: string) {
    super(message);
    this.name = "JournalError";
    this.code = code;
  }
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_PATTERN.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function trimmedNonEmpty(value: string): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

interface CurrencyAccumulator {
  debitCents: number;
  creditCents: number;
}

function addCents(total: number, next: number): number {
  const result = total + next;
  if (!Number.isSafeInteger(result)) {
    throw new JournalError("OVERFLOW", "Journal totals overflowed the safe-integer range.");
  }
  return result;
}

export function journalTotals(entry: JournalEntryInput): readonly CurrencyTotal[] {
  const byCurrency = new Map<string, CurrencyAccumulator>();
  for (const line of entry.lines) {
    const currency = line.amount.currency;
    let bucket = byCurrency.get(currency);
    if (bucket === undefined) {
      bucket = { debitCents: 0, creditCents: 0 };
      byCurrency.set(currency, bucket);
    }
    if (line.side === "debit") {
      bucket.debitCents = addCents(bucket.debitCents, line.amount.cents);
    } else if (line.side === "credit") {
      bucket.creditCents = addCents(bucket.creditCents, line.amount.cents);
    }
  }
  const totals: CurrencyTotal[] = [];
  for (const currency of [...byCurrency.keys()].sort()) {
    const bucket = byCurrency.get(currency);
    if (bucket === undefined) continue;
    totals.push({
      currency: currency as CurrencyCode,
      debitTotal: createMoney(bucket.debitCents, currency),
      creditTotal: createMoney(bucket.creditCents, currency),
    });
  }
  return totals;
}

function lineCountsByCurrency(
  entry: JournalEntryInput,
): ReadonlyMap<string, { debitLines: number; creditLines: number }> {
  const counts = new Map<string, { debitLines: number; creditLines: number }>();
  for (const line of entry.lines) {
    const currency = line.amount.currency;
    let bucket = counts.get(currency);
    if (bucket === undefined) {
      bucket = { debitLines: 0, creditLines: 0 };
      counts.set(currency, bucket);
    }
    if (line.side === "debit") bucket.debitLines += 1;
    else if (line.side === "credit") bucket.creditLines += 1;
  }
  return counts;
}

export function validateJournalEntry(input: JournalEntryInput): JournalEntry {
  const id = trimmedNonEmpty(input.id);
  if (id === null) {
    throw new JournalError("EMPTY_ID", "Journal entry id must be a non-empty string.");
  }
  if (typeof input.transactionDate !== "string" || !isValidIsoDate(input.transactionDate)) {
    throw new JournalError(
      "INVALID_TRANSACTION_DATE",
      `transactionDate must be a valid YYYY-MM-DD date, got ${JSON.stringify(input.transactionDate)}.`,
    );
  }
  let settledDate: string | undefined;
  if (input.settledDate !== undefined) {
    if (typeof input.settledDate !== "string" || !isValidIsoDate(input.settledDate)) {
      throw new JournalError(
        "INVALID_SETTLED_DATE",
        `settledDate must be a valid YYYY-MM-DD date, got ${JSON.stringify(input.settledDate)}.`,
      );
    }
    if (input.settledDate < input.transactionDate) {
      throw new JournalError(
        "SETTLED_BEFORE_TRANSACTION",
        `settledDate ${input.settledDate} precedes transactionDate ${input.transactionDate}.`,
      );
    }
    settledDate = input.settledDate;
  }
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new JournalError("EMPTY_LINES", "Journal entry must contain at least two lines.");
  }
  if (input.lines.length < 2) {
    throw new JournalError("TOO_FEW_LINES", "Journal entry must contain at least two lines.");
  }

  const lines: PostingLineInput[] = input.lines.map((line) => {
    const accountId = trimmedNonEmpty(line.accountId);
    if (accountId === null) {
      throw new JournalError("EMPTY_ACCOUNT", "Posting line accountId must be non-empty.");
    }
    if (line.side !== "debit" && line.side !== "credit") {
      throw new JournalError(
        "INVALID_SIDE",
        `Posting line side must be "debit" or "credit", got ${JSON.stringify(line.side)}.`,
      );
    }
    if (!Number.isSafeInteger(line.amount.cents) || line.amount.cents <= 0) {
      throw new JournalError(
        "NON_POSITIVE_AMOUNT",
        "Posting line amount must be a positive integer-cent Money value.",
      );
    }
    return Object.freeze({
      accountId,
      side: line.side,
      amount: line.amount,
    });
  });

  const totals = journalTotals({ ...input, lines });
  const counts = lineCountsByCurrency({ ...input, lines });
  for (const total of totals) {
    const bucket = counts.get(total.currency);
    if (bucket === undefined || bucket.debitLines === 0) {
      throw new JournalError(
        "MISSING_DEBIT",
        `Journal entry has no debit line in ${total.currency}.`,
      );
    }
    if (bucket.creditLines === 0) {
      throw new JournalError(
        "MISSING_CREDIT",
        `Journal entry has no credit line in ${total.currency}.`,
      );
    }
    if (total.debitTotal.cents !== total.creditTotal.cents) {
      throw new JournalError(
        "UNBALANCED",
        `Journal entry is unbalanced in ${total.currency}: debits ${total.debitTotal.cents} != credits ${total.creditTotal.cents}.`,
      );
    }
  }

  const entry: JournalEntry = Object.freeze({
    id,
    transactionDate: input.transactionDate,
    settledDate,
    memo: input.memo,
    lines: Object.freeze(lines),
  });
  return entry;
}
