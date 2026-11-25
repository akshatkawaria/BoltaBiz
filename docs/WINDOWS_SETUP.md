# Windows setup (demo laptop)

This sets up BoltaBiz on a Windows 10/11 laptop for the demo: the database runs in Docker, the
app runs as one local process, and Wispr Flow provides dictation. Use **PowerShell**.

> Steps marked _(check on device)_ depend on the Wispr Flow app version and could not be verified
> from the development environment. Confirm them on the laptop before the demo.

## 1. Install the tools (once)

| Tool                                                              | Version                                       | Notes                                                                                                                                                   |
| ----------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Git](https://git-scm.com/download/win)                           | any recent                                    | Default options are fine.                                                                                                                               |
| [Node.js](https://nodejs.org/)                                    | 22.12 or newer (tested on 22 LTS and 26.13.1) | Use the Windows installer.                                                                                                                              |
| pnpm                                                              | 10.28.0                                       | `npm install -g pnpm@10.28.0`. Node 25+ has no Corepack; if `pnpm --version` fails or shows another version, see “pnpm starts the wrong version” below. |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | recent                                        | Uses WSL 2. Start it and wait until it says "Engine running".                                                                                           |
| Chrome or Edge                                                    | recent                                        | The app runs in the browser.                                                                                                                            |
| [Wispr Flow](https://wisprflow.ai)                                | Windows app                                   | Sign in with your Wispr account.                                                                                                                        |

Check them:

```powershell
node --version
```

```powershell
pnpm --version
```

```powershell
docker compose version
```

## 2. Get the code

```powershell
git clone https://github.com/akshatkawaria/BoltaBiz.git
```

```powershell
cd BoltaBiz
```

```powershell
git checkout claude/compassionate-cannon-625g0y
```

## 3. Configure

```powershell
Copy-Item .env.example .env
```

Open `.env` in Notepad (`notepad .env`) and set:

- `JWT_SECRET`: any random text of at least 32 characters.
- `GEMINI_API_KEY`: your key from [Google AI Studio](https://aistudio.google.com/) → **Get API
  key**. Keep it only in `.env` (which Git ignores); never paste it into the app or a chat.
- Keep `127.0.0.1` (not `localhost`) in `DATABASE_URL` and `TEST_DATABASE_URL`. On Windows,
  `localhost` can resolve to `::1` and reach a different PostgreSQL. If your `.env` is older,
  replace `@localhost:` with `@127.0.0.1:` in both lines.
- `DATABASE_URL`'s user, password and port must match `POSTGRES_USER`, `POSTGRES_PASSWORD` and
  `POSTGRES_PORT` in the same file (Docker uses those).
- Leave `GEMINI_MODEL=gemini-3.5-flash` and `GEMINI_FALLBACK_MODELS=gemini-3.5-flash-lite` unless
  Google retires them (the app logs the model it uses at startup).

**Use a billed Gemini key for the demo.** The free tier allows only about 5 requests per minute per
model plus a daily cap; when it runs out the app says "AI busy, try again" and you must use the
manual-entry fallback.

## 4. Install, start the database, load the demo

```powershell
pnpm install
```

```powershell
pnpm db:up
```

```powershell
pnpm demo:reset --yes
```

`demo:reset` applies the database migrations, loads the demo business "Annapurna Grain Traders",
and verifies that the dashboard figures equal the stored records. It **refuses to run** if the
database contains any other business, so it cannot wipe real data. Run it again before each
rehearsal and right before the demo to start from the same state.

Check the whole setup before starting (no secrets are printed):

```powershell
pnpm db:doctor --check-ai
```

It shows which `.env` was loaded, whether any Windows environment variable overrides it, which
PostgreSQL actually answers on the configured address (the Docker one or one installed on
Windows), and whether Google accepts the Gemini key. Every problem comes with the exact fix.

## 5. Run

```powershell
pnpm demo:start
```

This builds the app and serves it at **http://localhost:4000** (app and API on one port). Leave the
window open; press Ctrl+C to stop. Log in as **Suresh Agarwal (owner)** or **Ramu (staff)** from the
login screen.

For development with hot reload use `pnpm dev` instead (web on http://localhost:5173).

## 6. Set up Wispr Flow _(check on device)_

1. Open Wispr Flow and sign in.
2. In Flow's settings, select the languages you will speak (Hindi and English) so Hinglish
   commands are written in Roman script as in the examples. Check what Flow writes for a test
   sentence; BoltaBiz understands Roman Hinglish, Devanagari and English.
3. Note Flow's dictation shortcut in its settings (BoltaBiz does not need or change it).
4. Optional: add these words to Flow's dictionary for better spelling: Chana, Cheeni, Gehun,
   Toor Dal, Moong Dal, Basmati, bori, katta, quintal, Godown, Sharma Anaj Bhandar,
   Gupta Traders, Annapurna.
5. Allow microphone access for Wispr Flow if Windows asks (Settings → Privacy & security →
   Microphone). BoltaBiz itself never asks for the microphone.

**How dictation reaches BoltaBiz:** click inside the command box ("बोलकर दर्ज करें" or a stock
audit's dictation box), hold Flow's shortcut, speak, release. Flow types the words into the box.
Check the text, then press **समझें** or Ctrl+Enter. Nothing is saved until you press
**पक्का करें** on the preview.

## 7. Before the demo

- Run the [manual checklist](QA_CHECKLIST.md), especially the Wispr Flow items.
- `pnpm demo:reset --yes` to start clean, then rehearse the [demo script](DEMO_SCRIPT.md).
- Optional automated browser check (needs Playwright, not part of the project):
  `npx -y playwright@1 install chromium` then `node scripts/e2e/demo-flow.cjs` while
  `pnpm demo:start` runs. It uses 4 Gemini requests.

## Troubleshooting

| Symptom                                           | Fix                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm db:up` fails                                | Start Docker Desktop and wait for "Engine running". Port 5432 busy: set `POSTGRES_PORT=5433` in `.env` and change the port in `DATABASE_URL` and `TEST_DATABASE_URL`.                                                                                                                                      |
| `P1000: Authentication failed`                    | Run `pnpm db:doctor`. The user name in the error tells the cause: `DATABASE_URL_not_set` = no root `.env`; a user other than `boltabiz` = a `DATABASE_URL` set in Windows environment variables overrides `.env`; `boltabiz` = another PostgreSQL (usually one installed on Windows) answers on that port. |
| pnpm starts the wrong version / “corepack” errors | Run `powershell -ExecutionPolicy Bypass -File scripts\windows\fix-pnpm-launcher.ps1` (dry run), then the same with `-Apply` in an Administrator PowerShell. It renames only stale Corepack shims in the Node.js folder (nothing deleted; `-Restore` undoes it). Open a new terminal.                       |
| `pnpm` not recognised                             | `npm install -g pnpm@10.28.0`, then open a new terminal.                                                                                                                                                                                                                                                   |
| "AI सेवा व्यस्त है" / "AI busy"                       | Gemini quota reached. Wait a minute, use a billed key, or use **AI के बिना एंट्री करें** (manual entry).                                                                                                                                                                                                        |
| "AI सेवा अभी उपलब्ध नहीं है"                          | Check `GEMINI_API_KEY` in `.env` and internet access; restart `pnpm demo:start`.                                                                                                                                                                                                                           |
| `demo:reset` refuses                              | The database has non-demo data. Set `DEMO_DATABASE_URL` to a separate database.                                                                                                                                                                                                                            |
| Login screen shows no accounts                    | Run `pnpm demo:reset --yes`.                                                                                                                                                                                                                                                                               |
