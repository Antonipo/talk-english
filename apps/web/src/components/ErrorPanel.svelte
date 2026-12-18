<script lang="ts">
  import type { Snippet } from "svelte";
  import type { FriendlyError } from "../lib/format.js";

  let { error, children }: { error: FriendlyError; children?: Snippet } = $props();
</script>

<section class="error" role="alert">
  <p class="label">Problem</p>
  <h2>{error.title}</h2>
  <p class="message">{error.message}</p>
  {#if children}<div class="actions">{@render children()}</div>{/if}
</section>

<style>
  .error {
    max-width: 36rem;
    padding: 2rem 0;
    border-top: 2px solid var(--accent);
  }
  h2 {
    margin: 0.25rem 0 0.75rem;
    font-size: clamp(1.8rem, 4vw, 2.6rem);
    font-weight: 400;
    line-height: 1.1;
  }
  .message {
    margin: 0;
    color: var(--muted);
  }
  .actions {
    display: flex;
    gap: 1.5rem;
    margin-top: 1.5rem;
  }
</style>
