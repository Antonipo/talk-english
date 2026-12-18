# Feature: Talk English MVP — English conversation tutor on Gemini Live Duplex 1

Phase 1 (MVP) of a local, single-user, Dockerized web app to practice spoken English with pronunciation correction.
Delivery strategy: ask-on-risk. Forecast: ~2,000 authored lines (over 400 → slice boundaries recorded per commit below).

## Specs

- **S1 — Fluid voice conversation.** "quiero hacer un aplicación para conversar en ingles , que me enseñe y me corrija la pronunciación , y para esto quiero utilizar el api: Gemini Live Duplex 1" / "que la conversación sea fluida por eso estoy utilizando un modelo caro". Model `gemini-live-duplex-1` (Live Interactions API, `v1beta`), browser connects directly over WebRTC (`InteractionWebRTCTransport`, `@google/genai >= 3.11`) with an interaction-scoped ephemeral token. Audio never passes through our server. Tutor greets first (greet-first pattern in `system_instruction`).
- **S2 — Correction timing.** User decision verbatim: "ose que termino de hablar, y ahí me corrije  y me responde". Use the documented verbatim knob `Interruption: LOW` (and `Backchannel: LOW`) appended after the persona prompt. Tutor corrects at most 1–2 issues briefly, then answers/continues.
- **S3 — Corrections on screen and stored.** The tutor calls a client tool `report_mistake` for each correction (category `pronunciation` | `grammar` | `vocabulary`, `said`, `correct`, `tip`). The browser shows it in a corrections panel, stores it via the backend, and returns `function_result` immediately (`call_id`, `name`, `is_error`, `result`).
- **S4 — Modes in MVP.** "MVP: libre + role-play; después el resto". Free conversation and role-play scenarios. Scenarios are data files (adding a scenario = adding a file). Pronunciation drills and structured lessons are out of scope (phases 2–3).
- **S5 — Level and media.** "Elijo nivel (A2-C1) a mano, solo audio". Levels A2, B1, B2, C1 adjust vocabulary and speed. No camera.
- **S6 — Language.** "Todo en inglés": UI copy and tutor speech in English.
- **S7 — Persistence.** "Sí, con SQLite en un volumen". Store sessions and mistakes in SQLite under a Docker volume (`/data`). The next session's prompt includes the learner's top recurring mistakes so the tutor reviews them. History and per-session summary views.
- **S8 — Precision.** "Alcanza con el modelo": qualitative model-judged pronunciation; no phoneme scoring service.
- **S9 — Cost guard.** "Límite por sesión + corte por inactividad": configurable max session length (default 20 min), visible elapsed/remaining timer, inactivity warning after 30 s without user speech and auto-end after 45 s. Always call `session.complete()` on end. Free tier ("Free tier por ahora": 1 concurrent session, 5 sessions/day) → a quota error from Gemini is shown clearly in the UI.
- **S10 — Security.** API key only in the backend env; browser receives only `{interactionId, authToken}`. Token `expire_time` = max session length + 5 min margin. Container port bound to `127.0.0.1`.
- **S11 — Docker, efficient.** "quiero que todo se desarrolle en un docker , y que tanto el contenedor, la img, el código sea eficiente en recursos". Single container; multi-stage build; runtime image without `node_modules` (server bundled with esbuild); built-in `node:sqlite` (no native deps); non-root, read-only root fs, `/data` volume, memory limit, healthcheck.
- **S12 — Maintainable and scalable.** "quiero algo sencillo pero eficiente , el código debe ser mantenible y escalable". TypeScript strict; pnpm workspaces `apps/server` (Node + Hono), `apps/web` (Svelte + Vite), `packages/shared` (zod contracts + tool schema); Gemini access isolated in one adapter; layered server (routes → services → repositories); Vitest tests. Design leaves room for multi-user deploy later without building it now.
- **S14 — Transport fallback.** User report: "The tutor service failed: WebRTC SDP signaling request failed." (console: "has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header", "net::ERR_FAILED" on `…:webrtc`). Try WebRTC first; when signaling fails before the call is live, connect the SAME interaction with the SAME token over WebSocket (`transport: "websocket"`) without creating a new backend session. WebSocket mode: mic → 16 kHz 16-bit mono PCM `input.audio.append` every 100 ms, zero-PCM while muted/silent (never `input.audio.stop`), `output.audio.append` 24 kHz PCM played with a shallow queue (~250 ms target); flush queued tutor audio when the learner barges in (user transcript activity). Remember the WebRTC failure for the rest of the browser tab so later sessions go straight to WebSocket.
- **S13 — Reconnection.** Handle `interaction.requires_reconnection`: `session.detach()` then reconnect to the same `interaction.id` with the same token.

### API facts (from aistudio.google.com/docs/live-api/duplex and /live-interactions, 2026-12-17)

- Create: `ai.interactions.create({ model, store: false, system_instruction, tools, generation_config: { thinking_level: "low"|"medium"|"high", speech_config: [{ voice: "Fola", language: "en-US" }] }, api_version: "v1beta" })` (`"minimal"` is rejected).
- Token: `ai.interactions.authTokens.create(id, { expire_time: ISO, api_version: "v1beta" })` → `{ auth_token, expires_at }`.
- Browser: `new GoogleGenAI({ apiKey: authToken, apiVersion: "v1beta" })`, `clientAi.interactions.connect(id, { transport: new InteractionWebRTCTransport({ mediaStream, audioElement }), api_version: "v1beta" }, { timeout_ms: 30000 })`; `for await (const event of session.receive())`; `session.send({...})`; `session.complete()`; `session.detach()`; mute with `session.transport.setAudioEnabled(bool)`.
- Events: `output.transcript.start|delta|stop` (`transcript_id`, `source` "user"|"model", `transcription_type` "interim"|"final", `text`); `function_call` (`call_id`, `name`, `arguments`); `interaction.status_update` (`status`, cumulative usage); `interaction.requires_reconnection`; `interaction.completed` / `interaction.cancelled`; `error` (`error.code`, `error.message`); ignore `step.*` and unknown events.
- Tool declaration: `{ type: "function", name, description, parameters: <JSON schema> }`. Tools must return fast (<15–20 s).
- Idle/detached duplex sessions terminate after 60 s. No mid-session system_instruction or text turns.

### Contract between server and web (types in `packages/shared/src`)

All JSON; errors are `ApiError` `{ error: { code, message } }` with HTTP 400 `invalid_request`, 404 `not_found`, 429 `quota_exceeded` (Gemini 429 / RESOURCE_EXHAUSTED; message must mention the free tier limit), 502 `upstream_error`, 500 `internal_error`.

| Method & path | Request | Response |
| --- | --- | --- |
| `GET /api/health` | — | `{ ok: true }` |
| `GET /api/config` | — | `AppConfig` |
| `GET /api/scenarios` | — | `ScenariosResponse` |
| `POST /api/sessions` | `CreateSessionRequest` | 201 `CreateSessionResponse` |
| `POST /api/sessions/:id/mistakes` | `MistakeInput` | 201 `Mistake` |
| `POST /api/sessions/:id/end` | `EndSessionRequest` | `SessionSummary` |
| `GET /api/sessions?limit=20` | — | `{ sessions: SessionSummary[] }` newest first |
| `GET /api/sessions/:id` | — | `SessionDetail` |
| `GET /api/mistakes/recurring?limit=5` | — | `RecurringMistakesResponse` |

Server env: `GEMINI_API_KEY` (required), `PORT` (8787), `DATA_DIR` (`./data`), `CONTENT_DIR` (`../../content` in dev, `/app/content` in image), `STATIC_DIR` (optional; serve SPA + fallback to index.html), `MAX_SESSION_MINUTES` (20), `INACTIVITY_WARN_SECONDS` (30), `INACTIVITY_END_SECONDS` (45), `GEMINI_MODEL` (`gemini-live-duplex-1`), `GEMINI_VOICE` (`Fola`), `THINKING_LEVEL` (`low`).

## Tasks

- [x] T1 (S12) Scaffold workspace, toolchain, shared contracts — inline — commit: 3006022
- [x] T2 (S1–S3, S7, S9, S10, S12) Server: config, SQLite repos, prompt builder, Gemini adapter, routes, static serving, tests — commit: a63a9b5 (worker; 58 tests)
- [x] T3 (S1–S6, S9, S13) Web: live client, event handling, guards, Home/Session/Summary/History views, tests — commit: 360b7ff (worker; 60 tests; svelte-check via @sveltejs/ts-content-mapper)
- [x] T4 (S4) Scenario content files — commit: 4f989a7
- [x] T5 (S11) Dockerfile, compose, .env.example, README — commit: d2e9b18
- [x] T6 Close: full checks, image build, container smoke test — no code change (evidence in L3)
- [x] T7 (S1, S13, S14) WebSocket fallback transport in the browser when WebRTC signaling fails — commit: see L6

## Log

- L1 (user, original request): "quiero hacer un aplicación para conversar en ingles , que me enseñe y me corrija la pronunciación , y para esto quiero utilizar el api: Gemini Live Duplex 1, para esto quiero que todo se desarrolle en un docker , y que tanto el contenedor, la img, el código sea eficiente en recursos, y que la conversación sea fluida por eso estoy utilizando un modelo caro. se entiende ? analiza el requerimiento y no construyas nada hasta entender y tener planeado todo, desde la arquitectura hasta la experiencia de usuario , quiero algo sencillo pero eficiente , el código debe ser mantenible y escalable. hazme todas las preguntas que necesites ante de empezar a desarrollar"
- L2 (user decisions): users "por el momento yo, pero si veo que funciona muy bien puedo pensar en subirlo a un servidor o algo para que personas lo puedan utilizar, pero más adelante"; platform "Navegador de escritorio"; modes: all four, MVP "libre + role-play; después el resto"; correction "ose que termino de hablar, y ahí me corrije  y me responde"; persistence "Sí, con SQLite en un volumen"; precision "Alcanza con el modelo"; language "Todo en inglés"; backend "TypeScript (Node + Hono)"; frontend "Svelte + Vite + TS"; cost "Límite por sesión + corte por inactividad"; level "Elijo nivel (A2-C1) a mano, solo audio"; API "Free tier por ahora"; plan approved "Sí, arrancá con la Fase 1".
- L3 (closure evidence, 2026-12-17): `pnpm -r typecheck` exit 0; `pnpm -r test` 123 passed (shared 5, server 58, web 60), suite ~3 s. Image `talk-english:latest` 141 MB (alpine 3.23 + node binary); compose smoke with dummy key: health/config/scenarios/SPA fallback 200, invalid body 400, Gemini create 502 `upstream_error` (expected with dummy key), idle RAM 26 MiB/128 MiB, user node, read-only rootfs. Not verified: a real Gemini Live conversation (needs the user's key). Slice boundaries: one commit per task (5 commits, ~4.6k authored lines incl. ~1.4k tests); delivery shape to choose when publishing.
- L4 (verify, risk item 2): gentle-ai-verify verdict S10/S1/S9/S11 met, no blockers. Advisory 1 (0.0.0.0 outside Docker) fixed with HOST default 127.0.0.1; credential regression tests added (apps/server/src/http/credentials.test.ts, config.host.test.ts). Suite: 135 passed (shared 5, server 70, web 60), typecheck 0, image rebuilt and compose smoke healthy.
- L5 (user report + diagnosis, 2026-12-18): user screenshot "The tutor is unavailable — The tutor service failed: WebRTC SDP signaling request failed." Console: CORS "No 'Access-Control-Allow-Origin' header" + `net::ERR_FAILED` on `POST …/interactions/v1_…:webrtc`. Evidence: CORS preflight from `http://localhost:8787` is allowed (200, headers incl. user-agent/x-goog-api-client/x-goog-api-key); an invalid-token POST returns 400 WITH CORS headers; a real interaction + token POST to `:webrtc` returns **HTTP 502 HTML (Google "Server Error") without CORS headers** → Google-side WebRTC failure. Same key/model over WebSocket (`transport: "websocket"`, token auth): connected in 915 ms, tutor greeted ("Hello! Welcome to our English lesson…"), 225 audio chunks, transcripts, clean completion. Decision: add S14 / T7 automatic WebSocket fallback (agent-owned technical fix within S1).
- L6 (T7 evidence, 2026-12-18): worker added transport.ts (fallback decision), pcm.ts (PCM helpers), ws-audio.ts (capture/sender/playback/barge-in), LiveCall WebRTC→WebSocket fallback on the same interaction/token. Suite 189 passed (shared 5, server 70, web 114), typecheck 0, image rebuilt. Headless Chrome e2e (fake mic, 1 quota session): WebRTC signaling CORS/ERR_FAILED → "continuing the same interaction over WebSocket" → wss …/interactions/live connected → UI "Fallback connection · headphones recommended", tutor transcript "Hello! I am so happy to meet you. My name is Mark… could you tell me a little bit about your day…", End → summary. Not verified: real human speech, corrections and barge-in with a live microphone.
- L7 (verify, risk item 6, commit 740a347): gentle-ai-verify verdict S1/S13/S14 met; no blockers. SF1 (sender interval leaked when End during WebSocket connect) fixed with closed-guard after resume; A1 (suspended AudioContext under autoplay policy) fixed by resuming on the next pointerdown/keydown; regression tests apps/web/src/lib/live/ws-audio.test.ts (RED 2 failed → GREEN). Advisories A2–A5 accepted (no playback queue cap by design; background-tab catch-up bursts; ~100 ms zero gap after unmute; box-filter downsampling fine for speech). Suite 191 passed (shared 5, server 70, web 116), typecheck 0, build 0. Still unverified: real human speech, corrections and barge-in with a live mic.
- L8 (verify of 62c73b5): S14 met; should-fix F1 — real Chrome keeps AudioContext.resume() PENDING (not rejected) without user activation, so start() blocked forever and the WebSocket never connected; A6 — touch pointerdown grants no activation. Fix: resume raced with a 300 ms wait (never block), gesture listener on pointerdown/pointerup/touchend/keydown removed only once audio is running. Regression tests in ws-audio.test.ts (RED 2 failed → GREEN 4/4). Suite 193 passed (shared 5, server 70, web 118), typecheck 0, build 0.
