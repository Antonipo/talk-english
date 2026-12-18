<script lang="ts">
  import type { MistakeInput } from "@talk-english/shared";
  import { CATEGORY_LABELS } from "../lib/format.js";

  let { mistake, count }: { mistake: MistakeInput; count?: number } = $props();
</script>

<article class="correction">
  <p class="meta">
    <span class="badge" data-category={mistake.category}>{CATEGORY_LABELS[mistake.category]}</span>
    {#if count}<span class="count">× {count}</span>{/if}
  </p>
  <p class="pair">
    <s class="said">{mistake.said}</s>
    <span class="arrow" aria-label="should be">→</span>
    <strong class="right">{mistake.correct}</strong>
  </p>
  <p class="tip">{mistake.tip}</p>
</article>

<style>
  .correction {
    padding: 1.1rem 0 1.2rem;
    border-top: 1px solid var(--line);
  }
  .meta {
    display: flex;
    gap: 0.75rem;
    align-items: baseline;
    margin: 0 0 0.4rem;
  }
  .badge,
  .count {
    font: 500 0.68rem/1 var(--mono);
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .badge[data-category="pronunciation"] {
    color: var(--accent);
  }
  .pair {
    margin: 0;
    font-size: 1.35rem;
    line-height: 1.3;
  }
  .said {
    color: var(--muted);
    text-decoration-thickness: 1px;
  }
  .arrow {
    color: var(--muted);
    margin: 0 0.4em;
  }
  .right {
    font-weight: 600;
  }
  .tip {
    margin: 0.35rem 0 0;
    font-size: 0.95rem;
    color: var(--muted);
    font-style: italic;
  }
</style>
