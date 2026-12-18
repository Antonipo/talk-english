import type { AppConfig } from "@talk-english/shared";

export type GuardEndReason = "inactivity" | "time_limit";

export type GuardEvent =
  | { type: "warn"; secondsLeft: number }
  | { type: "warn_cleared" }
  | { type: "end"; reason: GuardEndReason };

export interface GuardSnapshot {
  elapsedSeconds: number;
  remainingSeconds: number;
  /** Seconds until the inactivity auto-end while the warning is active, else null. */
  inactivityEndsIn: number | null;
}

export interface SessionGuardOptions extends AppConfig {
  now?: () => number;
  onEvent?: (event: GuardEvent) => void;
}

/**
 * Pure cost guard: session time limit plus inactivity warning/auto-end.
 * Drive it with `tick()` from a timer; the clock is injectable for tests.
 */
export class SessionGuard {
  readonly #opts: SessionGuardOptions;
  readonly #now: () => number;
  #startedAt: number | null = null;
  #stoppedAt: number | null = null;
  #lastSpeech = 0;
  #warning = false;
  #ended = false;

  constructor(opts: SessionGuardOptions) {
    this.#opts = opts;
    this.#now = opts.now ?? Date.now;
  }

  get ended(): boolean {
    return this.#ended;
  }

  start(): void {
    if (this.#startedAt !== null) return;
    this.#startedAt = this.#now();
    this.#lastSpeech = this.#startedAt;
  }

  /** Any user transcript activity (interim included) counts as speech. */
  noteUserSpeech(): void {
    if (this.#startedAt === null || this.#stopped) return;
    this.#lastSpeech = this.#now();
    if (this.#warning) {
      this.#warning = false;
      this.#opts.onEvent?.({ type: "warn_cleared" });
    }
  }

  /** Freezes the guard (session is ending); no further events. */
  stop(): void {
    if (this.#stoppedAt === null) this.#stoppedAt = this.#now();
  }

  get #stopped(): boolean {
    return this.#ended || this.#stoppedAt !== null;
  }

  tick(): GuardSnapshot {
    const maxSeconds = this.#opts.maxSessionMinutes * 60;
    if (this.#startedAt === null) {
      return { elapsedSeconds: 0, remainingSeconds: maxSeconds, inactivityEndsIn: null };
    }
    const now = this.#stoppedAt ?? this.#now();
    const elapsedMs = now - this.#startedAt;
    const elapsedSeconds = Math.floor(elapsedMs / 1000);
    const remainingSeconds = Math.max(0, maxSeconds - elapsedSeconds);
    const silentSeconds = (now - this.#lastSpeech) / 1000;
    const endAt = this.#opts.inactivityEndSeconds;
    const inactivityEndsIn = () => Math.max(0, Math.ceil(endAt - silentSeconds));

    if (!this.#stopped) {
      if (elapsedMs >= maxSeconds * 1000) {
        this.#end("time_limit");
      } else if (silentSeconds >= endAt) {
        this.#end("inactivity");
      } else if (silentSeconds >= this.#opts.inactivityWarnSeconds && !this.#warning) {
        this.#warning = true;
        this.#opts.onEvent?.({ type: "warn", secondsLeft: inactivityEndsIn() });
      }
    }

    return {
      elapsedSeconds,
      remainingSeconds,
      inactivityEndsIn: this.#warning && !this.#ended ? inactivityEndsIn() : null,
    };
  }

  #end(reason: GuardEndReason): void {
    this.#ended = true;
    this.#warning = false;
    this.#opts.onEvent?.({ type: "end", reason });
  }
}
