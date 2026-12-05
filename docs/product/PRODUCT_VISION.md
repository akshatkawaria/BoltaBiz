# BoltaBiz — Product vision (draft for Phase 1)

> **Reading guide (Phase 0, commit `3eb2530`, 5 Dec 2026).** **Verified** = checked in the code, tests or live site at that commit, with file evidence. **Limitation** = a verified gap. **Recommendation** = proposed action, not yet done. **Hypothesis** = an unvalidated assumption to test with real customers. No customer interviews, market validation or traction exist yet.

## Vision

Small Indian businesses run their stock and credit by speaking, in their own language, with books they can trust.

## Long-term market

Indian small businesses — wholesalers, kirana stores, distributors and other traders — starting from one validated segment and use case.

## Principles (already reflected in the code)

1. **AI reads, code decides.** AI turns speech-text into fields; deterministic code computes every quantity, amount and balance.
2. **Nothing is saved without the owner's confirmation**, after a clear preview.
3. **Stock and money move together** in one database transaction; history is never deleted, only reversed with a reason.
4. **One business's data is never visible to another.**
5. **Works without AI**: manual entry through the same preview and confirmation.
6. **Messages to customers are sent by the owner**, never automatically, until consent and platform requirements are met.

## Starting hypothesis (to validate, not assumed)

- **Segment:** grain and pulses wholesalers in Hindi-speaking markets — chosen as the first hypothesis because the existing product (bag sizes, godowns, udhaar, Hinglish) was built around this trade.
- **Primary use case:** _record credit sales and payments by voice at the moment they happen, and always know who owes what and what stock is in each godown._
- Both are confirmed or replaced by the scorecard in `SEGMENT_ANALYSIS.md` after discovery.

## What we will not do in Phase 1

- Broad-market features (POS, barcode, salesman apps) unless discovery shows the chosen segment needs them.
- Automated WhatsApp sending.
- Microservices or new infrastructure without a concrete need.

## Success in 90 days

2–3 pilot businesses use BoltaBiz daily for at least 4 weeks on real data, with zero data-integrity incidents, measured voice accuracy, and a clear answer on willingness to pay.
