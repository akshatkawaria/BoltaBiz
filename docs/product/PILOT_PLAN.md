# BoltaBiz — Controlled pilot plan (1–5 businesses)

> **Reading guide (Phase 0, commit `3eb2530`, 5 Dec 2026).** **Verified** = checked in the code, tests or live site at that commit, with file evidence. **Limitation** = a verified gap. **Recommendation** = proposed action, not yet done. **Hypothesis** = an unvalidated assumption to test with real customers. No customer interviews, market validation or traction exist yet.

## Entry criteria (all must be true before any real data)

- P0 gap-register items closed:
  - production environment separate from the public demo, with demo login off;
  - paid PostgreSQL with automated backups;
  - one successful restore drill;
  - a new Gemini key on a paid tier;
  - CI running all tests;
  - the cross-business isolation route matrix passing.
- Written pilot agreement: what data we store, who can see it, how to export or delete it, support contact, no fees during the pilot.
- Owner and staff accounts with passwords (no demo login).

## Pilot design

- **Duration:** 4 weeks per business, run in parallel with the existing register. The register stays the record of truth for the pilot period.
- **Setup:** we enter or import parties, products with bag sizes, godowns, opening stock and opening balances, together with the owner. Reconcile them on day 1.
- **Training:** 30 minutes on site. Cover Wispr Flow or phone voice typing, the preview, confirm, void with a reason, and Udhaar.
- **Daily:** the owner or staff record entries in BoltaBiz.
- **Weekly:** a 20-minute review with the owner. Compare BoltaBiz stock and udhaar with the register.

## What we measure

| Metric                                                          | How                                                       |
| --------------------------------------------------------------- | --------------------------------------------------------- |
| Active days per week, entries per day                           | Database counts per business (read-only queries)          |
| Share of entries made by voice vs manual                        | Entry source (not recorded today; to be added in Phase 1) |
| Questions asked per voice entry; time from dictation to confirm | Logged events (to be added in Phase 1)                    |
| Corrections / voids within 24 h                                 | Voids with reason                                         |
| Stock and udhaar mismatches vs register at weekly review        | Review sheet                                              |
| AI cost per business per week                                   | Usage logging (to be added)                               |
| Owner's stated value and willingness to pay at week 4           | Interview Q26–29                                          |

## Exit and data handling

- At the end, the owner chooses to continue, export their data, or have it deleted.
- Data is never used for anything other than running and improving the service for that business without explicit consent.

## Stop conditions

- Any data-integrity incident (a balance or stock figure we can't explain): pause new entries for that business, investigate, fix, then re-check against the register.
- Any suspected cross-business data exposure: stop the pilot, investigate, notify affected businesses.
