# Udhaar management (receivables and payables)

## Phase 0 — audit of the existing system

**Source of truth.** Every party has an append-only ledger (`ledger_entries`) and a cached
signed balance (`parties.balance`, + = the party owes us, − = we owe the party). Ledger entries
are written only by `writePosting` / `voidTransaction` (`apps/api/src/modules/posting`), inside
serializable database transactions, with the party row updated by an atomic increment.

| Posted transaction | Ledger entries |
| --- | --- |
| SALE (to a party) | `SALE +total`, then `PAYMENT_IN −paid` if something was paid at the counter |
| PURCHASE (from a party) | `PURCHASE −total`, then `PAYMENT_OUT +paid` |
| PAYMENT_IN | `PAYMENT_IN −amount` |
| PAYMENT_OUT | `PAYMENT_OUT +amount` |
| OPENING_BALANCE | `OPENING_BALANCE ±amount` (RECEIVABLE +, PAYABLE −) |
| Void (owner only) | `REVERSAL` entries negating the original ones; the transaction becomes `VOID` |

Walk-in sales (no party) must be paid in full and never touch a ledger.

**Gaps found**

- Payments are not linked to bills: a `PAYMENT_IN` lowers the balance, but no bill knows it
  was paid. There are no due dates, payment terms, ageing, allocations or advances.
- One signed balance per party: a party of type BOTH (customer and supplier) nets its
  receivable and payable together.
- Returns do not exist as a transaction type (voice commands treat them as unsupported);
  cancellation is the owner-only void, which appends reversals.
- Dates: India time is a fixed +05:30 offset (`IST_OFFSET_MS`); businesses have no time zone.
- No scheduler, job queue or notification infrastructure; no WhatsApp code.
- Party phones are optional, validated as 10-digit Indian mobiles in the shared schema.
- The existing Udhaar page lists parties by balance and shows the raw ledger.
- Permissions: OWNER and STAFF; owner-only actions use `requireRole('OWNER')` (catalog
  changes, voids, team). Every query is scoped by the session's businessId.
- The assistant and voice commands post only through the same preview → confirm services.

## Design decisions

- **The ledger stays the source of truth.** Bills, allocations and ageing are views on top of
  posted transactions; nothing duplicates or replaces the ledger or its balance cache.
- **Bills.** An open bill is a POSTED SALE or PURCHASE with a party and an unpaid part
  (`total − paid at the counter`), or a POSTED OPENING_BALANCE. Receivables (sales, opening
  receivable) and payables (purchases, opening payable) are kept separate, also for BOTH
  parties. Cash and fully paid bills are never outstanding.
- **Allocations.** A payment can be allocated to one or more open bills of the same party and
  side (`payment_allocations`). An allocation never exceeds what is left on the bill or the
  payment; the bill row is locked while allocating, so concurrent payments cannot over-allocate.
  What a payment does not allocate is an advance / "on account" amount.
- **Historical data is not re-interpreted.** Payments posted before allocations existed stay
  "on account": they are never silently matched to bills. The owner can apply them to bills
  explicitly (oldest-due first is suggested, never applied automatically). Totals always
  reconcile with the ledger: `balance = Σ receivable bills outstanding − Σ payable bills
  outstanding − unallocated payments received + unallocated payments made`.
- **Voids.** Allocations to or from a voided transaction no longer count (computed at read
  time, never stale): the money returns to "on account" or the bill reopens.
- **Due dates.** Stored as a business-local calendar date on the bill. Priority: date or term
  given on the bill > the party's term > the business default term; terms are immediately (0),
  7, 15, 30 days or a custom date. Bills without any of these have no due date ("Due date not
  set") — historical bills are never given an invented date. Changes are audited.
- **Ageing** is computed on the server, in the business time zone (default Asia/Kolkata), on
  each bill's *remaining* amount: not yet due, 1–7, 8–15, 16–30, 31–60, more than 60 days
  overdue, due date not set.
