<script lang="ts">
  import { LEVELS, LEVEL_LABELS, type RecurringMistake, type Scenario } from "@talk-english/shared";
  import { onMount } from "svelte";
  import Correction from "../components/Correction.svelte";
  import ErrorPanel from "../components/ErrorPanel.svelte";
  import { api } from "../lib/api/client.js";
  import { friendlyError, type FriendlyError } from "../lib/format.js";
  import { app, ensureConfig, go } from "../lib/state/app.svelte.js";

  let scenarios = $state<Scenario[]>([]);
  let recurring = $state<RecurringMistake[]>([]);
  let loading = $state(true);
  let error = $state<FriendlyError | null>(null);

  const selected = $derived(scenarios.find((s) => s.id === app.scenarioId));
  const canStart = $derived(!loading && !error && (app.mode === "free" || !!selected));

  async function load(): Promise<void> {
    loading = true;
    error = null;
    const [config, list, mistakes] = await Promise.allSettled([
      ensureConfig(),
      api.getScenarios(),
      api.getRecurringMistakes(5),
    ]);
    if (config.status === "rejected") error = friendlyError(config.reason);
    else if (list.status === "rejected") error = friendlyError(list.reason);
    if (list.status === "fulfilled") scenarios = list.value.scenarios;
    if (mistakes.status === "fulfilled") recurring = mistakes.value.mistakes;
    loading = false;
  }

  function start(): void {
    if (!canStart) return;
    go({
      name: "session",
      setup:
        app.mode === "roleplay" && selected
          ? { mode: "roleplay", level: app.level, scenarioId: selected.id, scenarioTitle: selected.title }
          : { mode: "free", level: app.level },
    });
  }

  onMount(() => void load());
</script>

<header class="masthead">
  <p class="label">Talk English · Spoken practice</p>
  <h1>Speak.<br /><em>Then</em> listen.</h1>
  <p class="lede">
    A live tutor that lets you finish, corrects your pronunciation, then keeps the conversation going.
  </p>
  <nav><button class="link" onclick={() => go({ name: "history" })}>History →</button></nav>
</header>

{#if error}
  <ErrorPanel {error}><button class="link" onclick={load}>Try again →</button></ErrorPanel>
{:else}
  <div class="grid">
    <section aria-labelledby="setup">
      <h2 id="setup" class="label">01 — Your level</h2>
      <div class="levels" role="radiogroup" aria-label="Level">
        {#each LEVELS as level (level)}
          <label class="choice">
            <input type="radio" name="level" value={level} bind:group={app.level} />
            <span>{LEVEL_LABELS[level]}</span>
          </label>
        {/each}
      </div>

      <h2 class="label">02 — Mode</h2>
      <div class="modes" role="radiogroup" aria-label="Mode">
        <label class="choice"><input type="radio" name="mode" value="free" bind:group={app.mode} /><span>Free conversation</span></label>
        <label class="choice"><input type="radio" name="mode" value="roleplay" bind:group={app.mode} /><span>Role-play</span></label>
      </div>

      {#if app.mode === "roleplay"}
        <h2 class="label">03 — Scenario</h2>
        <div class="scenarios" role="radiogroup" aria-label="Scenario">
          {#each scenarios as s (s.id)}
            <label class="scenario">
              <input type="radio" name="scenario" value={s.id} bind:group={app.scenarioId} />
              <span class="emoji" aria-hidden="true">{s.emoji}</span>
              <span class="title">{s.title}</span>
              <span class="desc">{s.description}</span>
            </label>
          {:else}
            <p class="muted">{loading ? "Loading scenarios…" : "No scenarios available."}</p>
          {/each}
        </div>
      {/if}

      <div class="start">
        <button class="primary" onclick={start} disabled={!canStart}>Start session →</button>
        <p class="note">
          Your microphone is captured only during a session.
          {#if app.config}Sessions last up to {app.config.maxSessionMinutes} minutes.{/if}
        </p>
      </div>
    </section>

    <aside aria-labelledby="recurring">
      <h2 id="recurring" class="label">Your recurring mistakes</h2>
      {#each recurring as m (m.category + m.correct)}
        <Correction mistake={m} count={m.count} />
      {:else}
        <p class="muted">{loading ? "Loading…" : "Nothing yet. Your tutor will review what you get wrong most."}</p>
      {/each}
    </aside>
  </div>
{/if}

<style>
  .masthead {
    padding-bottom: var(--space-block);
  }
  h1 {
    font-size: clamp(3.2rem, 10vw, 8.5rem);
    font-weight: 400;
    line-height: 0.95;
    letter-spacing: -0.03em;
    margin: 0.5rem 0 1.5rem;
  }
  h1 em {
    color: var(--accent);
  }
  .lede {
    max-width: 30rem;
    color: var(--muted);
  }
  .grid {
    display: grid;
    grid-template-columns: minmax(0, 7fr) minmax(0, 4fr);
    gap: clamp(2rem, 7vw, 7rem);
  }
  section h2 {
    margin: 2.5rem 0 1rem;
  }
  section h2:first-child {
    margin-top: 0;
  }
  .levels,
  .modes {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 2rem;
  }
  .choice,
  .scenario {
    position: relative;
  }
  .choice input,
  .scenario input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .choice span {
    display: inline-block;
    padding: 0.5rem 0;
    font-size: 1.2rem;
    color: var(--muted);
    border-bottom: 1px solid transparent;
    cursor: pointer;
    transition: color 0.2s var(--ease), border-color 0.2s var(--ease);
  }
  .choice input:checked + span {
    color: var(--ink);
    border-color: var(--accent);
  }
  .choice input:focus-visible + span,
  .scenario:has(input:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }
  .scenarios {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
    gap: 1px;
    background: var(--line);
    border: 1px solid var(--line);
  }
  .scenario {
    display: grid;
    gap: 0.3rem;
    padding: 1.1rem;
    background: var(--bg);
    cursor: pointer;
    transition: background 0.2s var(--ease);
  }
  .scenario:hover {
    background: var(--bg-soft);
  }
  .scenario:has(input:checked) {
    background: var(--ink);
    color: var(--bg);
  }
  .scenario:has(input:checked) .desc {
    color: inherit;
    opacity: 0.75;
  }
  .emoji {
    font-size: 1.4rem;
  }
  .title {
    font-size: 1.15rem;
  }
  .desc {
    font-size: 0.9rem;
    color: var(--muted);
  }
  .start {
    margin-top: var(--space-element);
  }
  .note {
    margin-top: 1rem;
    font-size: 0.85rem;
    color: var(--muted);
  }
  aside {
    border-left: 1px solid var(--line);
    padding-left: clamp(1.25rem, 3vw, 2.5rem);
  }
  @media (max-width: 860px) {
    .grid {
      grid-template-columns: 1fr;
    }
    aside {
      border-left: 0;
      padding-left: 0;
    }
  }
</style>
