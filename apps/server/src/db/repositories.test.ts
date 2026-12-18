import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, databaseFile } from "./database.js";
import { SessionRepository } from "./session-repository.js";
import { MistakeRepository } from "./mistake-repository.js";

let db: DatabaseSync;
let sessions: SessionRepository;
let mistakes: MistakeRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  sessions = new SessionRepository(db);
  mistakes = new MistakeRepository(db);
});
afterEach(() => db.close());

const start = (id: string, startedAt: string, scenarioId: string | null = null) =>
  sessions.insert({ id, mode: scenarioId ? "roleplay" : "free", level: "B1", scenarioId, startedAt });

describe("openDatabase", () => {
  it("creates the data dir and the file, and migrates idempotently", () => {
    const dir = mkdtempSync(join(tmpdir(), "talk-english-db-"));
    try {
      const file = databaseFile(join(dir, "nested"));
      const a = openDatabase(file);
      a.close();
      expect(existsSync(file)).toBe(true);
      const b = openDatabase(file);
      expect((b.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBeGreaterThan(0);
      expect((b.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
      expect((b.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys).toBe(1);
      b.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("SessionRepository", () => {
  it("inserts, finds and ends a session", () => {
    start("s1", "2026-01-01T10:00:00.000Z", "airport");
    expect(sessions.findById("s1")).toEqual({
      id: "s1",
      mode: "roleplay",
      level: "B1",
      scenarioId: "airport",
      startedAt: "2026-01-01T10:00:00.000Z",
      endedAt: null,
      durationSeconds: null,
      endReason: null,
      mistakeCount: 0,
    });
    expect(sessions.end("s1", { endedAt: "2026-01-01T10:05:00.000Z", durationSeconds: 300, endReason: "user" })).toBe(true);
    const ended = sessions.findById("s1");
    expect(ended?.endedAt).toBe("2026-01-01T10:05:00.000Z");
    expect(ended?.durationSeconds).toBe(300);
    expect(ended?.endReason).toBe("user");
  });

  it("does not end a session twice and reports unknown ids", () => {
    start("s1", "2026-01-01T10:00:00.000Z");
    sessions.end("s1", { endedAt: "2026-01-01T10:05:00.000Z", durationSeconds: 300, endReason: "user" });
    expect(sessions.end("s1", { endedAt: "2026-01-01T11:00:00.000Z", durationSeconds: 999, endReason: "error" })).toBe(false);
    expect(sessions.findById("s1")?.durationSeconds).toBe(300);
    expect(sessions.findById("nope")).toBeUndefined();
  });

  it("lists newest first with mistake counts and honours the limit", () => {
    start("old", "2026-01-01T10:00:00.000Z");
    start("new", "2026-01-02T10:00:00.000Z");
    start("mid", "2026-01-01T12:00:00.000Z");
    mistakes.insert("mid", { category: "grammar", said: "a", correct: "b", tip: "c" }, "2026-01-01T12:01:00.000Z");
    mistakes.insert("mid", { category: "grammar", said: "d", correct: "e", tip: "f" }, "2026-01-01T12:02:00.000Z");
    const list = sessions.list(10);
    expect(list.map((s) => s.id)).toEqual(["new", "mid", "old"]);
    expect(list[1]?.mistakeCount).toBe(2);
    expect(sessions.list(1).map((s) => s.id)).toEqual(["new"]);
  });
});

describe("MistakeRepository", () => {
  it("inserts and lists mistakes of a session in order", () => {
    start("s1", "2026-01-01T10:00:00.000Z");
    const m = mistakes.insert(
      "s1",
      { category: "pronunciation", said: "tree", correct: "three", tip: "Tongue between teeth." },
      "2026-01-01T10:01:00.000Z",
    );
    expect(m).toEqual({
      id: expect.any(Number),
      sessionId: "s1",
      category: "pronunciation",
      said: "tree",
      correct: "three",
      tip: "Tongue between teeth.",
      createdAt: "2026-01-01T10:01:00.000Z",
    });
    mistakes.insert("s1", { category: "grammar", said: "he go", correct: "he goes", tip: "Add -s." }, "2026-01-01T10:02:00.000Z");
    expect(mistakes.listBySession("s1").map((x) => x.correct)).toEqual(["three", "he goes"]);
  });

  it("insertIfAbsent dedupes per session by category + case/whitespace-insensitive correct form", () => {
    start("s1", "2026-01-01T10:00:00.000Z");
    start("s2", "2026-01-01T11:00:00.000Z");
    const at = "2026-01-01T10:01:00.000Z";
    const first = mistakes.insertIfAbsent("s1", { category: "grammar", said: "we go", correct: "we went", tip: "Past tense." }, at);
    expect(first.created).toBe(true);
    expect(first.mistake).toMatchObject({ sessionId: "s1", correct: "we went" });

    const dup = mistakes.insertIfAbsent("s1", { category: "grammar", said: "we goes", correct: "  We WENT ", tip: "Other tip." }, at);
    expect(dup).toEqual({ mistake: first.mistake, created: false });
    expect(mistakes.listBySession("s1")).toHaveLength(1);

    // Same correct form in another category or another session is not a duplicate.
    expect(mistakes.insertIfAbsent("s1", { category: "vocabulary", said: "we go", correct: "we went", tip: "t" }, at).created).toBe(true);
    expect(mistakes.insertIfAbsent("s2", { category: "grammar", said: "we go", correct: "we went", tip: "t" }, at).created).toBe(true);
    expect(mistakes.listBySession("s1")).toHaveLength(2);
    expect(mistakes.listBySession("s2")).toHaveLength(1);
  });

  it("rejects mistakes for unknown sessions (foreign key)", () => {
    expect(() =>
      mistakes.insert("ghost", { category: "grammar", said: "a", correct: "b", tip: "c" }, "2026-01-01T10:00:00.000Z"),
    ).toThrow();
  });

  it("groups recurring mistakes by category + case-insensitive correct form, count desc then most recent", () => {
    start("s1", "2026-01-01T10:00:00.000Z");
    const add = (category: "pronunciation" | "grammar" | "vocabulary", said: string, correct: string, tip: string, at: string) =>
      mistakes.insert("s1", { category, said, correct, tip }, at);
    add("pronunciation", "tree", "three", "old tip", "2026-01-01T10:01:00.000Z");
    add("grammar", "he go", "he goes", "Add -s.", "2026-01-01T10:02:00.000Z");
    add("pronunciation", "free", "Three", "latest tip", "2026-01-01T10:03:00.000Z");
    add("vocabulary", "make a photo", "take a photo", "Use take.", "2026-01-01T10:04:00.000Z");
    add("grammar", "three", "three", "same text, other category", "2026-01-01T10:05:00.000Z");

    const r = mistakes.recurring(10);
    expect(r[0]).toEqual({ category: "pronunciation", correct: "Three", said: "free", tip: "latest tip", count: 2 });
    // Ties (count 1) ordered by most recent first.
    expect(r.slice(1).map((x) => `${x.category}:${x.correct}`)).toEqual([
      "grammar:three",
      "vocabulary:take a photo",
      "grammar:he goes",
    ]);
    expect(mistakes.recurring(2)).toHaveLength(2);
    expect(new MistakeRepository(openDatabase(":memory:")).recurring(5)).toEqual([]);
  });
});
