import { TURN_LEARNER_MAX, TURN_TUTOR_MAX } from "@talk-english/shared";
import type { TranscriptionType, TranscriptSource } from "./event-router.js";

/** One learner utterance and the tutor's full reply to it (S15). */
export interface Turn {
  learner: string;
  tutor: string;
}

/** Schedules `fn` after `ms`; returns a function that cancels it. */
export type ScheduleFn = (fn: () => void, ms: number) => () => void;

export interface TurnAccumulatorOptions {
  onTurn(turn: Turn): void;
  /** How long to wait after a tutor transcript stops for another fragment of the same reply. */
  quietMs?: number;
  schedule?: ScheduleFn;
}

const defaultSchedule: ScheduleFn = (fn, ms) => {
  const handle = setTimeout(fn, ms);
  return () => clearTimeout(handle);
};

/** Remembered transcript ids (source lookups and flushed ids); plenty for one reply window. */
const ID_MEMORY = 200;

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
/**
 * Duplex cuts replies off when the learner keeps talking ("Playing football", "It"). Such a
 * fragment (short and without terminal punctuation) holds no correction, but the extractor
 * reads one into it. A short complete sentence like "'Ate', not 'eated'." is kept.
 */
const MIN_TUTOR_WORDS = 4;
const isCutOffFragment = (text: string) => text.split(" ").length < MIN_TUTOR_WORDS && !/[.!?…]["'”’)\]]*$/.test(text);

/**
 * Pure turn segmentation over transcript events. Collects FINAL text per source; learner text
 * followed by tutor text forms a turn, emitted once the tutor has been quiet for `quietMs`
 * (Duplex splits replies into fragments, e.g. "Oh, nice." then the full reply), or immediately
 * when the learner speaks again or `flush()` is called. Turns missing either side are dropped
 * (e.g. the greeting).
 */
export class TurnAccumulator {
  readonly #onTurn: (turn: Turn) => void;
  readonly #quietMs: number;
  readonly #scheduleFn: ScheduleFn;
  /** Text of the current turn, keyed by transcript id, in arrival order. */
  #segments = new Map<string, { source: TranscriptSource; text: string }>();
  #sources = new Map<string, TranscriptSource>();
  /** Tutor transcripts started but not stopped yet. */
  #openTutor = new Set<string>();
  /** Transcripts that belonged to an already emitted/dropped turn; their late text is ignored. */
  #done = new Set<string>();
  #cancel: (() => void) | null = null;

  constructor({ onTurn, quietMs = 1500, schedule = defaultSchedule }: TurnAccumulatorOptions) {
    this.#onTurn = onTurn;
    this.#quietMs = quietMs;
    this.#scheduleFn = schedule;
  }

  start(id: string, source: TranscriptSource): void {
    this.#remember(id, source);
    if (source === "user") this.#learnerSpeaks();
    else if (!this.#done.has(id)) {
      this.#openTutor.add(id);
      this.#cancelTimer();
    }
  }

  delta(id: string, type: TranscriptionType, text: string, source?: TranscriptSource): void {
    const src = this.#sources.get(id) ?? source ?? "model";
    const known = this.#sources.has(id);
    this.#remember(id, src);
    if (src === "user" && text.trim()) this.#learnerSpeaks();
    if (type !== "final" || !text || this.#done.has(id)) return;

    if (src === "model") {
      if (!known) this.#openTutor.add(id);
      if (this.#openTutor.has(id)) this.#cancelTimer();
      else if (this.#cancel !== null) this.#schedule(); // late text of a stopped fragment
    }
    const segment = this.#segments.get(id);
    if (segment) segment.text += text;
    else this.#segments.set(id, { source: src, text });
  }

  stop(id: string): void {
    if ((this.#sources.get(id) ?? "model") !== "model") return;
    this.#openTutor.delete(id);
    if (this.#openTutor.size === 0 && this.#hasText("model")) this.#schedule();
  }

  /** Emits the pending turn now (call end). */
  flush(): void {
    this.#emit();
  }

  #learnerSpeaks(): void {
    if (this.#hasText("model")) this.#emit();
  }

  #emit(): void {
    this.#cancelTimer();
    const learner = this.#text("user").slice(-TURN_LEARNER_MAX);
    const tutor = this.#text("model").slice(0, TURN_TUTOR_MAX);
    if (learner && tutor && isCutOffFragment(tutor)) {
      // Drop the fragment and carry the learner text into the next turn.
      this.#retire((s) => s.source === "model");
      return;
    }
    for (const id of this.#segments.keys()) {
      this.#done.add(id);
      this.#openTutor.delete(id);
    }
    this.#segments.clear();
    trim(this.#done);
    if (learner && tutor) this.#onTurn({ learner, tutor });
  }

  #retire(match: (s: { source: TranscriptSource }) => boolean): void {
    for (const [id, s] of this.#segments) {
      if (!match(s)) continue;
      this.#done.add(id);
      this.#openTutor.delete(id);
      this.#segments.delete(id);
    }
    trim(this.#done);
  }

  #text(source: TranscriptSource): string {
    return clean(
      [...this.#segments.values()]
        .filter((s) => s.source === source)
        .map((s) => s.text)
        .join(" "),
    );
  }

  #hasText(source: TranscriptSource): boolean {
    return [...this.#segments.values()].some((s) => s.source === source && s.text.trim() !== "");
  }

  #schedule(): void {
    this.#cancelTimer();
    this.#cancel = this.#scheduleFn(() => {
      this.#cancel = null;
      this.#emit();
    }, this.#quietMs);
  }

  #cancelTimer(): void {
    this.#cancel?.();
    this.#cancel = null;
  }

  #remember(id: string, source: TranscriptSource): void {
    if (this.#sources.has(id)) return;
    this.#sources.set(id, source);
    trim(this.#sources);
  }
}

function trim(collection: Set<string> | Map<string, unknown>): void {
  while (collection.size > ID_MEMORY) {
    const oldest = collection.keys().next().value;
    if (oldest === undefined) return;
    collection.delete(oldest);
  }
}
