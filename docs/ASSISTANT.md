# The BoltaBiz assistant (text chat for Wispr Flow)

The owner talks to BoltaBiz through **Wispr Flow**, which types the spoken words into the
assistant's text box. Wispr Flow is the only speech input: BoltaBiz never opens the microphone,
never records audio and never sends audio anywhere. The assistant can optionally _speak_ its
replies with the browser's own text-to-speech (Hindi voice), with a mute toggle.

Open it from the **Assistant** tab (on phones: the chat icon in the header), or from
"Record by talking" on the Voice Command page.

## What it does

- **Answers questions from the books** — stock (per godown and combined), party balances,
  sales and purchase summaries, gross profit, recent entries. Every figure comes from a
  database query; the model only words the answer. Follow-ups keep context
  ("Godown 1 mein kitna chana hai?" → "Aur Godown 2 mein?").
- **Prepares entries** — purchases, sales, payments and transfers, several in one message —
  through the same planner, validation and preview as voice commands.
- **Asks one question at a time.** When something is missing or unclear, the server picks the
  single most important question (product → party → quantity → package size → godown →
  rate → payment). Questions about the same thing are combined ("Advik aur Akshat ki sales ek
  hi godown se hongi ya alag-alag?"). Known answers appear as tap chips (godowns, package
  sizes, matching parties). After each answer the plan is re-checked and the next question
  asked; several answers in one message, and corrections ("5 nahi, 6 bori"), update the same
  plan — never duplicate lines.
- **Records only on your confirmation** — tap **Confirm** on the preview, or say/type an
  unconditional yes ("haan", "haan record kar do", "confirm", "save kar do"). Anything with a
  change ("haan, but rate 2500") updates the entry and shows a new preview instead.
  "Cancel" / "chhodo" / "rehne do" drops the pending entry.

## Language

The assistant replies in the language the owner is **speaking**, judged from the words, not
the script (`packages/shared/src/language.ts`):

- Hindi in Devanagari, Hindi that Wispr Flow typed in Roman letters ("Suraj se 5 bori chawal
  kharida"), and Hinglish (Hindi with English business words) → replies in natural, everyday
  **Devanagari Hindi** (खरीद, बिक्री, बोरी, गोदाम, उधार, भुगतान…), keeping names, numbers,
  ₹ amounts and words like kg/UPI as they are.
- English sentences → English.

The first decisive message sets the conversation's language and it is kept for the whole
conversation. Short answers ("haan", "50 kilo", "cash mein", "Godown 1"), tapped chips and
English business words never change it. It changes only when the owner asks ("English mein
baat karo", "speak in Hindi") or speaks a whole sentence in the other language. If the first
message says nothing about language, the app's display language decides.

Everything follows the conversation's language: Gemini's replies (told the language on every
turn), and everything the server writes itself — questions, chips, confirmation, success,
cancel and error messages.

**Spoken replies** use a voice for that language: Hindi only with a Hindi voice installed on
the device — never an English voice, which reads Devanagari unintelligibly. Without one the
page says so and explains how to add one (Windows: Settings → Time & language → Speech →
Add voices → Hindi (India)). Gemini text-to-speech would likely pronounce Hindi better than
many browser voices, but the configured API key has no TTS model enabled, and it would add a
server round trip and an audio download per reply — a possible later upgrade.

## How it is built

| Piece                                                       | Where                                                |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| Chat turn (cancel → confirm → answer → model)               | `apps/api/src/modules/assistant/chat.service.ts`     |
| One question, chips, applying answers to the plan           | `apps/api/src/modules/assistant/nextQuestion.ts`     |
| Conversations (in memory, 30-minute expiry)                 | `apps/api/src/modules/assistant/conversations.ts`    |
| Gemini chat with function calling                           | `apps/api/src/modules/assistant/chatModel.ts`        |
| Tools (stock, balances, summaries, history, prepare)        | `apps/api/src/modules/assistant/tools.ts`            |
| Instructions per business                                   | `apps/api/src/modules/assistant/instructions.ts`     |
| Routes `POST /api/v1/assistant/chat`, `/confirm`, `/cancel` | `apps/api/src/modules/assistant/assistant.routes.ts` |
| Page                                                        | `apps/web/src/features/assistant/AssistantPage.tsx`  |

- The model is regular Gemini (`GEMINI_MODEL`, with `GEMINI_FALLBACK_MODELS`), called from the
  server with the existing `GEMINI_API_KEY`. The key never reaches the browser.
- The model can only **request** tools: stock, balances, summaries, history and
  `prepare_transactions`. It has no tool that records anything. Every call is validated (zod)
  and runs as the signed-in user, in their business, through the existing services.
- The pending plan, the one pending question and the preview live on the **server**, attached
  to the conversation. Each change to a ready entry gives a new `planId`; only the current
  `planId` of the user's own conversation can be confirmed. Posting uses the existing confirm
  services with an Idempotency-Key fixed per preview, so a repeated confirmation (a second
  "haan", a double tap) never records again. The chat shows the backend's own result
  (voucher numbers) — never "saved" before the server confirms it.
- If Gemini is busy (quota), unreachable or not configured, the reply is a short Hindi/Hinglish
  message with **Send again** and a link to the Voice Command page. The conversation, the
  pending entry and the pending question are kept; nothing is recorded or duplicated.

## Conversation storage — limitations

Open conversations are kept **in the server's memory**:

- They expire after **30 minutes** without a message.
- A **server restart**, or running **more than one backend instance** (requests reaching
  different instances), loses open conversations.

In every such case the user sees "This conversation has ended … start a new one", and any
pending entry is simply dropped: an expired or unknown conversation can never be confirmed,
so nothing unconfirmed is ever posted. Entries already confirmed are in the database as usual.

Conversations are scoped to the signed-in **user + business + conversation id**: another user,
or another business, cannot see or confirm them.

## Settings

| Variable                                                                  | Default  | Meaning                                                                                                                                    |
| ------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GEMINI_API_KEY`                                                          | —        | Server-side key (existing). Without it the assistant replies that the AI is unavailable.                                                   |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS`                                  | existing | The chat uses the same models as voice commands.                                                                                           |
| `VOICE_REQUESTS_PER_MINUTE`                                               | 20       | Also limits assistant messages per user per minute.                                                                                        |
| `GEMINI_LIVE_ENABLED`                                                     | `false`  | The optional Gemini Live (spoken audio) mode. **Leave it off**: it is not used by the Wispr Flow workflow, and no page opens a microphone. |
| `GEMINI_LIVE_MODEL`, `GEMINI_LIVE_VOICE`, `ASSISTANT_SESSIONS_PER_MINUTE` | —        | Only for the Live mode.                                                                                                                    |

## The Gemini Live mode (off)

An earlier, optional design streamed audio to Gemini Live. Its server side (short-lived,
single-use tokens with the model, instructions and tools locked in; `POST /assistant/session`
and `/assistant/tools/:name`) is kept behind `GEMINI_LIVE_ENABLED=false`, and browser audio
helpers remain in `apps/web/src/features/assistant/audio.ts` — **not imported by any page**.
The Wispr Flow chat does not use any of it.
