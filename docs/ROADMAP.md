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

| Phase | When      | Scope                                                                                                                                                                                                                   |
| ----- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | Before 27 | Repo foundation: workspaces, TypeScript, lint/format, env validation, Docker Postgres, health check. **Done.**                                                                                                          |
| 1     | Before 27 | Prisma domain schema, integrity rules, seeded demo business, catalog services, deterministic posting engine (purchase, sale, payments, udhaar, transfer, void, negative-stock block + owner override), tests. **Done.** |
| 2     | 27–28 Nov | Demo login and REST endpoints over the Phase 1 services; Gemini structured extraction, entity/unit resolution, draft/preview/confirm API, Wispr-friendly voice input and confirmation UI                                |
| 3     | 29 Nov    | Voice stock audit, variance report, approved adjustments; demo polish and rehearsal                                                                                                                                     |

### Required tests

- Unit conversions (per-item bori/kg/quintal factors, rounding).
- Stock calculations (in/out/transfer, negative-stock block, override with reason).
- Financial balances (partial payment, udhaar running balance, reversal).

## After the hackathon

- Phone OTP authentication and staff roles/permissions.
- Business intelligence "Ask" with whitelisted analytics tools; dashboard.
- Voice amendments on the confirmation screen ("nahi, 12 bori").
- Multi-intent dictation ("aaj ka poora hisaab") with atomic batch confirmation.
- GST invoices and PDF bills; WhatsApp udhaar reminders.
- Full double-entry accounting (chart of accounts, journal).
- Offline-capable PWA; deployment and hosting decision.
- Parser evaluation set of Hindi/Hinglish utterances with tracked accuracy.
