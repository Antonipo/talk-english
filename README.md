# Talk English

Practice spoken English with an AI tutor that listens, answers, and corrects
your pronunciation after you finish speaking. It runs on Google's full-duplex
model **Gemini Live Duplex 1** (`gemini-live-duplex-1`).

## Quick start

1. Get a Gemini API key at <https://aistudio.google.com/apikey>.
2. Create your config file and add the key:

   ```bash
   cp env.example .env
   # edit .env → GEMINI_API_KEY=...
   ```

3. Build and run:

   ```bash
   docker compose up -d --build
   ```

4. Open <http://localhost:8787> in a desktop browser (Chrome, Edge or Firefox),
   allow the microphone, pick your level and start talking.

Use headphones for the cleanest experience. Echo cancellation is on, but open
speakers can still leak the tutor's voice into the microphone.

## How it works

```text
Browser ──WebRTC (Opus audio)──► gemini-live-duplex-1
   │  ephemeral token
   └──HTTP /api──► container (Node + Hono, one bundled file)
                    ├─ builds the tutor prompt (level, scenario, your recurring mistakes)
                    ├─ creates the live interaction + mints a short-lived token
                    ├─ stores sessions and corrections in SQLite (/data volume)
                    └─ serves the web app
```

- Audio goes straight from your browser to Google, never through the
  container. That keeps the server tiny and adds no latency.
- The browser prefers WebRTC. If Google's WebRTC endpoint is unavailable
  (for example it answers the `:webrtc` signaling request with a server
  error), the app automatically continues the **same** conversation over a
  WebSocket with the same token: no second session, no extra quota. The tab
  remembers this, so later sessions go straight to WebSocket. The session
  screen then shows "Fallback connection".
- Your API key stays in the container. The browser only gets a token that is
  scoped to one conversation and expires shortly after it.
- Corrections are extracted from the conversation transcript. After each tutor
  turn the browser sends your sentence and the tutor's reply to the container,
  and a small text model (`EXTRACTION_MODEL`, Flash-Lite by default) lists the
  corrections the tutor actually gave. They appear in the corrections panel
  about 1–2 s later and are saved. This is needed because Duplex 1 does not
  reliably call tools; each turn costs a tiny extra text request (a few hundred
  tokens). The `report_mistake` tool is still declared, and if the tutor does
  call it, the correction is shown and saved too, never twice. Your most
  frequent mistakes are fed into the next session's prompt so the tutor can
  review them.

## Modes

| Mode | What happens |
| --- | --- |
| Free conversation | Talk about anything; the tutor keeps the conversation going and corrects you. |
| Role-play | Pick a scenario (job interview, airport, restaurant…); the tutor plays a role. |

Pronunciation drills and structured lessons are planned for later phases.

## Cost control

The model bills by **connected time**, including silence.

- Each session ends at `MAX_SESSION_MINUTES` (default 20).
- After `INACTIVITY_WARN_SECONDS` (30) without your voice you get a warning.
  After `INACTIVITY_END_SECONDS` (45) the session ends.
- The free tier allows 1 concurrent session and 5 sessions per day.
  The app tells you when you hit that limit.

## Configuration (`.env`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | — (required) | Gemini API key |
| `PORT` | `8787` | Host port (bound to `127.0.0.1` only) |
| `MAX_SESSION_MINUTES` | `20` | Hard limit per session |
| `INACTIVITY_WARN_SECONDS` | `30` | Silence before the warning |
| `INACTIVITY_END_SECONDS` | `45` | Silence before auto-end |
| `GEMINI_VOICE` | `Fola` | Preset tutor voice |
| `THINKING_LEVEL` | `low` | `low` / `medium` / `high` (lower = faster tool calls) |
| `EXTRACTION_MODEL` | `gemini-flash-lite-latest` | Text model that extracts corrections from each transcript turn |

## Data

Sessions and corrections live in the Docker volume `talk-data`, in
`/data/talk-english.db`.

- Back it up: `docker compose cp app:/data/talk-english.db ./backup.db`
- Delete everything: `docker compose down -v`

## Development

Requirements: Node ≥ 22.12 and pnpm 11.

```bash
pnpm install
export GEMINI_API_KEY=...
pnpm dev:server   # API on 127.0.0.1:8787 (HOST=127.0.0.1 by default; the image sets 0.0.0.0)
pnpm dev:web      # Vite on :5173, proxies /api to :8787
pnpm test         # all unit tests
pnpm typecheck
```

Project layout:

```text
apps/server       Hono API: http/ → services/ → db/, gemini/ (only module using the SDK), tutor/ (prompt)
apps/web          Svelte SPA: views/, lib/live (WebRTC call, events), lib/session (guards), lib/api
packages/shared   zod contracts and the report_mistake tool schema shared by both apps
content/scenarios Role-play scenarios, one JSON file each (add a file to add a scenario)
```

To add a scenario, drop a new `content/scenarios/<id>.json` with `id`, `title`,
`emoji`, `description`, `tutorRole` and `learnerGoal`, then rebuild.

## Limits to know

- `gemini-live-duplex-1` is a `v1beta` model, so the API may change. All SDK
  usage is isolated in `apps/server/src/gemini/` and `apps/web/src/lib/live/`.
- "Correct me after I finish" is enforced through the prompt
  (`Interruption: LOW`). The model has no manual turn control, so it is strong
  steering rather than a guarantee.
- Pronunciation feedback is the model's judgment by ear. There are no
  per-phoneme scores.
- In WebSocket fallback mode the app streams raw PCM audio and plays the
  tutor's voice itself, so echo cancellation is weaker than with WebRTC.
  Use headphones there so the tutor does not hear itself. If both WebRTC and
  WebSocket fail, Google's live service is probably down for a while: try
  again later.
