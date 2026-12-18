<script lang="ts">
  import { app } from "./lib/state/app.svelte.js";
  import HistoryView from "./views/HistoryView.svelte";
  import HomeView from "./views/HomeView.svelte";
  import SessionView from "./views/SessionView.svelte";
  import SummaryView from "./views/SummaryView.svelte";

  const view = $derived(app.view);
</script>

<main>
  {#key view}
    <div class="page">
      {#if view.name === "home"}
        <HomeView />
      {:else if view.name === "session"}
        <SessionView setup={view.setup} />
      {:else if view.name === "summary"}
        <SummaryView sessionId={view.sessionId} notice={view.notice} />
      {:else}
        <HistoryView />
      {/if}
    </div>
  {/key}
</main>

<style>
  main {
    max-width: 78rem;
    margin: 0 auto;
    padding: clamp(2rem, 8vh, 5rem) var(--margin-x) var(--space-section);
  }
  .page {
    animation: page-in 0.7s var(--ease);
  }
  @keyframes page-in {
    from {
      opacity: 0;
      transform: translateY(1.25rem);
    }
  }
</style>
