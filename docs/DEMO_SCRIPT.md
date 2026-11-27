# Five-minute demo script

**Setup (before the audience arrives):** `pnpm demo:reset --yes`, `pnpm demo:start`, open
http://localhost:4000 in Chrome/Edge at 100% zoom, log in as **Suresh Agarwal (मालिक)**. Keep a
second browser profile logged in as **Ramu (स्टाफ़)** for the audit step. Wispr Flow running.

Figures below are what a fresh `demo:reset` produces; they were verified in a browser run with live
Gemini.

| Time      | Screen                               | Say / do                                                                                                                                                                                                                                                                     | What the audience sees                                                                                                                                                                                   |
| --------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:30 | —                                    | "Wholesalers keep stock in several godowns and udhaar in registers. Counts and books drift apart. BoltaBiz: बोलिए, और हिसाब मिलाइए."                                                                                                                                         | —                                                                                                                                                                                                        |
| 0:30–1:00 | **डैशबोर्ड**, then **स्टॉक**            | Point at today's sales, total udhaar, stock by godown. On स्टॉक: chana is 70 bori in G1 and 15 bori in G2.                                                                                                                                                                    | Hindi-first dashboard, godown-wise stock in bori and kg.                                                                                                                                                 |
| 1:00–2:00 | **बोलकर दर्ज करें**                     | Click the box, dictate with Flow: **"Godown 2 mein Sharma ji se 50 bori chana aaya, har bori 50 kilo ki hai, rate 4200 rupaye quintal."** Press समझें.                                                                                                                         | Preview: purchase from Sharma Anaj Bhandar, 50 × 50 kg = **2,500 kg**, ₹4,200/quintal = **₹1,05,000** on credit; G2 chana **600 → 3,100 kg**. Note: "Nothing saved yet." Press **पक्का करें** → voucher 12. |
| 2:00–3:00 | **बोलकर दर्ज करें**                     | Dictate: **"Gupta Traders ko 10 bori chana bheja, total 25000 rupaye, 2000 cash mila."**                                                                                                                                                                                     | The app **asks which godown** (it never guesses). Pick G1. Preview: ₹2,500/bori from the total, ₹2,000 cash, **₹23,000 udhaar**. Confirm. Open **उधार**: Gupta Traders ₹23,000.                          |
| 3:00–3:30 | **बोलकर दर्ज करें**                     | Dictate: **"Godown 1 se 20 bori chana Godown 2 mein transfer karo."**                                                                                                                                                                                                        | G1 2,400 → 1,600 kg, G2 3,100 → 3,900 kg. Confirm.                                                                                                                                                       |
| 3:30–4:40 | **स्टॉक ऑडिट** (as Ramu, then Suresh) | As Ramu: start an audit of G1, dictate **"chana 48 bori aur cheeni 34 bori gin liya"**, press **ये गिनती ऑडिट में जोड़ें**; add gehun **50 quintal** by hand. Show Ramu has no approve button. Switch to Suresh: open the audit, press **जाँचें** on chana, type reasons, **मंज़ूर करें**. | Chana **+8 bori (+320 kg, +3.2 quintal)**, cheeni **−1 bori (−50 kg)**, gehun matches. Investigation shows the sale and transfer. Report: before → after, reasons, **सुधार वाउचर नं. 15**.                 |
| 4:40–5:00 | **लेन-देन**, **English**               | Show vouchers 12–15 in history. Toggle English. Close: "Voice in, verified books out: every entry previewed, confirmed once, and traceable to what was said."                                                                                                                | History with the adjustment voucher; same app in English.                                                                                                                                                |

## Optional 60-second showcase: one sentence, the whole deal

Works at any point after `demo:reset` (the profit figures belong to the sentence itself).

1. On **बोलकर दर्ज करें**, dictate:
   **"Aaj Ramesh se chane ki 5 bori kharido. Har bori 20 kilo ki hai aur rate 71 rupaye per bori
   hai. 2 bori First Godown mein aur 3 bori Second Godown mein rakho. Phir Advik ko Second Godown
   se 1 bori 85 rupaye per bori becho aur Akshat ko First Godown se 2 bori 95 rupaye per bori
   becho. Batao total kitna profit hua?"**
2. The app asks about **Ramesh**: the only Ramesh on file is _Ramesh Kirana_, a customer, so it
   will not book a purchase against him. Choose **+ नई पार्टी जोड़ें: Ramesh** (a new supplier).
3. The plan shows three steps: purchase **₹355** (5 bori × 20 kg = 100 kg, split G1 2 / G2 3),
   sales **₹85** (Advik, G2) and **₹190** (Akshat, G1), the three new parties (created only on
   confirm), stock after the plan, and the summary: revenue **₹275**, cost of goods sold
   **₹213**, gross profit **₹62**, cash ₹0 and udhaar shown separately, 2 bori / 40 kg left.
4. **सब पक्का करें** posts all three vouchers in one database transaction.
5. Then ask: **"Sharma Kirana Store ka balance kitna hai?"** or **"G1 mein kitna chana hai?"**:
   answered from the books, not by the AI.

## If something goes wrong

- **AI slow or "busy":** use **AI के बिना एंट्री करें** on the same screen and enter the same
  transaction by hand; the preview and confirmation are identical. Explain the quota.
- **Wispr Flow misses a word:** correct the text in the box before pressing समझें, which is
  exactly why nothing posts without a preview.
- **Wrong numbers on screen:** stop, run `pnpm demo:reset --yes`, refresh the browser.
- Keep the screenshots from the last rehearsal open in another window as a fallback.

## Talking points (if asked)

- Gemini only extracts what was said; matching, unit conversion, pricing and balances are
  deterministic server code, and it asks instead of guessing.
- Stock and money are posted together in one database transaction; history is append-only;
  corrections are reversals or audit adjustment vouchers, never edits.
- Every confirmation carries an idempotency key, so double taps never duplicate an entry.
- A command with several steps is one plan: either every step is saved or none is.
- About 200 real prompts (Hinglish, Devanagari, English, noisy dictation, mistakes) were run
  against the live model during QA and are replayed in the test suite on every change.
