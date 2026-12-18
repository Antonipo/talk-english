import type { TranscriptionType, TranscriptSource } from "./event-router.js";

export interface TranscriptRow {
  id: string;
  source: TranscriptSource;
  /** Committed (final) text. */
  text: string;
  /** Latest uncommitted hypothesis, shown as a light preview. */
  interim: string;
  done: boolean;
}

/**
 * Pure transcript model keyed by transcript_id. Rows keep start order and only
 * the last `cap` rows are retained. `rows` is an immutable snapshot.
 */
export class Transcript {
  #rows = new Map<string, TranscriptRow>();
  #snapshot: readonly TranscriptRow[] = [];

  constructor(private readonly cap = 50) {}

  get rows(): readonly TranscriptRow[] {
    return this.#snapshot;
  }

  start(id: string, source: TranscriptSource): void {
    if (this.#rows.has(id)) return;
    this.#insert({ id, source, text: "", interim: "", done: false });
  }

  delta(id: string, type: TranscriptionType, text: string, source?: TranscriptSource): void {
    const row = this.#rows.get(id);
    if (!row) {
      this.#insert({
        id,
        source: source ?? "model",
        text: type === "final" ? text : "",
        interim: type === "interim" ? text : "",
        done: false,
      });
      return;
    }
    this.#replace(type === "final" ? { ...row, text: row.text + text, interim: "" } : { ...row, interim: text });
  }

  stop(id: string): void {
    const row = this.#rows.get(id);
    if (!row) return;
    this.#replace({ ...row, text: row.text + row.interim, interim: "", done: true });
  }

  #insert(row: TranscriptRow): void {
    this.#rows.set(row.id, row);
    while (this.#rows.size > this.cap) {
      const oldest = this.#rows.keys().next().value;
      if (oldest === undefined) break;
      this.#rows.delete(oldest);
    }
    this.#publish();
  }

  #replace(row: TranscriptRow): void {
    this.#rows.set(row.id, row); // Map keeps original insertion (start) order.
    this.#publish();
  }

  #publish(): void {
    this.#snapshot = [...this.#rows.values()];
  }
}
