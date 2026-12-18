import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { EndReason, Level, Mode, SessionSummary } from "@talk-english/shared";

/** A stored session; the scenario title is resolved by the service from the catalog. */
export type SessionRecord = Omit<SessionSummary, "scenarioTitle">;

export interface NewSession {
  id: string;
  mode: Mode;
  level: Level;
  scenarioId: string | null;
  startedAt: string;
}

export interface SessionEnd {
  endedAt: string;
  durationSeconds: number;
  endReason: EndReason;
}

interface SessionRow {
  id: string;
  mode: string;
  level: string;
  scenario_id: string | null;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  end_reason: string | null;
  mistake_count: number;
}

const SELECT = `
  SELECT s.*, (SELECT COUNT(*) FROM mistakes m WHERE m.session_id = s.id) AS mistake_count
  FROM sessions s`;

export class SessionRepository {
  readonly #insert: StatementSync;
  readonly #end: StatementSync;
  readonly #byId: StatementSync;
  readonly #list: StatementSync;

  constructor(db: DatabaseSync) {
    this.#insert = db.prepare(
      "INSERT INTO sessions (id, mode, level, scenario_id, started_at) VALUES (?, ?, ?, ?, ?)",
    );
    this.#end = db.prepare(
      "UPDATE sessions SET ended_at = ?, duration_seconds = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL",
    );
    this.#byId = db.prepare(`${SELECT} WHERE s.id = ?`);
    this.#list = db.prepare(`${SELECT} ORDER BY s.started_at DESC, s.rowid DESC LIMIT ?`);
  }

  insert(s: NewSession): void {
    this.#insert.run(s.id, s.mode, s.level, s.scenarioId, s.startedAt);
  }

  /** Marks the session as ended. Returns false if it is unknown or was already ended. */
  end(id: string, e: SessionEnd): boolean {
    return Number(this.#end.run(e.endedAt, e.durationSeconds, e.endReason, id).changes) > 0;
  }

  findById(id: string): SessionRecord | undefined {
    const row = this.#byId.get(id) as SessionRow | undefined;
    return row && toRecord(row);
  }

  /** Newest first. */
  list(limit: number): SessionRecord[] {
    return (this.#list.all(limit) as unknown as SessionRow[]).map(toRecord);
  }
}

function toRecord(r: SessionRow): SessionRecord {
  return {
    id: r.id,
    mode: r.mode as Mode,
    level: r.level as Level,
    scenarioId: r.scenario_id,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    durationSeconds: r.duration_seconds,
    endReason: r.end_reason as EndReason | null,
    mistakeCount: r.mistake_count,
  };
}
