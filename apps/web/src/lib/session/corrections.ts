import type { MistakeInput } from "@talk-english/shared";

export interface CorrectionItem {
  key: number;
  mistake: MistakeInput;
}

/** Same identity the server uses to dedupe a session's mistakes: category + lower(trim(correct)). */
export const correctionKey = (m: MistakeInput): string => `${m.category}:${m.correct.trim().toLowerCase()}`;

/**
 * Corrections panel model: newest first, at most `cap` rows, and never the same correction twice
 * (the report_mistake tool and the transcript extractor may both report it).
 */
export class CorrectionList {
  #items: readonly CorrectionItem[] = [];
  readonly #seen = new Set<string>();
  #nextKey = 0;

  constructor(private readonly cap = 30) {}

  /** Immutable snapshot; replaced only when something was added. */
  get items(): readonly CorrectionItem[] {
    return this.#items;
  }

  /** Adds new corrections in order (the last one ends up on top). Returns true when any was added. */
  add(mistakes: readonly MistakeInput[]): boolean {
    const fresh: CorrectionItem[] = [];
    for (const mistake of mistakes) {
      const key = correctionKey(mistake);
      if (this.#seen.has(key)) continue;
      this.#seen.add(key);
      fresh.unshift({ key: this.#nextKey++, mistake });
    }
    if (fresh.length === 0) return false;
    this.#items = [...fresh, ...this.#items].slice(0, this.cap);
    return true;
  }
}
