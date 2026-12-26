import assert from "node:assert/strict";
import test from "node:test";
import {
  JournalError,
  MoneyError,
  ReconcileError,
  addMoney,
  compareMoney,
  createMoney,
  isNegativeMoney,
  isPositiveMoney,
  isZeroMoney,
  journalTotals,
  moneyEquals,
  negateMoney,
  reconcilePayout,
  subtractMoney,
  sumMoney,
  validateJournalEntry,
  zeroMoney,
  type JournalEntryInput,
  type Money,
  type PayoutItemInput,
  type PayoutSettlementInput,
  type PostingLineInput,
} from "../src/ledger/index.ts";

// All amounts below are synthetic integer-cent fixtures for arithmetic
// checks. No processor, bank, or customer figures appear here.

function thrownCode(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    if (err instanceof MoneyError) return err.code;
    if (err instanceof JournalError) return err.code;
    if (err instanceof ReconcileError) return err.code;
    throw err;
  }
  throw new Error("expected the function to throw");
}

function usd(cents: number): Money {
  return createMoney(cents, "USD");
}

function eur(cents: number): Money {
  return createMoney(cents, "EUR");
}

test("createMoney stores safe-integer cents and normalizes currency casing", () => {
  const money = createMoney(12565, " usd ");
  assert.equal(money.cents, 12565);
  assert.equal(money.currency, "USD");
  assert.ok(Object.isFrozen(money));
});

test("createMoney normalizes negative zero to canonical zero", () => {
  const money = createMoney(-0, "USD");
  assert.ok(Object.is(money.cents, 0));
  assert.ok(isZeroMoney(money));
});

test("createMoney rejects non-integer and unsafe cent counts", () => {
  assert.equal(thrownCode(() => createMoney(10.5, "USD")), "INVALID_CENTS");
  assert.equal(thrownCode(() => createMoney(Number.NaN, "USD")), "INVALID_CENTS");
  assert.equal(thrownCode(() => createMoney(Number.POSITIVE_INFINITY, "USD")), "INVALID_CENTS");
  assert.equal(
    thrownCode(() => createMoney(Number.MAX_SAFE_INTEGER + 1, "USD")),
    "INVALID_CENTS",
  );
});

test("createMoney rejects malformed currency codes", () => {
  assert.equal(thrownCode(() => createMoney(100, "US")), "INVALID_CURRENCY");
  assert.equal(thrownCode(() => createMoney(100, "USDD")), "INVALID_CURRENCY");
  assert.equal(thrownCode(() => createMoney(100, "U1D")), "INVALID_CURRENCY");
  assert.equal(thrownCode(() => createMoney(100, "")), "INVALID_CURRENCY");
});

test("money arithmetic adds, subtracts, negates, and compares within one currency", () => {
  assert.equal(addMoney(usd(100), usd(250)).cents, 350);
  assert.equal(subtractMoney(usd(250), usd(100)).cents, 150);
  assert.equal(subtractMoney(usd(100), usd(250)).cents, -150);
  assert.equal(negateMoney(usd(75)).cents, -75);
  assert.equal(negateMoney(usd(-75)).cents, 75);
  assert.equal(compareMoney(usd(100), usd(250)), -1);
  assert.equal(compareMoney(usd(250), usd(100)), 1);
  assert.equal(compareMoney(usd(100), usd(100)), 0);
  assert.ok(moneyEquals(usd(100), usd(100)));
  assert.ok(!moneyEquals(usd(100), usd(101)));
  assert.ok(isPositiveMoney(usd(1)));
  assert.ok(isNegativeMoney(usd(-1)));
  assert.ok(isZeroMoney(zeroMoney("usd")));
});

test("money arithmetic rejects currency mismatches", () => {
  assert.equal(thrownCode(() => addMoney(usd(100), eur(100))), "CURRENCY_MISMATCH");
  assert.equal(thrownCode(() => subtractMoney(usd(100), eur(100))), "CURRENCY_MISMATCH");
  assert.equal(thrownCode(() => compareMoney(usd(100), eur(100))), "CURRENCY_MISMATCH");
  assert.equal(thrownCode(() => sumMoney([usd(1), eur(1)], "USD")), "CURRENCY_MISMATCH");
  // Equality across currencies is false rather than a throw.
  assert.ok(!moneyEquals(usd(100), eur(100)));
});

test("money arithmetic rejects safe-integer overflow", () => {
  assert.equal(
    thrownCode(() => addMoney(usd(Number.MAX_SAFE_INTEGER), usd(1))),
    "OVERFLOW",
  );
  assert.equal(
    thrownCode(() => subtractMoney(usd(Number.MIN_SAFE_INTEGER), usd(1))),
    "OVERFLOW",
  );
  assert.equal(
    thrownCode(() => sumMoney([usd(Number.MAX_SAFE_INTEGER), usd(1)], "USD")),
    "OVERFLOW",
  );
});

test("sumMoney totals a list and returns zero for an empty list", () => {
  const total = sumMoney([usd(100), usd(250), usd(-50)], "USD");
  assert.equal(total.cents, 300);
  assert.equal(total.currency, "USD");
  const empty = sumMoney([], "EUR");
  assert.equal(empty.cents, 0);
  assert.equal(empty.currency, "EUR");
  assert.equal(thrownCode(() => sumMoney([], "US")), "INVALID_CURRENCY");
});

function line(accountId: string, side: "debit" | "credit", amount: Money): PostingLineInput {
  return { accountId, side, amount };
}

function entryWith(lines: readonly PostingLineInput[]): JournalEntryInput {
  return {
    id: "je-fixture-1",
    transactionDate: "2026-01-15",
    settledDate: "2026-01-16",
    lines,
  };
}

test("validateJournalEntry accepts a balanced two-line entry and freezes the copy", () => {
  const input = entryWith([
    line("acct-cash", "debit", usd(10000)),
    line("acct-revenue", "credit", usd(10000)),
  ]);
  const entry = validateJournalEntry(input);
  assert.equal(entry.id, "je-fixture-1");
  assert.equal(entry.transactionDate, "2026-01-15");
  assert.equal(entry.settledDate, "2026-01-16");
  assert.equal(entry.lines.length, 2);
  assert.ok(Object.isFrozen(entry));
  assert.ok(Object.isFrozen(entry.lines));
  assert.ok(Object.isFrozen(entry.lines[0]));
  // The caller input stays untouched and unfrozen.
  assert.ok(!Object.isFrozen(input));
  assert.ok(!Object.isFrozen(input.lines));
});

test("validateJournalEntry accepts multi-line entries that balance per currency", () => {
  const split = validateJournalEntry(
    entryWith([
      line("acct-cash", "debit", usd(10000)),
      line("acct-revenue", "credit", usd(6000)),
      line("acct-tax-payable", "credit", usd(4000)),
    ]),
  );
  assert.equal(split.lines.length, 3);

  const multiCurrency = validateJournalEntry(
    entryWith([
      line("acct-cash", "debit", usd(5000)),
      line("acct-revenue", "credit", usd(5000)),
      line("acct-cash", "debit", eur(7000)),
      line("acct-revenue", "credit", eur(7000)),
    ]),
  );
  assert.equal(multiCurrency.lines.length, 4);
});

test("validateJournalEntry rejects empty and undersized line sets", () => {
  assert.equal(thrownCode(() => validateJournalEntry(entryWith([]))), "EMPTY_LINES");
  assert.equal(
    thrownCode(() =>
      validateJournalEntry(entryWith([line("acct-cash", "debit", usd(100))])),
    ),
    "TOO_FEW_LINES",
  );
});

test("validateJournalEntry rejects zero and negative line amounts", () => {
  assert.equal(
    thrownCode(() =>
      validateJournalEntry(
        entryWith([
          line("acct-cash", "debit", usd(0)),
          line("acct-revenue", "credit", usd(100)),
        ]),
      ),
    ),
    "NON_POSITIVE_AMOUNT",
  );
  assert.equal(
    thrownCode(() =>
      validateJournalEntry(
        entryWith([
          line("acct-cash", "debit", usd(-100)),
          line("acct-revenue", "credit", usd(100)),
        ]),
      ),
    ),
    "NON_POSITIVE_AMOUNT",
  );
});

test("validateJournalEntry rejects unbalanced entries per currency", () => {
  assert.equal(
    thrownCode(() =>
      validateJournalEntry(
        entryWith([
          line("acct-cash", "debit", usd(10000)),
          line("acct-revenue", "credit", usd(9999)),
        ]),
      ),
    ),
    "UNBALANCED",
  );
  // One balanced currency does not rescue an unbalanced second currency.
  assert.equal(
    thrownCode(() =>
      validateJournalEntry(
        entryWith([
          line("acct-cash", "debit", usd(5000)),
          line("acct-revenue", "credit", usd(5000)),
          line("acct-cash", "debit", eur(7000)),
          line("acct-revenue", "credit", eur(7001)),
        ]),
      ),
    ),
    "UNBALANCED",
  );
});

test("validateJournalEntry rejects single-sided entries", () => {
  assert.equal(
    thrownCode(() =>
      validateJournalEntry(
        entryWith([
          line("acct-a", "credit", usd(100)),
          line("acct-b", "credit", usd(100)),
        ]),
      ),
    ),
    "MISSING_DEBIT",
  );
  assert.equal(
    thrownCode(() =>
      validateJournalEntry(
        entryWith([
          line("acct-a", "debit", usd(100)),
          line("acct-b", "debit", usd(100)),
        ]),
      ),
    ),
    "MISSING_CREDIT",
  );
});

test("validateJournalEntry rejects empty ids, accounts, and invalid sides", () => {
  assert.equal(
    thrownCode(() =>
      validateJournalEntry({
        ...entryWith([
          line("acct-cash", "debit", usd(100)),
          line("acct-revenue", "credit", usd(100)),
        ]),
        id: "   ",
      }),
    ),
    "EMPTY_ID",
  );
  assert.equal(
    thrownCode(() =>
      validateJournalEntry(
        entryWith([
          line("  ", "debit", usd(100)),
          line("acct-revenue", "credit", usd(100)),
        ]),
      ),
    ),
    "EMPTY_ACCOUNT",
  );
  const badSide = {
    id: "je-fixture-2",
    transactionDate: "2026-01-15",
    lines: [
      { accountId: "acct-cash", side: "sideways", amount: usd(100) },
      { accountId: "acct-revenue", side: "credit", amount: usd(100) },
    ],
  } as unknown as JournalEntryInput;
  assert.equal(thrownCode(() => validateJournalEntry(badSide)), "INVALID_SIDE");
});

test("validateJournalEntry enforces dual-date validity and ordering", () => {
  const baseLines = [
    line("acct-cash", "debit", usd(100)),
    line("acct-revenue", "credit", usd(100)),
  ];
  assert.equal(
    thrownCode(() =>
      validateJournalEntry({ id: "je-d1", transactionDate: "2026-02-30", lines: baseLines }),
    ),
    "INVALID_TRANSACTION_DATE",
  );
  assert.equal(
    thrownCode(() =>
      validateJournalEntry({ id: "je-d1", transactionDate: "01/15/2026", lines: baseLines }),
    ),
    "INVALID_TRANSACTION_DATE",
  );
  assert.equal(
    thrownCode(() =>
      validateJournalEntry({
        id: "je-d1",
        transactionDate: "2026-01-15",
        settledDate: "2026-13-01",
        lines: baseLines,
      }),
    ),
    "INVALID_SETTLED_DATE",
  );
  assert.equal(
    thrownCode(() =>
      validateJournalEntry({
        id: "je-d1",
        transactionDate: "2026-01-15",
        settledDate: "2026-01-14",
        lines: baseLines,
      }),
    ),
    "SETTLED_BEFORE_TRANSACTION",
  );
  const sameDay = validateJournalEntry({
    id: "je-d2",
    transactionDate: "2026-01-15",
    settledDate: "2026-01-15",
    lines: baseLines,
  });
  assert.equal(sameDay.settledDate, "2026-01-15");
  const unsettled = validateJournalEntry({
    id: "je-d3",
    transactionDate: "2026-01-15",
    lines: baseLines,
  });
  assert.equal(unsettled.settledDate, undefined);
});

test("journalTotals sums debits and credits per currency in sorted order", () => {
  const totals = journalTotals(
    entryWith([
      line("acct-cash", "debit", usd(5000)),
      line("acct-revenue", "credit", usd(5000)),
      line("acct-cash", "debit", eur(7000)),
      line("acct-revenue", "credit", eur(3000)),
      line("acct-other", "credit", eur(4000)),
    ]),
  );
  assert.equal(totals.length, 2);
  assert.equal(totals[0]?.currency, "EUR");
  assert.equal(totals[0]?.debitTotal.cents, 7000);
  assert.equal(totals[0]?.creditTotal.cents, 7000);
  assert.equal(totals[1]?.currency, "USD");
  assert.equal(totals[1]?.debitTotal.cents, 5000);
  assert.equal(totals[1]?.creditTotal.cents, 5000);
});

function charge(transactionId: string, grossCents: number, feeCents: number): PayoutItemInput {
  return {
    transactionId,
    kind: "charge",
    gross: usd(grossCents),
    fee: usd(feeCents),
  };
}

function refund(transactionId: string, grossCents: number, feeCents: number): PayoutItemInput {
  return {
    transactionId,
    kind: "refund",
    gross: usd(grossCents),
    fee: usd(feeCents),
  };
}

function fixtureItems(): PayoutItemInput[] {
  return [charge("txn-alpha", 10000, 290), charge("txn-beta", 5000, 145), refund("txn-gamma", 2000, 0)];
}

function netSettlement(overrides: Partial<PayoutSettlementInput>): PayoutSettlementInput {
  return {
    payoutId: "po-fixture-1",
    mode: "net",
    items: fixtureItems(),
    reportedNet: usd(12565),
    ...overrides,
  };
}

test("reconcilePayout matches a net settlement with fees and one refund", () => {
  const result = reconcilePayout(netSettlement({}));
  assert.equal(result.status, "matched");
  assert.equal(result.expectedNet?.cents, 12565);
  assert.equal(result.delta?.cents, 0);
  assert.equal(result.feesTotal.cents, 435);
  assert.equal(result.feeDelta, null);
  assert.equal(result.countedItems, 3);
  assert.deepEqual([...result.duplicates], []);
  assert.ok(Object.isFrozen(result));
});

test("reconcilePayout flags one-cent net deltas in both directions", () => {
  const over = reconcilePayout(netSettlement({ reportedNet: usd(12566) }));
  assert.equal(over.status, "unbalanced");
  assert.equal(over.delta?.cents, 1);

  const under = reconcilePayout(netSettlement({ reportedNet: usd(12558) }));
  assert.equal(under.status, "unbalanced");
  assert.equal(under.delta?.cents, -7);
});

test("reconcilePayout checks the fee total when an expected fee amount is supplied", () => {
  const feeMismatch = reconcilePayout(netSettlement({ expectedFees: usd(400) }));
  assert.equal(feeMismatch.status, "unbalanced");
  assert.equal(feeMismatch.delta?.cents, 0);
  assert.equal(feeMismatch.feeDelta?.cents, 35);

  const feeMatch = reconcilePayout(netSettlement({ expectedFees: usd(435) }));
  assert.equal(feeMatch.status, "matched");
  assert.equal(feeMatch.feeDelta?.cents, 0);
});

test("reconcilePayout settles gross batches without netting fees", () => {
  const gross = reconcilePayout(
    netSettlement({ mode: "gross", reportedNet: usd(13000) }),
  );
  assert.equal(gross.status, "matched");
  assert.equal(gross.expectedNet?.cents, 13000);
  assert.equal(gross.feesTotal.cents, 435);

  // Reporting the net figure against a gross batch leaves a fee-sized delta.
  const netFigure = reconcilePayout(
    netSettlement({ mode: "gross", reportedNet: usd(12565) }),
  );
  assert.equal(netFigure.status, "unbalanced");
  assert.equal(netFigure.delta?.cents, -435);
});

test("reconcilePayout dedupes repeated transaction ids and stays idempotent", () => {
  const withDuplicate = netSettlement({
    items: [...fixtureItems(), charge("txn-alpha", 10000, 290)],
  });
  const first = reconcilePayout(withDuplicate);
  assert.equal(first.status, "duplicate");
  assert.equal(first.delta?.cents, 0);
  assert.equal(first.countedItems, 3);
  assert.deepEqual([...first.duplicates], ["txn-alpha"]);

  const second = reconcilePayout(withDuplicate);
  assert.deepEqual(second, first);

  // A wrong reported total outranks the duplicate signal.
  const duplicateAndWrong = reconcilePayout(
    netSettlement({
      items: [...fixtureItems(), charge("txn-alpha", 10000, 290)],
      reportedNet: usd(999),
    }),
  );
  assert.equal(duplicateAndWrong.status, "unbalanced");
  assert.deepEqual([...duplicateAndWrong.duplicates], ["txn-alpha"]);
});

test("reconcilePayout reports currency mismatches without inventing a delta", () => {
  const eurItems: PayoutItemInput[] = [
    {
      transactionId: "txn-eur-1",
      kind: "charge",
      gross: eur(10000),
      fee: eur(290),
    },
  ];
  const result = reconcilePayout({
    payoutId: "po-fixture-eur",
    mode: "net",
    items: eurItems,
    reportedNet: usd(9710),
  });
  assert.equal(result.status, "currency_mismatch");
  assert.equal(result.expectedNet, null);
  assert.equal(result.delta, null);
  assert.equal(result.feesTotal.cents, 290);
  assert.equal(result.feesTotal.currency, "EUR");

  const feeCurrencyMismatch = reconcilePayout(
    netSettlement({ expectedFees: eur(435) }),
  );
  assert.equal(feeCurrencyMismatch.status, "currency_mismatch");
  assert.equal(feeCurrencyMismatch.feeDelta, null);
});

test("reconcilePayout handles an empty settlement against a zero reported total", () => {
  const matched = reconcilePayout({
    payoutId: "po-empty",
    mode: "net",
    items: [],
    reportedNet: usd(0),
  });
  assert.equal(matched.status, "matched");
  assert.equal(matched.expectedNet?.cents, 0);
  assert.equal(matched.countedItems, 0);

  const unmatched = reconcilePayout({
    payoutId: "po-empty",
    mode: "net",
    items: [],
    reportedNet: usd(5),
  });
  assert.equal(unmatched.status, "unbalanced");
  assert.equal(unmatched.delta?.cents, 5);
});

test("reconcilePayout rejects malformed items and settlements", () => {
  assert.equal(
    thrownCode(() => reconcilePayout(netSettlement({ payoutId: "  " }))),
    "EMPTY_PAYOUT_ID",
  );
  assert.equal(
    thrownCode(() =>
      reconcilePayout(netSettlement({ items: [charge("  ", 100, 0)] })),
    ),
    "EMPTY_TRANSACTION_ID",
  );
  assert.equal(
    thrownCode(() =>
      reconcilePayout(netSettlement({ items: [charge("txn-zero", 0, 0)] })),
    ),
    "NON_POSITIVE_GROSS",
  );
  assert.equal(
    thrownCode(() =>
      reconcilePayout(netSettlement({ items: [charge("txn-neg", 100, -1)] })),
    ),
    "NEGATIVE_FEE",
  );

  const badKind = {
    payoutId: "po-bad",
    mode: "net",
    items: [
      { transactionId: "txn-x", kind: "adjustment", gross: usd(100), fee: usd(0) },
    ],
    reportedNet: usd(100),
  } as unknown as PayoutSettlementInput;
  assert.equal(thrownCode(() => reconcilePayout(badKind)), "INVALID_KIND");

  const badMode = {
    payoutId: "po-bad",
    mode: "netted",
    items: [],
    reportedNet: usd(0),
  } as unknown as PayoutSettlementInput;
  assert.equal(thrownCode(() => reconcilePayout(badMode)), "INVALID_MODE");
});

test("reconcilePayout rejects mixed currencies inside one settlement", () => {
  const mixedItems: PayoutItemInput[] = [
    charge("txn-usd", 10000, 290),
    {
      transactionId: "txn-eur",
      kind: "charge",
      gross: eur(5000),
      fee: eur(145),
    },
  ];
  assert.equal(
    thrownCode(() => reconcilePayout(netSettlement({ items: mixedItems }))),
    "MIXED_CURRENCIES",
  );

  const mixedFee: PayoutItemInput[] = [
    {
      transactionId: "txn-mixed-fee",
      kind: "charge",
      gross: usd(10000),
      fee: eur(290),
    },
  ];
  assert.equal(
    thrownCode(() => reconcilePayout(netSettlement({ items: mixedFee }))),
    "MIXED_CURRENCIES",
  );
});
