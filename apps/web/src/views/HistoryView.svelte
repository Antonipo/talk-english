<script lang="ts">
  import type { SessionSummary } from "@talk-english/shared";
  import { onMount } from "svelte";
  import ErrorPanel from "../components/ErrorPanel.svelte";
  import { api } from "../lib/api/client.js";
  import { formatDate, formatDuration, friendlyError, type FriendlyError } from "../lib/format.js";
  import { go } from "../lib/state/app.svelte.js";

  let sessions = $state<SessionSummary[] | null>(null);
  let error = $state<FriendlyError | null>(null);

  onMount(() => {
    api.listSessions(20).then(
      (r) => (sessions = r.sessions),
      (err: unknown) => (error = friendlyError(err)),
    );
  });
</script>

<header>
  <button class="link" onclick={() => go({ name: "home" })}>← Home</button>
  <h1>History</h1>
</header>

{#if error}
  <ErrorPanel {error}><button class="link" onclick={() => go({ name: "home" })}>← Back home</button></ErrorPanel>
{:else if !sessions}
  <p class="muted" role="status">Loading sessions…</p>
{:else}
  <ol class="list">
    {#each sessions as s, i (s.id)}
      <li>
        <button class="row" onclick={() => go({ name: "summary", sessionId: s.id })}>
          <span class="n label">{String(sessions.length - i).padStart(2, "0")}</span>
          <span class="what">{s.mode === "roleplay" ? (s.scenarioTitle ?? "Role-play") : "Free conversation"}</span>
          <span class="label">{formatDate(s.startedAt)}</span>
          <span class="label">{s.level}</span>
          <span class="label">{formatDuration(s.durationSeconds)}</span>
          <span class="label">{s.mistakeCount} mistake{s.mistakeCount === 1 ? "" : "s"}</span>
        </button>
      </li>
    {:else}
      <li class="muted">No sessions yet. Start one from the home page.</li>
    {/each}
  </ol>
{/if}

<style>
  h1 {
    font-size: clamp(3rem, 10vw, 8rem);
    font-weight: 400;
    letter-spacing: -0.03em;
    line-height: 1;
    margin: 1rem 0 var(--space-element);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    border-top: 1px solid var(--line);
  }
  .row {
    all: unset;
    box-sizing: border-box;
    width: 100%;
    display: grid;
    grid-template-columns: 2.5rem minmax(10rem, 1fr) 11rem 2.5rem 6rem 7rem;
    gap: 1rem;
    align-items: baseline;
    padding: 1.1rem 0;
    border-bottom: 1px solid var(--line);
    cursor: pointer;
    transition: padding 0.3s var(--ease), color 0.2s var(--ease);
  }
  .row:hover {
    padding-left: 0.75rem;
  }
  .row:hover .what {
    color: var(--accent);
  }
  .row:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .what {
    font-size: 1.3rem;
  }
  @media (max-width: 760px) {
    .row {
      grid-template-columns: 2.5rem 1fr;
    }
    .row > :nth-child(n + 3) {
      grid-column: 2;
    }
  }
</style>
