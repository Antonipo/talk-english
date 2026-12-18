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
  readonly #recurring: StatementSync;

  constructor(db: DatabaseSync) {
    this.#insert = db.prepare(
      "INSERT INTO mistakes (session_id, category, said, correct, tip, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
    );
    this.#bySession = db.prepare("SELECT * FROM mistakes WHERE session_id = ? ORDER BY id");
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
