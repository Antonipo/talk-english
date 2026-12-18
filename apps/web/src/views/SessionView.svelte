<script lang="ts">
  import { LEVEL_LABELS, type EndReason, type MistakeInput } from "@talk-english/shared";
  import { onMount } from "svelte";
  import Correction from "../components/Correction.svelte";
  import ErrorPanel from "../components/ErrorPanel.svelte";
  import { api } from "../lib/api/client.js";
  import { formatClock, friendlyError, type FriendlyError } from "../lib/format.js";
  import type { LiveCallError } from "../lib/live/errors.js";
  import type { LiveCall, LiveCallState, LiveTransport } from "../lib/live/live-call.js";
  import type { TranscriptRow } from "../lib/live/transcript.js";
  import type { Turn } from "../lib/live/turns.js";
  import { CorrectionList, type CorrectionItem } from "../lib/session/corrections.js";
  import { SessionGuard, type GuardSnapshot } from "../lib/session/guards.js";
  import { ensureConfig, go, type SessionSetup } from "../lib/state/app.svelte.js";

  let { setup }: { setup: SessionSetup } = $props();

  const SPEAKING_WINDOW_MS = 1200;
  /** On End, wait this long for in-flight turn extractions so the summary includes them. */
  const TURN_DRAIN_MS = 4000;

  let phase = $state<"starting" | "live" | "ending" | "failed">("starting");
  let callState = $state<LiveCallState>("connecting");
  let transport = $state<LiveTransport>("webrtc");
  let rows = $state.raw<readonly TranscriptRow[]>([]);
  let corrections = $state.raw<readonly CorrectionItem[]>([]);
  let muted = $state(false);
  let lastModelAt = $state(0);
  let now = $state(Date.now());
  let snap = $state<GuardSnapshot | null>(null);
  let error = $state<FriendlyError | null>(null);
  let scroller = $state<HTMLElement>();

  let sessionId: string | null = null;
  let call: LiveCall | null = null;
  let guard: SessionGuard | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let finishing = false;
  const correctionList = new CorrectionList(30);
  const pendingTurns = new Set<Promise<void>>();

  /** Both the report_mistake tool and the transcript extractor feed the panel; duplicates are dropped. */
  function showCorrections(mistakes: readonly MistakeInput[]): void {
    if (correctionList.add(mistakes)) corrections = correctionList.items;
  }

  /** Fire-and-forget (S15): a failed extraction is logged and never affects the call. */
  function submitTurn(id: string, turn: Turn): void {
    const p: Promise<void> = api
      .submitTurn(id, turn)
      .then((r) => showCorrections(r.mistakes))
      .catch((err: unknown) => console.warn("Could not extract corrections from the last turn", err))
      .finally(() => pendingTurns.delete(p));
    pendingTurns.add(p);
  }

  const speaking = $derived(phase === "live" && callState === "live" && now - lastModelAt < SPEAKING_WINDOW_MS);
  const status = $derived.by(() => {
    if (phase === "ending") return { key: "ending", text: "Ending…" };
    if (phase !== "live" || callState === "connecting") return { key: "connecting", text: "Connecting" };
    if (callState === "reconnecting") return { key: "connecting", text: "Reconnecting" };
    if (speaking) return { key: "speaking", text: "Tutor speaking" };
    return { key: "listening", text: muted ? "Muted" : "Listening" };
  });
  const title = $derived(setup.mode === "roleplay" ? (setup.scenarioTitle ?? "Role-play") : "Free conversation");

  function tick(): void {
    now = Date.now();
    if (guard) snap = guard.tick();
  }

  async function begin(): Promise<void> {
    try {
      // The Gemini SDK is only needed here: load it in parallel, off the main chunk.
      const liveModule = import("../lib/live/live-call.js");
      const config = await ensureConfig();
      const created = await api.createSession(
        setup.mode === "roleplay" ? { mode: "roleplay", level: setup.level, scenarioId: setup.scenarioId } : { mode: "free", level: setup.level },
      );
      sessionId = created.sessionId;
      guard = new SessionGuard({
        ...config,
        maxSessionMinutes: created.maxSessionMinutes,
        onEvent: (e) => {
          if (e.type === "end") void finish(e.reason);
        },
      });
      snap = guard.tick();
      const id = created.sessionId;
      const { LiveCall } = await liveModule;
      if (finishing) return;
      call = new LiveCall({
        interactionId: created.interactionId,
        authToken: created.authToken,
        persistMistake: (m) => api.reportMistake(id, m),
        handlers: {
          onState: (s) => (callState = s),
          onTransport: (t) => (transport = t),
          onTranscript: (r) => (rows = r),
          onUserActivity: () => guard?.noteUserSpeech(),
          onModelActivity: () => (lastModelAt = Date.now()),
          onMistake: (mistake) => showCorrections([mistake]),
          onTurn: (turn) => submitTurn(id, turn),
          onFatal: (reason: "error" | "disconnected", err: LiveCallError) => void finish(reason, friendlyError(err).message),
        },
      });
      await call.start();
      if (finishing) return;
      phase = "live";
      guard.start();
      timer = setInterval(tick, 250);
    } catch (err) {
      if (finishing) return;
      finishing = true;
      phase = "failed";
      error = friendlyError(err);
      call = null;
      if (sessionId) {
        api.endSession(sessionId, { durationSeconds: 0, endReason: "error" }).catch((e: unknown) => console.warn(e));
      }
    }
  }

  async function finish(reason: EndReason, notice?: string): Promise<void> {
    if (finishing) return;
    finishing = true;
    phase = "ending";
    clearInterval(timer);
    guard?.stop();
    const durationSeconds = guard?.tick().elapsedSeconds ?? 0;
    await call?.end(); // flushes the last turn into pendingTurns
    const id = sessionId;
    if (!id) return go({ name: "home" });
    if (pendingTurns.size > 0) {
      await Promise.race([Promise.allSettled([...pendingTurns]), new Promise((r) => setTimeout(r, TURN_DRAIN_MS))]);
    }
    try {
      await api.endSession(id, { durationSeconds, endReason: reason });
    } catch (err) {
      console.warn("Could not end session", err);
    }
    go({ name: "summary", sessionId: id, notice });
  }

  function toggleMute(): void {
    muted = !muted;
    call?.setMuted(muted);
  }

  /** Tab closed mid-session: complete the call and record the end without awaiting. */
  function onPageHide(): void {
    if (finishing || !sessionId) return;
    finishing = true;
    void call?.end();
    const body = JSON.stringify({ durationSeconds: guard?.tick().elapsedSeconds ?? 0, endReason: "disconnected" });
    navigator.sendBeacon(`/api/sessions/${encodeURIComponent(sessionId)}/end`, new Blob([body], { type: "application/json" }));
  }

  $effect(() => {
    void rows;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  });

  onMount(() => {
    void begin();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      clearInterval(timer);
      if (!finishing) void finish("user");
    };
  });
</script>

{#if error}
  <ErrorPanel {error}>
    <button class="link" onclick={() => go({ name: "home" })}>← Back home</button>
  </ErrorPanel>
{:else}
  <header class="bar">
    <p class="label">{title} · {LEVEL_LABELS[setup.level]}</p>
    <p class="label clock" aria-label="Time remaining">
      {snap ? formatClock(snap.remainingSeconds) : "--:--"} left
    </p>
  </header>

  <div class="stage">
    <div class="status" data-state={status.key} role="status" aria-live="polite">
      <span class="orb" aria-hidden="true"><span></span></span>
      <span class="status-text">{status.text}</span>
    </div>
    {#if transport === "websocket" && phase === "live"}
      <p class="label fallback" title="Google's WebRTC endpoint is unavailable, so this call uses a WebSocket connection.">
        Fallback connection · headphones recommended
      </p>
    {/if}

    <div class="controls">
      <button class="ghost" onclick={toggleMute} aria-pressed={muted} disabled={phase !== "live"}>
        {muted ? "Unmute" : "Mute"}
      </button>
      <button class="primary" onclick={() => finish("user")} disabled={phase === "ending"}>End session</button>
    </div>
  </div>

  {#if snap?.inactivityEndsIn != null}
    <p class="banner" role="alert">Still there? The session will end in {snap.inactivityEndsIn}s.</p>
  {/if}

  <div class="panes">
    <section aria-labelledby="t-title">
      <h2 id="t-title" class="label">Transcript</h2>
      <div class="transcript" bind:this={scroller}>
        {#each rows as row (row.id)}
          {#if row.text || row.interim}
            <p class="line {row.source}">
              <span class="who">{row.source === "user" ? "You" : "Tutor"}</span>
              <span>{row.text}<span class="interim">{row.interim}</span></span>
            </p>
          {/if}
        {:else}
          <p class="muted">The tutor will greet you first. Answer out loud when you are ready.</p>
        {/each}
      </div>
    </section>

    <section aria-labelledby="c-title">
      <h2 id="c-title" class="label">Corrections</h2>
      <div aria-live="polite" aria-relevant="additions">
        {#each corrections as c (c.key)}
          <div class="enter"><Correction mistake={c.mistake} /></div>
        {:else}
          <p class="muted">Corrections appear here as the tutor gives them.</p>
        {/each}
      </div>
    </section>
  </div>
{/if}

<style>
  .bar {
    display: flex;
    justify-content: space-between;
    border-bottom: 1px solid var(--line);
    padding-bottom: 1rem;
  }
  .clock {
    font-variant-numeric: tabular-nums;
  }
  .stage {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 2rem;
    padding: var(--space-element) 0;
  }
  .status {
    display: flex;
    align-items: center;
    gap: clamp(1rem, 3vw, 2.5rem);
  }
  .status-text {
    font-size: clamp(2.6rem, 7vw, 6rem);
    line-height: 1;
    letter-spacing: -0.02em;
  }
  .orb {
    position: relative;
    width: clamp(3.5rem, 7vw, 5.5rem);
    aspect-ratio: 1;
    border-radius: 50%;
    border: 1px solid var(--ink);
  }
  .orb span {
    position: absolute;
    inset: 30%;
    border-radius: 50%;
    background: var(--ink);
    transition: background 0.3s var(--ease), inset 0.3s var(--ease);
  }
  [data-state="connecting"] .orb {
    border-color: var(--line);
    border-top-color: var(--ink);
    animation: spin 1.1s var(--ease-io) infinite;
  }
  [data-state="connecting"] .orb span {
    inset: 45%;
  }
  [data-state="listening"] .orb span {
    animation: breathe 2.8s var(--ease-io) infinite;
  }
  [data-state="speaking"] .orb {
    border-color: var(--accent);
    animation: ripple 0.9s var(--ease) infinite;
  }
  [data-state="speaking"] .orb span {
    inset: 18%;
    background: var(--accent);
  }
  [data-state="speaking"] .status-text {
    color: var(--accent);
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @keyframes breathe {
    50% {
      transform: scale(0.7);
      opacity: 0.6;
    }
  }
  @keyframes ripple {
    from {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 35%, transparent);
    }
    to {
      box-shadow: 0 0 0 1.4rem transparent;
    }
  }
  .fallback {
    flex-basis: 100%;
    order: 3;
    margin: 0;
    color: var(--muted);
  }
  .controls {
    display: flex;
    gap: 1rem;
  }
  .banner {
    margin: 0 0 1.5rem;
    padding: 0.9rem 1.1rem;
    background: var(--ink);
    color: var(--bg);
    font-size: 1.05rem;
  }
  .panes {
    display: grid;
    grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
    gap: clamp(2rem, 5vw, 5rem);
  }
  .transcript {
    max-height: 52vh;
    overflow-y: auto;
    scroll-behavior: smooth;
    padding-right: 0.5rem;
  }
  .line {
    display: grid;
    grid-template-columns: 3.5rem 1fr;
    gap: 1rem;
    margin: 0 0 0.9rem;
    line-height: 1.5;
  }
  .who {
    font: 500 0.68rem/2.2 var(--mono);
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .line.user {
    font-size: 1.15rem;
  }
  .line.user .who {
    color: var(--accent);
  }
  .line.model {
    color: var(--muted);
  }
  .interim {
    opacity: 0.45;
  }
  .enter {
    animation: enter 0.6s var(--ease);
  }
  @keyframes enter {
    from {
      opacity: 0;
      transform: translateY(-0.6rem);
    }
  }
  @media (max-width: 860px) {
    .panes {
      grid-template-columns: 1fr;
    }
  }
</style>
