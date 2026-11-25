# Manual QA checklist

Automated coverage: `pnpm test` (unit + PostgreSQL integration, including the full demo sequence
with recorded Gemini answers) and `node scripts/e2e/demo-flow.cjs` (browser walk-through with live
Gemini; typing stands in for Wispr Flow). Everything below needs a person and the real devices.

Mark each item ✅ / ❌ with notes. Start from `pnpm demo:reset --yes`.

## Wispr Flow on Windows (not yet tested on a real device)

- [ ] Flow is installed, signed in, microphone allowed.
- [ ] Flow's dictation shortcut noted: ____________
- [ ] Dictating into **बोलकर दर्ज करें** types the text into the box (Chrome and Edge).
- [ ] Hinglish comes out in Roman script as expected; note any recurring misspellings and add
      them to Flow's dictionary.
- [ ] The box does not submit by itself; only समझें / Ctrl+Enter submits.
- [ ] Dictating a second command after saving one starts with an empty box (no old text).
- [ ] Dictation into the stock-audit box works the same way.
- [ ] All three reference commands and the audit count work when spoken (not typed), in the
      venue's noise level.

## Core flow

- [ ] Login as owner and staff from the account list.
- [ ] Purchase example: preview shows 2,500 kg, ₹1,05,000; stock unchanged until confirm.
- [ ] Sale example: asks for the godown; ₹23,000 udhaar after confirm.
- [ ] Transfer example: G1 and G2 change by 800 kg.
- [ ] Double-click **पक्का करें** quickly: only one voucher appears in लेन-देन.
- [ ] Oversell (e.g. 500 bori chana): blocked with an explanation; owner sees the override box.
- [ ] Stock audit: voice and manual counts; staff cannot approve; owner approves with reasons;
      report shows before/after and the voucher.
- [ ] Re-open the approved audit: no edit controls; print preview looks right.

## Language and layout

- [ ] Every screen in Hindi and in English (toggle in the header); nothing untranslated except
      product/party names.
- [ ] Laptop screen (1366×768) and a phone: no sideways scrolling; bottom tab bar on phone.
- [ ] Browser zoom 125%: tables scroll inside their cards, buttons reachable.

## Failure handling

- [ ] Disconnect the internet: voice shows "AI not available"; manual entry still works.
- [ ] Wrong `GEMINI_API_KEY`: clear message, app keeps working without AI.
- [ ] Stop the database (`pnpm db:down`): pages show an error with retry; restart with `pnpm db:up`.
- [ ] `pnpm demo:reset --yes` restores the starting figures.
