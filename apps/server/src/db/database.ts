import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const DB_FILE_NAME = "talk-english.db";

/** Ordered schema migrations; index + 1 is the resulting PRAGMA user_version. Append only. */
const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    level TEXT NOT NULL,
    scenario_id TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    duration_seconds INTEGER,
    end_reason TEXT
  );
  CREATE INDEX idx_sessions_started_at ON sessions(started_at);
  CREATE TABLE mistakes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    said TEXT NOT NULL,
    correct TEXT NOT NULL,
    tip TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_mistakes_session_id ON mistakes(session_id);
  CREATE INDEX idx_mistakes_correct ON mistakes(lower(correct));
  `,
];

export function databaseFile(dataDir: string): string {
  return join(dataDir, DB_FILE_NAME);
}

/** Open (and migrate) the SQLite database. Pass ":memory:" for an ephemeral database. */
export function openDatabase(location: string): DatabaseSync {
  if (location !== ":memory:") mkdirSync(dirname(location), { recursive: true });
  const db = new DatabaseSync(location);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  migrate(db);
  return db;
}

function migrate(db: DatabaseSync): void {
  const { user_version: current } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[version]!);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}
