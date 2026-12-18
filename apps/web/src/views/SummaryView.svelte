<script lang="ts">
  import { LEVEL_LABELS, MISTAKE_CATEGORIES, type SessionDetail } from "@talk-english/shared";
  import { onMount } from "svelte";
  import Correction from "../components/Correction.svelte";
  import ErrorPanel from "../components/ErrorPanel.svelte";
  import { api } from "../lib/api/client.js";
  import { CATEGORY_LABELS, END_REASON_LABELS, formatDate, formatDuration, friendlyError, type FriendlyError } from "../lib/format.js";
  import { go } from "../lib/state/app.svelte.js";

  let { sessionId, notice }: { sessionId: string; notice?: string } = $props();

  let detail = $state<SessionDetail | null>(null);
  let error = $state<FriendlyError | null>(null);

  const groups = $derived(
    MISTAKE_CATEGORIES.map((category) => ({
      category,
      items: detail?.mistakes.filter((m) => m.category === category) ?? [],
    })).filter((g) => g.items.length > 0),
  );

  onMount(() => {
    api.getSession(sessionId).then(
      (d) => (detail = d),
      (err: unknown) => (error = friendlyError(err)),
    );
  });
</script>

{#snippet actions()}
  <button class="primary" onclick={() => go({ name: "home" })}>New session →</button>
  <button class="link" onclick={() => go({ name: "history" })}>History</button>
{/snippet}

{#if error}
  <ErrorPanel {error}>{@render actions()}</ErrorPanel>
{:else if !detail}
  <p class="muted" role="status">Loading summary…</p>
{:else}
  <header>
    <p class="label">Session summary · {formatDate(detail.startedAt)}</p>
    <h1>{detail.mistakeCount === 0 ? "Clean run." : `${detail.mistakeCount} correction${detail.mistakeCount === 1 ? "" : "s"}.`}</h1>
    {#if notice}<p class="notice" role="alert">{notice}</p>{/if}
    <dl class="facts">
      <div><dt class="label">Duration</dt><dd>{formatDuration(detail.durationSeconds)}</dd></div>
      <div><dt class="label">Ended</dt><dd>{detail.endReason ? END_REASON_LABELS[detail.endReason] : "—"}</dd></div>
      <div><dt class="label">Mode</dt><dd>{detail.mode === "roleplay" ? (detail.scenarioTitle ?? "Role-play") : "Free conversation"}</dd></div>
      <div><dt class="label">Level</dt><dd>{LEVEL_LABELS[detail.level]}</dd></div>
    </dl>
  </header>

  {#each groups as g (g.category)}
    <section class="group">
      <h2 class="label">{CATEGORY_LABELS[g.category]} · {g.items.length}</h2>
      {#each g.items as m (m.id)}<Correction mistake={m} />{/each}
    </section>
  {:else}
    <p class="muted">No corrections in this session.</p>
  {/each}

  <div class="actions">{@render actions()}</div>
{/if}

<style>
  h1 {
    font-size: clamp(3rem, 9vw, 7rem);
    font-weight: 400;
    letter-spacing: -0.03em;
    line-height: 1;
    margin: 0.5rem 0 2rem;
  }
  .notice {
    color: var(--accent);
    max-width: 40rem;
  }
  .facts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
    gap: 1.5rem;
    margin: 0 0 var(--space-block);
    padding-top: 1.25rem;
    border-top: 1px solid var(--line);
  }
  dd {
    margin: 0.4rem 0 0;
    font-size: 1.2rem;
  }
  .group {
    max-width: 44rem;
    margin-bottom: 2.5rem;
  }
  .actions {
    display: flex;
    gap: 2rem;
    align-items: center;
    margin-top: var(--space-element);
  }
</style>
