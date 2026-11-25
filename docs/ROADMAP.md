# BoltaBiz Roadmap

## Hackathon MVP (Round 2 build window: 27–29 November)

The goal is one reliable end-to-end demo, not breadth.

### Demo must cover

1. Two godowns with configurable products and units (bori, kg, quintal; per-item conversions).
2. Purchase and sale recording.
3. Partial payments and customer udhaar.
4. Stock updates linked to their financial transactions.
5. Wispr Flow dictation into the app's own input fields.
6. AI (Gemini) extraction of Hindi/Hinglish transactions.
7. Draft → preview → validation → confirmation.
8. Physical stock audit and reconciliation report.

### Phases

| Phase | When      | Scope                                                                                                                                                                                                                                                                                                                                             |
| ----- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | Before 27 | Repo foundation: workspaces, TypeScript, lint/format, env validation, Docker Postgres, health check. **Done.**                                                                                                                                                                                                                                    |
| 1     | Before 27 | Prisma domain schema, integrity rules, seeded demo business, catalog services, deterministic posting engine (purchase, sale, payments, udhaar, transfer, void, negative-stock block + owner override), tests. **Done.**                                                                                                                           |
| 2     | Before 27 | Backend APIs: demo login and business context, catalog CRUD, preview → confirm transaction workflow with idempotency, inventory, ledger and outstanding, history with pagination, dashboard summary, tests. **Done.**                                                                                                                             |
| 3     | Before 27 | Wispr Flow dictation into the app's text field, Gemini structured extraction (schema-constrained, Zod-validated), deterministic resolver with clarifications, read-only stock count comparison, Hindi-first React UI (login, dashboard, voice entry with preview/confirm/edit, stock, history, udhaar), tests incl. opt-in live Gemini. **Done.** |
| 4     | Before 27 | Stock audit and reconciliation: per-godown audits, manual and voice counts (existing Wispr Flow + Gemini pipeline), differences in kg/bori/quintal, investigation history, owner-approved adjustments posted as auditable vouchers, reconciliation report, Hindi/English. **Done.**                                                               |
| 5     | Before 27 | Integration and QA: full demo sequence tested end to end (PostgreSQL and browser with live Gemini), Gemini resilience (fallback model, time budget, cache), manual-entry fallback, duplicate-entry UX fix, safe `demo:reset`, single-process `demo:start`, Windows guide, demo script, QA checklist, deployment recommendation. **Done.**         |
| 6     | 27–29 Nov | On the Windows laptop: Wispr Flow checks from the QA checklist, billed Gemini key, rehearsals; deployment only if approved                                                                                                                                                                                                                        |

### Required tests

- Unit conversions (per-item bori/kg/quintal factors, rounding).
- Stock calculations (in/out/transfer, negative-stock block, override with reason).
- Financial balances (partial payment, udhaar running balance, reversal).

### Known limits

- Gemini free tier allows about 5 requests per minute (and a daily cap); the app reports this as
  "AI busy, try again". A paid key removes the limit.
- Voice entry edits existing lines; adding or removing lines is done by dictating again.
- Wispr Flow's exact shortcut and Hindi setting must be checked on the demo Windows machine.
- Audit differences are in quantity only; their rupee value is not shown because the system
  does not track cost prices yet.
- If stock moved after counting so that the adjustment would go negative, approval is refused
  and the product must be recounted.

## After the hackathon

- Phone OTP authentication (replacing demo login) and finer staff permissions.
- Shared rate-limit store (the login limiter is in-memory, single instance).
- Business intelligence "Ask" with whitelisted analytics tools.
- Voice amendments on the confirmation screen ("nahi, 12 bori").
- Multi-intent dictation ("aaj ka poora hisaab") with atomic batch confirmation.
- GST invoices and PDF bills; WhatsApp udhaar reminders.
- Full double-entry accounting (chart of accounts, journal).
- Offline-capable PWA; deployment and hosting decision.
- Parser evaluation set of Hindi/Hinglish utterances with tracked accuracy.
