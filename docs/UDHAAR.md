# Udhaar management (receivables and payables)

## Phase 0 — audit of the existing system

**Source of truth.** Every party has an append-only ledger (`ledger_entries`) and a cached
signed balance (`parties.balance`, + = the party owes us, − = we owe the party). Ledger entries
are written only by `writePosting` / `voidTransaction` (`apps/api/src/modules/posting`), inside
serializable database transactions, with the party row updated by an atomic increment.

| Posted transaction      | Ledger entries                                                                |
| ----------------------- | ----------------------------------------------------------------------------- |
| SALE (to a party)       | `SALE +total`, then `PAYMENT_IN −paid` if something was paid at the counter   |
| PURCHASE (from a party) | `PURCHASE −total`, then `PAYMENT_OUT +paid`                                   |
| PAYMENT_IN              | `PAYMENT_IN −amount`                                                          |
| PAYMENT_OUT             | `PAYMENT_OUT +amount`                                                         |
| OPENING_BALANCE         | `OPENING_BALANCE ±amount` (RECEIVABLE +, PAYABLE −)                           |
| Void (owner only)       | `REVERSAL` entries negating the original ones; the transaction becomes `VOID` |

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
  each bill's _remaining_ amount: not yet due, 1–7, 8–15, 16–30, 31–60, more than 60 days
  overdue, due date not set.

## Phase 1 — accounting foundation

**Schema** (migration `20261129100000_udhaar_due_dates_allocations`, additive only):

- `businesses.timezone` (default `Asia/Kolkata`), `businesses.defaultPaymentTermDays` (nullable).
- `parties.paymentTermDays` (nullable).
- `transactions.dueDate` (DATE, nullable) and `transactions.paymentTermDays` (nullable). Existing
  rows keep `NULL`: historical bills show "Due date not set" and are never given an invented date.
- `payment_allocations` (payment → bill, amount > 0, one row per pair, append-only trigger).
- `due_date_changes` (old/new date, reason, who, when; append-only trigger).
- CHECK constraints keep terms within 0–365 days. Existing transaction guards still reject edits to
  financial fields; only `dueDate`/`paymentTermDays` of a POSTED bill can change.

**Due date** of a new credit bill (sale/purchase with a party and an unpaid part): a date given on
the bill › a term given on the bill (0 = immediately, 7, 15, 30, any 0–365) › the party's term ›
the business default › none. A term counts from the bill's business-local date. Cash and fully
paid bills get no due date and are never outstanding.

**Allocations.** A payment can name the bills it settles (`allocations` on `/payments`
preview/confirm). Each is validated (same business, party and side; posted bill; no more than is
left on the bill; total no more than the payment) in preview, and again at posting under row locks,
so concurrent payments cannot over-settle a bill. What is not allocated stays **on account**
(advance or unapplied payment). Historical payments stay on account; the owner can apply them later
(`POST /udhaar/allocations`), using a suggested oldest-due-first split that is never applied
automatically. Voiding a payment reopens its bills; voiding a bill (e.g. a return) returns its
payments to on account. Allocation rows are kept; they simply no longer count.

**Ageing** is on each bill's remaining outstanding, in the business time zone: not due (incl. due
today), 1–7, 8–15, 16–30, 31–60, more than 60 days overdue, no due date.

**API** (session required; writes are owner-only):

| Method | Path                                 | Purpose                                            |
| ------ | ------------------------------------ | -------------------------------------------------- |
| GET    | `/udhaar/settings`                   | Time zone, default term, today's business date     |
| PATCH  | `/udhaar/settings`                   | Change time zone / default term                    |
| PATCH  | `/udhaar/parties/:id/terms`          | A party's credit term (future bills)               |
| GET    | `/udhaar/bills`                      | Bills (open by default) with status and ageing     |
| PATCH  | `/udhaar/bills/:id/due-date`         | Set/clear a due date, with a reason (audited)      |
| GET    | `/udhaar/bills/:id/due-date-history` | Who changed the due date, when and why             |
| GET    | `/udhaar/on-account`                 | Unapplied payments with a suggested split          |
| POST   | `/udhaar/allocations`                | Apply an on-account payment to bills               |
| GET    | `/udhaar/reconcile`                  | Check bill-wise udhaar equals every ledger balance |

## Phase 2 — Udhaar section, party lists and ledgers

**API** (session required, read-only for staff):

| Method | Path                  | Purpose                                                               |
| ------ | --------------------- | --------------------------------------------------------------------- |
| GET    | `/udhaar/overview`    | Both sides: total, on account, overdue, due in 7 days, ageing buckets |
| GET    | `/udhaar/parties`     | `side`, `q`, `bucket`, `sort`, `page`, `limit` — customers/suppliers  |
| GET    | `/udhaar/parties/:id` | Party sides, every bill with its payments, payments with allocations  |
| GET    | `/udhaar/bills`       | Also `bucket` and `side`, with party name (ageing drill-down)         |

Each party row has outstanding (bills − on account), overdue, due soon, next and oldest due dates,
oldest unpaid bill, last payment date, max days overdue and phone. "Overdue" counts bill amounts
whose due date has passed; on-account money is shown separately and is never silently matched to
a bill.

**Web** (`#/udhaar`, `#/udhaar/<partyId>`): overview tiles and clickable ageing bars (bucket →
bills → party), customer and supplier lists with search, ageing filter, sorting and pagination,
and a party page with bills (original / paid / remaining, due date and ageing, payments that
settled each bill), the ledger statement, owner-only due-date changes with reason and history,
owner-only "apply on-account money", and payment recording through the existing `/payments`
preview → confirm workflow (one Idempotency-Key per preview). Phones get a card layout; desktop a
table. Hindi and English throughout.

## Phase 3 — automatic internal reminders

Reminders are **internal only**: they tell the owner whom to follow up with. Nothing is sent to a
customer automatically.

**Schema** (migration `20261129110000_udhaar_reminders`, additive):

- Business settings: `remindersEnabled` (on), `reminderDaysBefore` (3), `reminderDaysAfter` (3),
  `reminderRepeatDays` (7), `longOverdueDays` (30), `supplierDaysBefore` (3), with CHECK ranges.
- `reminders`: one row per occurrence, unique `(businessId, dedupeKey)` where the key is
  `kind:bill:scheduledDate` (or `PROMISE_MISSED:followUp`). Status OPEN, SNOOZED, DONE,
  SUPERSEDED or CANCELLED; the outstanding at creation is kept.
- `follow_ups` (append-only): action (contacted, promised, payment received, no response, follow
  up later, snoozed; WhatsApp prepared/opened in Phase 4), contact method, promised date/amount,
  follow-up date, note, the party's outstanding at that moment, who and when.
- `reminder_runs`: one row per business per business-local day (status, attempts, last error).

**Schedule.** Customers: 3 days before the due date (UPCOMING), on it (DUE_TODAY), 3 days after
and then every 7 days (OVERDUE; LONG_OVERDUE from 30 days late). Suppliers: 3 days before, on the
due date, then every 7 days. Only the latest occurrence on or before today is raised (a missed day
is caught up once, never replayed), and it supersedes the bill's older one. Bills without a due
date never get reminders.

**Engine** (`runReminders`): idempotent and safe to run concurrently or after a restart (advisory
lock per business + unique dedupe key). Each run cancels reminders of paid or voided bills,
reopens snoozes that have ended, never raises a new occurrence for a snoozed bill or while a
promise to pay is pending, and raises one PROMISE_MISSED reminder the day after a promise that was
not kept (payments since the promise below the promised amount, or none). Handled occurrences
keep their key and are not raised again.

**Scheduler.** `startReminderScheduler` (in `server.ts`, `REMINDER_SCHEDULER_ENABLED`, default on)
ticks every 15 minutes and runs each business once per local day (`reminder_runs`), retrying a
failed run on later ticks up to 5 times. The dashboard also brings reminders up to date on every
view, so they are never stale.

**API** (under `/udhaar/reminders`): `GET /` dashboard (due today, due soon, overdue, follow-up
required, promised, snoozed), `GET|PATCH /settings` (owner writes), `POST /run` (owner),
`POST /follow-ups`, `POST /:id/snooze`, `GET /history/:partyId`. Owner and staff can record
follow-ups and snooze. "Payment received" only closes reminders; money is recorded via payments.

**Web.** Udhaar → Reminders tab with those sections and per-reminder actions (record follow-up,
snooze); the party page shows follow-ups and promises with the outstanding at each time.

## Phase 4 — WhatsApp reminder preparation

See [WHATSAPP.md](./WHATSAPP.md). In short:

- Migration `20261129120000_udhaar_whatsapp` adds `parties.whatsappOptOut`, `whatsappOptOutAt`,
  `whatsappOptOutReason` and `whatsappOptInAt`.
- Messages are drafted in Hindi or English, edited by the owner, and opened with the official
  click-to-chat link.
- Only "prepared" and "WhatsApp opened" are recorded, never "sent" or "delivered".
- Opt-out is respected.
- A disabled Cloud API foundation is covered by mock tests.

## Phase 5 — reliability, security and regression

**Accounting audit.**

- Bill-wise udhaar is computed from POSTED transactions on every read and reconciled against
  every party's ledger balance (`GET /udhaar/reconcile`). The reconciliation is asserted in the
  accounting, view, reminder and end-to-end tests, and on the seeded demo.
- Allocations are validated in preview and again under row locks at posting. Concurrent
  allocations cannot over-settle a bill (tested with parallel requests).
- Voids reopen bills and return money to on account.
- Idempotent replays do not allocate twice.
- Applying the same payment to the same bill a second time gives a clear error.
- Due dates are never invented: historical rows, opening balances and bills without a term show
  "Due date not set".

**Reminder audit.**

- Each occurrence has a unique dedupe key, and runs take a per-business advisory lock. Repeated,
  concurrent and post-restart runs create no duplicates (tested).
- Paid and voided bills cancel their reminders. Snoozes and pending promises are respected.
- "Today" is in the business time zone.
- In-transaction queries run sequentially on the transaction's single connection.

**Security audit.**

- Every `/udhaar` route requires a session and is scoped to the session's business. Other
  businesses' parties, bills, payments and reminders return 404 (tested).
- Owner-only actions:
  - udhaar and reminder settings;
  - party terms;
  - due-date changes;
  - applying on-account money;
  - the manual reminder run;
  - re-enabling WhatsApp and recording consent.
- Staff can view udhaar, record payments through the existing workflow, log follow-ups, snooze
  reminders, prepare WhatsApp messages and record an opt-out.
- Raw SQL uses Prisma's parameterised templates.
- Inputs are validated with zod: dates are real calendar dates, terms are 0–365 days, amounts
  have at most 2 decimals, and allocation lists are limited to 50 lines.
- History tables are append-only by trigger.
- WhatsApp links are built only from a validated number and URL-encoded text. No credentials
  are used anywhere.

**Performance** (isolated dev database, 150 customers, 2,000 credit bills, 1,000 allocated
payments):

| View               | Time                                 |
| ------------------ | ------------------------------------ |
| Overview           | ~260 ms                              |
| Party list         | ~270 ms                              |
| Party detail       | ~16 ms                               |
| Reconcile          | ~245 ms                              |
| Reminder dashboard | ~0.6–0.9 s (it also runs the engine) |

**Known limitations.**

- Historical payments stay **on account** until the owner applies them. Overdue amounts are
  bill-level and do not subtract on-account money, which is shown separately.
- Bill-wise views are computed in memory per request. This is fine for a shop's volume. Beyond
  tens of thousands of open bills they would need SQL aggregation or caching.
- One allocation per payment and bill: a second part of the same payment cannot be added to a
  bill it already settles.
- There is no partial-return transaction type. A return is a full void (existing behaviour).
- Reminders are in-app only (no push or SMS). The scheduler runs inside the API process.
- WhatsApp is click-to-chat only (manual send), for Indian mobile numbers only.
- Payments recorded by voice or the assistant stay on account, because they carry no bill
  split. Credit sales and purchases from any path get their due date from party or business
  terms.
