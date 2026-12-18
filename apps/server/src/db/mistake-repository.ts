import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { Mistake, MistakeCategory, MistakeInput, RecurringMistake } from "@talk-english/shared";

interface MistakeRow {
  id: number;
  session_id: string;
  category: string;
  said: string;
  correct: string;
  tip: string;
  created_at: string;
}

interface RecurringRow {
  category: string;
  correct: string;
  said: string;
  tip: string;
  count: number;
}

export class MistakeRepository {
  readonly #insert: StatementSync;
  readonly #bySession: StatementSync;
  readonly #duplicate: StatementSync;
  readonly #recurring: StatementSync;

  constructor(db: DatabaseSync) {
    this.#insert = db.prepare(
      "INSERT INTO mistakes (session_id, category, said, correct, tip, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
    );
    this.#bySession = db.prepare("SELECT * FROM mistakes WHERE session_id = ? ORDER BY id");
    this.#duplicate = db.prepare(
      "SELECT * FROM mistakes WHERE session_id = ? AND category = ? AND lower(trim(correct)) = lower(trim(?)) ORDER BY id LIMIT 1",
    );
    // SQLite "bare column" semantics: with MAX(id), the other non-aggregated columns
    // come from the row holding the max, i.e. the latest occurrence of each group.
    this.#recurring = db.prepare(`
      SELECT category, correct, said, tip, COUNT(*) AS count, MAX(id) AS last_id
      FROM mistakes
      GROUP BY category, lower(correct)
      ORDER BY count DESC, last_id DESC
      LIMIT ?`);
  }

  /** Throws if the session does not exist (foreign key). */
  insert(sessionId: string, m: MistakeInput, createdAt: string): Mistake {
    return toMistake(this.#insert.get(sessionId, m.category, m.said, m.correct, m.tip, createdAt) as unknown as MistakeRow);
  }

  /**
   * Inserts unless the session already has the same correction (category + case/whitespace-insensitive
   * `correct`), in which case the existing row is returned. node:sqlite is synchronous, so the check
   * and the insert cannot interleave with another request.
   */
  insertIfAbsent(sessionId: string, m: MistakeInput, createdAt: string): { mistake: Mistake; created: boolean } {
    // SAFETY: SELECT * on `mistakes` yields exactly the MistakeRow columns, or undefined when no row matches.
    const existing = this.#duplicate.get(sessionId, m.category, m.correct) as unknown as MistakeRow | undefined;
    if (existing) return { mistake: toMistake(existing), created: false };
    return { mistake: this.insert(sessionId, m, createdAt), created: true };
  }

  listBySession(sessionId: string): Mistake[] {
    return (this.#bySession.all(sessionId) as unknown as MistakeRow[]).map(toMistake);
  }

  /** Most frequent mistakes across all sessions, most recent first on ties. */
  recurring(limit: number): RecurringMistake[] {
    return (this.#recurring.all(limit) as unknown as RecurringRow[]).map((r) => ({
      category: r.category as MistakeCategory,
      correct: r.correct,
      said: r.said,
      tip: r.tip,
      count: r.count,
    }));
  }
}

function toMistake(r: MistakeRow): Mistake {
  return {
    id: r.id,
    sessionId: r.session_id,
    category: r.category as MistakeCategory,
    said: r.said,
    correct: r.correct,
    tip: r.tip,
    createdAt: r.created_at,
  };
}
