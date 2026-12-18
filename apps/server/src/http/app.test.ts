import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ApiError, CreateSessionResponse, Mistake, SessionDetail, SessionSummary } from "@talk-english/shared";
import { createApp } from "./app.js";
import { openDatabase } from "../db/database.js";
import { SessionRepository } from "../db/session-repository.js";
import { MistakeRepository } from "../db/mistake-repository.js";
import { loadScenarioCatalog } from "../content/scenario-catalog.js";
import { SessionService } from "../services/session-service.js";
import { QuotaExceededError, UpstreamError } from "../errors.js";
import type { LiveSessionGateway } from "../gemini/live-session-gateway.js";

const CONTENT_DIR = resolve(import.meta.dirname, "../../../../content");
const catalog = loadScenarioCatalog(CONTENT_DIR);

class FakeGateway implements LiveSessionGateway {
  calls: { systemInstruction: string; expireTime: Date }[] = [];
  failWith: Error | null = null;
  async createSession(input: { systemInstruction: string; expireTime: Date }) {
    this.calls.push(input);
    if (this.failWith) throw this.failWith;
    return { interactionId: `int-${this.calls.length}`, authToken: "tok", expiresAt: input.expireTime.toISOString() };
  }
}

let db: DatabaseSync;
let gateway: FakeGateway;
let app: ReturnType<typeof createApp>;
let logs: string[];
const temps: string[] = [];

function build(staticDir?: string) {
  const service = new SessionService({
    sessions: new SessionRepository(db),
    mistakes: new MistakeRepository(db),
    catalog,
    gateway,
    extractor: { extract: async () => [] },
    maxSessionMinutes: 20,
  });
  return createApp({
    service,
    catalog,
    appConfig: { maxSessionMinutes: 20, inactivityWarnSeconds: 30, inactivityEndSeconds: 45 },
    staticDir,
    log: (m) => logs.push(m),
  });
}

beforeEach(() => {
  db = openDatabase(":memory:");
  gateway = new FakeGateway();
  logs = [];
  app = build();
});
afterEach(() => {
  db.close();
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const json = (body: unknown, init: RequestInit = {}): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
  ...init,
});
const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

async function createSession(body: unknown = { mode: "free", level: "B1" }) {
  const res = await app.request("/api/sessions", json(body));
  return { res, body: (await res.json()) as CreateSessionResponse & ApiError };
}

const validMistake = { category: "pronunciation", said: "tree", correct: "three", tip: "Tongue between teeth." };

describe("GET endpoints", () => {
  it("health", async () => {
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("config", async () => {
    const res = await app.request("/api/config");
    expect(await res.json()).toEqual({ maxSessionMinutes: 20, inactivityWarnSeconds: 30, inactivityEndSeconds: 45 });
  });

  it("scenarios", async () => {
    const res = await app.request("/api/scenarios");
    const body = (await res.json()) as { scenarios: { id: string }[] };
    expect(body.scenarios.map((s) => s.id)).toEqual(catalog.list().map((s) => s.id));
  });

  it("unknown api route is a JSON 404", async () => {
    const res = await app.request("/api/nope");
    expect(res.status).toBe(404);
    expect(((await res.json()) as ApiError).error.code).toBe("not_found");
  });
});

describe("POST /api/sessions", () => {
  it("creates a free session: 201, shape, row stored, gateway got prompt and expiry", async () => {
    const before = Date.now();
    const { res, body } = await createSession({ mode: "free", level: "B2" });
    expect(res.status).toBe(201);
    expect(body).toEqual({
      sessionId: expect.any(String),
      interactionId: "int-1",
      authToken: "tok",
      expiresAt: expect.any(String),
      maxSessionMinutes: 20,
    });
    expect(Object.keys(body)).not.toContain("apiKey");
    expect(count("sessions")).toBe(1);
    const detail = (await (await app.request(`/api/sessions/${body.sessionId}`)).json()) as SessionDetail;
    expect(detail).toMatchObject({ id: body.sessionId, mode: "free", level: "B2", scenarioId: null, endedAt: null, mistakes: [] });

    const call = gateway.calls[0]!;
    expect(call.systemInstruction).toContain("Model interruption frequency: LOW.");
    expect(call.systemInstruction).toContain("CEFR B2");
    const expected = before + 25 * 60_000;
    expect(Math.abs(call.expireTime.getTime() - expected)).toBeLessThan(5_000);
  });

  it("creates a roleplay session with the scenario in the prompt", async () => {
    const { res, body } = await createSession({ mode: "roleplay", level: "A2", scenarioId: "airport" });
    expect(res.status).toBe(201);
    expect(gateway.calls[0]!.systemInstruction).toContain(catalog.get("airport")!.tutorRole);
    const list = (await (await app.request("/api/sessions")).json()) as { sessions: SessionSummary[] };
    expect(list.sessions[0]).toMatchObject({ id: body.sessionId, scenarioId: "airport", scenarioTitle: "At the airport" });
  });

  it("includes recurring mistakes from earlier sessions in the next prompt", async () => {
    const first = await createSession();
    await app.request(`/api/sessions/${first.body.sessionId}/mistakes`, json(validMistake));
    await createSession();
    expect(gateway.calls[1]!.systemInstruction).toContain('"three"');
  });

  it("400 for roleplay without scenario, no gateway call, no row", async () => {
    const { res, body } = await createSession({ mode: "roleplay", level: "B1" });
    expect(res.status).toBe(400);
    expect(body.error.code).toBe("invalid_request");
    expect(body.error.message).toMatch(/scenarioId/);
    expect(gateway.calls).toHaveLength(0);
    expect(count("sessions")).toBe(0);
  });

  it("400 for invalid level and for malformed JSON", async () => {
    expect((await createSession({ mode: "free", level: "Z9" })).res.status).toBe(400);
    const res = await app.request("/api/sessions", json("{oops"));
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiError).error.code).toBe("invalid_request");
  });

  it("404 for an unknown scenario", async () => {
    const { res, body } = await createSession({ mode: "roleplay", level: "B1", scenarioId: "moon-base" });
    expect(res.status).toBe(404);
    expect(body.error.code).toBe("not_found");
    expect(gateway.calls).toHaveLength(0);
    expect(count("sessions")).toBe(0);
  });

  it("429 quota_exceeded mentioning the free tier, and no session row", async () => {
    gateway.failWith = new QuotaExceededError("quota hit");
    const { res, body } = await createSession();
    expect(res.status).toBe(429);
    expect(body.error.code).toBe("quota_exceeded");
    expect(body.error.message).toMatch(/free tier/i);
    expect(count("sessions")).toBe(0);
  });

  it("502 upstream_error without leaking details, and no session row", async () => {
    gateway.failWith = new UpstreamError("Gemini request failed", "status 500: internal secret detail");
    const { res, body } = await createSession();
    expect(res.status).toBe(502);
    expect(body.error.code).toBe("upstream_error");
    expect(JSON.stringify(body)).not.toContain("secret detail");
    expect(count("sessions")).toBe(0);
    expect(logs.join("\n")).toContain("secret detail");
  });

  it("500 internal_error for unexpected failures without stack traces", async () => {
    gateway.failWith = new TypeError("boom at line 3");
    const { res, body } = await createSession();
    expect(res.status).toBe(500);
    expect(body).toEqual({ error: { code: "internal_error", message: expect.any(String) } });
    expect(JSON.stringify(body)).not.toContain("boom");
    expect(logs).toHaveLength(1);
  });

  it("413 when the body exceeds 16 KB", async () => {
    const res = await app.request("/api/sessions", json({ mode: "free", level: "B1", pad: "x".repeat(17 * 1024) }));
    expect(res.status).toBe(413);
    expect(((await res.json()) as ApiError).error.code).toBe("invalid_request");
    expect(gateway.calls).toHaveLength(0);
  });
});

describe("mistakes", () => {
  it("201 stores a mistake", async () => {
    const { body } = await createSession();
    const res = await app.request(`/api/sessions/${body.sessionId}/mistakes`, json({ ...validMistake, said: "  tree " }));
    expect(res.status).toBe(201);
    const m = (await res.json()) as Mistake;
    expect(m).toEqual({ id: expect.any(Number), sessionId: body.sessionId, ...validMistake, createdAt: expect.any(String) });
    expect(count("mistakes")).toBe(1);
  });

  it("404 for an unknown session", async () => {
    const res = await app.request("/api/sessions/ghost/mistakes", json(validMistake));
    expect(res.status).toBe(404);
    expect(((await res.json()) as ApiError).error.code).toBe("not_found");
    expect(count("mistakes")).toBe(0);
  });

  it("400 for an invalid body leaves the table unchanged", async () => {
    const { body } = await createSession();
    await app.request(`/api/sessions/${body.sessionId}/mistakes`, json(validMistake));
    const res = await app.request(`/api/sessions/${body.sessionId}/mistakes`, json({ ...validMistake, category: "spelling" }));
    expect(res.status).toBe(400);
    const err = (await res.json()) as ApiError;
    expect(err.error.code).toBe("invalid_request");
    expect(err.error.message).toMatch(/category/);
    expect(count("mistakes")).toBe(1);
  });

  it("recurring endpoint groups and limits", async () => {
    // The same correction is stored once per session (S15 dedupe), so it recurs across two sessions.
    const { body } = await createSession();
    const other = await createSession();
    const url = `/api/sessions/${body.sessionId}/mistakes`;
    await app.request(url, json(validMistake));
    await app.request(`/api/sessions/${other.body.sessionId}/mistakes`, json({ ...validMistake, said: "free" }));
    await app.request(url, json({ category: "grammar", said: "he go", correct: "he goes", tip: "Add -s." }));
    const r = (await (await app.request("/api/mistakes/recurring?limit=1")).json()) as { mistakes: unknown[] };
    expect(r.mistakes).toEqual([{ category: "pronunciation", correct: "three", said: "free", tip: validMistake.tip, count: 2 }]);
    expect((await app.request("/api/mistakes/recurring?limit=0")).status).toBe(400);
  });
});

describe("ending and history", () => {
  it("end returns the summary and is idempotent", async () => {
    const { body } = await createSession({ mode: "roleplay", level: "C1", scenarioId: "airport" });
    await app.request(`/api/sessions/${body.sessionId}/mistakes`, json(validMistake));
    const res = await app.request(`/api/sessions/${body.sessionId}/end`, json({ durationSeconds: 125, endReason: "inactivity" }));
    expect(res.status).toBe(200);
    const s = (await res.json()) as SessionSummary;
    expect(s).toEqual({
      id: body.sessionId,
      mode: "roleplay",
      level: "C1",
      scenarioId: "airport",
      scenarioTitle: "At the airport",
      startedAt: expect.any(String),
      endedAt: expect.any(String),
      durationSeconds: 125,
      endReason: "inactivity",
      mistakeCount: 1,
    });
    const again = (await (await app.request(`/api/sessions/${body.sessionId}/end`, json({ durationSeconds: 999, endReason: "user" }))).json()) as SessionSummary;
    expect(again).toEqual(s);
  });

  it("end validates the body and 404s unknown sessions", async () => {
    const { body } = await createSession();
    expect((await app.request(`/api/sessions/${body.sessionId}/end`, json({ durationSeconds: -1, endReason: "user" }))).status).toBe(400);
    expect((await app.request("/api/sessions/ghost/end", json({ durationSeconds: 1, endReason: "user" }))).status).toBe(404);
  });

  it("history lists newest first and respects limit; detail includes mistakes; unknown detail 404", async () => {
    const a = await createSession();
    await new Promise((r) => setTimeout(r, 5));
    const b = await createSession();
    await app.request(`/api/sessions/${a.body.sessionId}/mistakes`, json(validMistake));
    const list = (await (await app.request("/api/sessions")).json()) as { sessions: SessionSummary[] };
    expect(list.sessions.map((s) => s.id)).toEqual([b.body.sessionId, a.body.sessionId]);
    const limited = (await (await app.request("/api/sessions?limit=1")).json()) as { sessions: SessionSummary[] };
    expect(limited.sessions).toHaveLength(1);
    expect((await app.request("/api/sessions?limit=abc")).status).toBe(400);
    const detail = (await (await app.request(`/api/sessions/${a.body.sessionId}`)).json()) as SessionDetail;
    expect(detail.mistakes.map((m) => m.correct)).toEqual(["three"]);
    expect(detail.mistakeCount).toBe(1);
    expect((await app.request("/api/sessions/ghost")).status).toBe(404);
  });
});

describe("static SPA serving", () => {
  function staticDir() {
    const dir = mkdtempSync(join(tmpdir(), "talk-english-static-"));
    temps.push(dir);
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>Talk English</title>");
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "assets", "app.js"), "console.log(1)");
    return dir;
  }

  it("serves files, falls back to index.html for client routes, keeps /api 404 as JSON", async () => {
    app = build(staticDir());
    const asset = await app.request("/assets/app.js");
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe("console.log(1)");
    const root = await app.request("/");
    expect(await root.text()).toContain("Talk English");
    const deep = await app.request("/history/123");
    expect(deep.status).toBe(200);
    expect(await deep.text()).toContain("Talk English");
    const api = await app.request("/api/nope");
    expect(api.status).toBe(404);
    expect(((await api.json()) as ApiError).error.code).toBe("not_found");
  });

  it("without STATIC_DIR non-api paths are 404", async () => {
    expect((await app.request("/")).status).toBe(404);
  });
});
