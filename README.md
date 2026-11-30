# Voice Hisaab — bolkar chalne wala khata

**Hands-free Hinglish voice ledger for kirana shopkeepers** — the shopkeeper just *speaks* ("Ramesh ko 500 ka udhaar diya") and the khata writes itself, reads the entry back aloud, and keeps every customer's udhaar account automatically. No typing, no tapping through forms mid-rush.

Built for the **India Runs on Voice** hackathon (Scaler × Wispr Flow).

---

## What it does

- **Haath-free (hands-free) mode** — tap once, then never touch the phone. The app listens continuously (Web Speech API, `hi-IN`), parses each spoken sentence, saves it, and **speaks back what it wrote** ("Likh liya — Ramesh ko 500 ka udhaar diya").
- **Voice commands**, not just entries:
  - *"Aaj ka hisaab sunao"* — speaks today's totals
  - *"Ramesh ka udhaar kitna hai?"* — speaks that customer's outstanding balance
  - *"Galat ho gaya, hatao"* — undoes the last entry
  - *"Ramesh ka khata kholo"* — opens that customer's ledger
  - *"Band karo"* — stops listening
- **5 entry types**, understood from the meaning of the sentence:
  | Type | Matlab | Example |
  |---|---|---|
  | `sale` | Bikri — cash sale | "Aaj 1200 ki bikri hui" |
  | `credit` | Udhaar diya — goods on credit | "Ramesh ko 500 ka udhaar diya" |
  | `payment` | Jama — customer paid back | "Suresh ne 300 jama kiye" |
  | `expense` | Kharcha — shop expense | "200 ka kharcha hua, doodh laaya tha" |
  | `loss` | Ghata — spoiled / lost stock | "150 ka ghata ho gaya, doodh kharab ho gaya" |
- **Har graahak ka apna khata** — the first time a new name is spoken, that customer's own ledger column is created automatically, with total udhaar, total jama and balance baaki.
- **Aaj ka hisaab** — today's bikri / kharcha / udhaar / jama / ghata totals and the full outstanding-udhaar list.
- **Manual fallback** — if the mic doesn't work, type the same sentence (or use the form) and review/edit it in a confirm sheet before saving. Saved entries can be corrected or deleted.
- **Works with no API key** — see "How parsing works" below.

## Quick start

### With Docker (recommended)

```bash
docker compose up
```

Then open **http://localhost:8080**. That's it — the ledger database is created automatically on first run and stored in a named Docker volume (`voice-hisaab-data`), so your hisaab survives restarts.

### Without Docker (Bun)

Requires [Bun](https://bun.sh) 1.x:

```bash
bun install
bun run build     # builds the client into client/dist
bun run start     # serves app + API on http://localhost:8080
```

> Speech recognition uses the browser's Web Speech API — use Chrome and allow microphone permission. (Chrome's speech service itself needs internet; typing works regardless.)

## Environment variables

| Variable | Required | Default | What it does |
|---|---|---|---|
| `GEMINI_API_KEY` | No | — (empty) | Enables Gemini-based speech parsing (model `gemini-2.0-flash`). When unset — or if the API call fails — the built-in rule-based Hinglish parser is used instead. |
| `PORT` | No | `8080` | Host port for `docker compose up`; also the listen port for `bun run start`. Inside Docker the server always listens on 8080 and compose maps `${PORT}` to it. |
| `DATA_DIR` | No | `./data` | Folder for the SQLite ledger file (`voice-hisaab.db`). Used by the no-Docker route; Docker uses the named volume. |

Copy `.env.example` to `.env` to set them.

## How parsing works

Every spoken or typed sentence goes to `POST /actions` (`parseSpeech`):

1. **Gemini (when `GEMINI_API_KEY` is set)** — the sentence is sent to `gemini-2.0-flash` with a kirana-ledger system prompt and a strict JSON schema, returning `{ entries: [{ type, amount, person, item }] }`. One sentence can yield several entries.
2. **Rule-based fallback (otherwise)** — a built-in Hinglish parser (`server/src/parse.ts`) that recognises the entry keywords (udhaar / jama / bikri / kharcha / ghata), the *"X ko …"* and *"X ne …"* person patterns, digit amounts, and Hindi number words — *paanch sau* = 500, *do hazaar* = 2000, *dedh sau* = 150, *hazaar* = 1000. It correctly handles all five demo lines below with **no key at all**; Gemini simply understands freer phrasing better.

Parsing never saves anything by itself — in hands-free mode the client saves the parsed entries immediately (with spoken read-back + voice undo); in manual mode the shopkeeper confirms them first.

## Try these 5 lines

Say them in hands-free mode, or type them into the box:

1. `Ramesh ko 500 ka udhaar diya` — Ramesh's khata opens with ₹500 udhaar
2. `Suresh ne 300 jama kiye` — ₹300 payment recorded
3. `Aaj ka hisaab sunao` — the app speaks today's hisaab
4. `Ramesh ka udhaar kitna hai` — the app speaks Ramesh's balance
5. `Aakhri entry hata do` — the last entry is undone

## Tech stack

- **Client:** React 19 + TypeScript, TanStack Query, Tailwind CSS v4 — speech in via Web Speech API (`hi-IN`), read-back via `speechSynthesis`
- **Server:** Bun (`Bun.serve`) — one process serves the built client and the `POST /actions` JSON API
- **Storage:** SQLite via `bun:sqlite` (single local file, zero setup)
- **Parsing:** Google Gemini (`gemini-2.0-flash`) when a key is provided, built-in rule-based Hinglish parser otherwise

## Project structure

```
client/
  index.html
  build.mjs            # Bun.build client bundle (Tailwind plugin)
  src/
    App.tsx            # the whole app UI + hands-free voice loop
    main.tsx           # React entry
    api.ts             # typed fetch client for POST /actions
    shims.tsx          # small local UI helpers
    theme.css          # Tailwind v4 theme
server/
  src/
    index.ts           # HTTP server: /actions dispatch + static client
    actions.ts         # all actions (parseSpeech, addEntries, listEntries,
                       # getSummary, listCustomers, listPersonEntries,
                       # updateEntry, deleteEntry) + shared types
    parse.ts           # Gemini parser + rule-based Hinglish fallback
    db.ts              # bun:sqlite setup (ledger_entries table)
data/                  # voice-hisaab.db lives here (git-ignored)
Dockerfile             # oven/bun:1 — install, build client, run server
docker-compose.yml     # one `app` service + named volume for the data
```

## Data model

One table, `ledger_entries`: `id`, `type` (sale | credit | payment | expense | loss), `amount` (₹), `person` (nullable), `item` (nullable), `raw_text` (the sentence as spoken), `created_at`. Customer khatas and balances are derived from these rows — a new name creates a new khata the moment its first entry lands.
