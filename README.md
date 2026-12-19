# BoltaBiz

**स्टॉक बोलिए, हिसाब मिलाइए। · Speak your stock. Reconcile your business.**

BoltaBiz is a voice-first business app for Indian grain and pulses wholesalers. The owner speaks
a sale, purchase, payment or stock count in Hindi, Hinglish or English (dictated with Wispr
Flow). BoltaBiz understands it, asks one short question when something is missing, and shows a
preview. Only after the owner confirms does it update stock, the customer's or supplier's ledger
(udhaar) and the godown counts, together.

Demo video: TODO

Live link: TODO

Built for the _India Runs on Voice_ hackathon by Wispr.

## Problem

A wholesaler (_aadhat_, _mandi_ trader, distributor) sells in bori, katta and quintal from
several godowns, mostly on credit. Books are kept in registers or typed into accounting software
in the evening, when the details are already half-forgotten. Stock in the godown drifts away
from the books, and nobody knows exactly who owes how much since when. Typing English forms
during a busy day doesn't happen; speaking in Hinglish does.

## Target users

- Owners of small and mid-sized wholesale and distribution businesses (grain, pulses, sugar,
  kirana supplies) who work in Hindi or Hinglish.
- Their staff (munim, godown in-charge), who record entries and stock counts but should not
  approve corrections. BoltaBiz has owner and staff roles.

## How voice input works (Wispr Flow)

[Wispr Flow](https://wisprflow.ai) is a system-wide dictation app. The user clicks into
BoltaBiz's text box and holds Flow's dictation shortcut. They speak, and Flow types the words
into the box. BoltaBiz never touches the microphone and there is no Wispr SDK or API. It works
with whatever text Flow types, and typing by hand works the same way.

```
speak → Wispr Flow types the text → BoltaBiz text box
      → Gemini turns the text into structured fields (it never calculates amounts)
      → BoltaBiz matches products, units, godowns and parties; asks ONE question at a time
      → preview: stock and udhaar before → after (nothing saved yet)
      → owner presses Confirm → stock movement + ledger entry posted in one database transaction
```

Two screens use it:

- **बोलकर दर्ज करें** (Speak an entry): one dictated command, with follow-up questions and a
  preview.
- **सहायक** (Assistant): a conversation where you ask about stock and balances or record
  entries, with a server-checked confirmation.

## Features

- Sales, purchases, payments received or made, and stock transfers. Each one goes through a
  preview, then a confirmation.
- Products in several package sizes (bori of 30/40/50 kg, katta, quintal). Quantities are shown
  as whole bags: "17 bori + 10 kg", never "17.25 bori".
- Several godowns, and stock audits that compare counted stock with the books.
- Udhaar (credit):
  - customer and supplier balances, due dates and payment terms;
  - bill-wise payment allocation, partial payments and advances;
  - ageing (not due, 1–7 … 60+ days late);
  - internal reminders, follow-ups and promises;
  - WhatsApp reminder _preparation_ through the official click-to-chat link. BoltaBiz never sends
    messages itself.
- Hindi and English interface. Replies come in the language you speak.
- Corrections by reversal (void with a reason); posted history is never deleted.

## Tech stack

| Layer    | Technology                                             |
| -------- | ------------------------------------------------------ |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 4             |
| Backend  | Node.js 22, Express 5, TypeScript, Zod                 |
| Database | PostgreSQL 16, Prisma 7                                |
| AI       | Google Gemini API (server-side only), optional         |
| Voice    | Wispr Flow (system dictation into BoltaBiz's text box) |
| Tooling  | pnpm workspaces, Vitest, ESLint, Prettier, Docker      |

## Run it with Docker

**Prerequisites:** Docker with Docker Compose v2 (Docker Desktop on Windows/macOS, or Docker
Engine on Linux). Port 3000 must be free.

```bash
git clone https://github.com/akshatkawaria/BoltaBiz.git
cd BoltaBiz
docker compose up --build
```

Then open **http://localhost:3000**.

The first start builds the app, which takes a few minutes. It then:

- starts PostgreSQL and waits until it is healthy;
- applies the database migrations;
- loads a demo business, but only into an empty database (later starts never duplicate or delete
  data);
- serves the app and its API on port 3000.

**No `.env` file and no API key are needed.** Without a key, the AI features show "AI key not
set". Everything else works:

- dashboard, stock, transactions, udhaar and reminders;
- manual entries through the same preview and confirmation (**AI के बिना एंट्री करें**, "entry
  without AI").

> **Already ran BoltaBiz's development database (`pnpm db:up`) from this same folder?** Docker
> Compose names the stack after the folder, so `docker compose up` would reuse that database
> volume: it applies migrations to it and skips the demo seed. Use a fresh clone instead, or give
> the demo its own name: `docker compose -p boltabiz-demo up --build`.

Stop the app with `Ctrl+C`, or with `docker compose down`. To start again from a clean demo
database, run `docker compose down -v`. This deletes the demo database volume.

### Turn on the AI (optional)

Create a file named `.env` next to `docker-compose.yml` containing your key, then start again:

```bash
echo "GEMINI_API_KEY=your_key_here" > .env
docker compose up --build
```

Replace `your_key_here` with a key from [Google AI Studio](https://aistudio.google.com/apikey).
The key stays on the server and is never sent to the browser.

### Demo login

The login screen lists the demo accounts. Click one, or enter the phone number. No password is
needed in the demo.

| Role  | Name           | Phone        |
| ----- | -------------- | ------------ |
| Owner | Suresh Agarwal | `9000000001` |
| Staff | Ramu           | `9000000002` |

Demo business: _Annapurna Grain Traders_. It has two godowns, products (chana, gehun, toor dal,
moong, cheeni, chawal), customers and suppliers with opening balances, and a few transactions.

## Environment variables

All are optional for Docker. [`.env.example`](.env.example) lists every setting with a comment.
The main ones:

| Variable                     | Default             | What it does                                                                       |
| ---------------------------- | ------------------- | ---------------------------------------------------------------------------------- |
| `GEMINI_API_KEY`             | not set             | Enables AI understanding of dictated text (Gemini)                                 |
| `GEMINI_MODEL`               | `gemini-3.5-flash`  | Gemini model; `GEMINI_FALLBACK_MODELS` is tried if it fails                        |
| `APP_PORT`                   | `3000`              | Port on your computer                                                              |
| `JWT_SECRET`                 | generated per start | Session signing secret; set your own for a real deployment                         |
| `APP_ENV`                    | `demo` (Docker)     | `demo` / `development` / `production`; production refuses demo login and demo data |
| `DEMO_LOGIN_ENABLED`         | `true` (Docker)     | Phone-number login for the demo accounts                                           |
| `SEED_DEMO_DATA`             | `true` (Docker)     | Load the demo business into an empty database                                      |
| `REMINDER_SCHEDULER_ENABLED` | `true`              | Internal udhaar reminders (nothing is sent to customers)                           |
| `POSTGRES_*`                 | `boltabiz`          | Database user, password and name inside Docker                                     |

### What needs Gemini

| Needs `GEMINI_API_KEY`                                     | Works without it                                            |
| ---------------------------------------------------------- | ----------------------------------------------------------- |
| Understanding dictated or typed sentences (Speak an entry) | Manual entry with the same preview and confirmation         |
| The conversational assistant (सहायक)                       | Dashboard, stock, godowns, transactions history, voids      |
| Hinglish questions such as "chana kitna bacha hai?"        | Udhaar: balances, bills, ageing, payments, reminders        |
|                                                            | Stock audits (counts entered by hand), WhatsApp preparation |

## Try these (Hinglish)

Log in as the owner, open **बोलकर दर्ज करें** or **सहायक**, click the text box, and dictate with
Wispr Flow (or type):

- `Godown 2 mein Sharma ji se 50 bori chana aaya, har bori 50 kilo ki hai, rate 4200 rupaye quintal.`
- `Gupta Traders ko 10 bori chana bheja, total 25000 rupaye, 2000 cash mila.` BoltaBiz asks which
  godown to use, because it never guesses.
- `Godown 1 se 20 bori chana Godown 2 mein transfer karo.`
- `Gupta ji se 3000 rupaye UPI se mile.`
- `Godown 1 mein kitna chana hai?`
- `Sharma Kirana ka kitna udhaar baaki hai?`

Each entry shows a preview first. Press **पक्का करें** (Confirm) to post it. Then check **स्टॉक**
(Stock) and **उधार** (Udhaar).

## Known limitations

- AI understanding needs your own Gemini API key and internet access. Without it, entries are
  made by hand through the same preview.
- Wispr Flow runs on the user's computer. BoltaBiz receives only the typed text.
- The demo login has no password and is enabled for the local demo only. The Docker port is bound
  to `localhost`.
- The demo `JWT_SECRET` is regenerated on every container start, so you log in again after a
  restart.
- WhatsApp reminders are prepared for the owner to send. They are not sent automatically.
  Indian mobile numbers only.
- Older payments without a bill link stay "on account" until the owner applies them to bills.
- Reminders are shown in the app only (no push notifications or SMS).
- The live spoken assistant mode (Gemini Live) is disabled.

## More documentation

- [Developer guide](docs/DEVELOPMENT.md): local setup without Docker, scripts, API and tests.
- [Security: authentication and multi-tenant isolation](docs/security/AUTH_AND_TENANCY.md).
- [Udhaar design](docs/UDHAAR.md), [WhatsApp](docs/WHATSAPP.md), [Assistant](docs/ASSISTANT.md).
- [Windows setup](docs/WINDOWS_SETUP.md), [Demo script](docs/DEMO_SCRIPT.md).
