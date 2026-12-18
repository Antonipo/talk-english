import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import type { ApiError, CreateSessionResponse, Mistake, MistakeInput, TurnResponse } from "@talk-english/shared";
import { createApp } from "./app.js";
import { openDatabase } from "../db/database.js";
import { SessionRepository } from "../db/session-repository.js";
import { MistakeRepository } from "../db/mistake-repository.js";
import { loadScenarioCatalog } from "../content/scenario-catalog.js";
import { SessionService } from "../services/session-service.js";
import { QuotaExceededError } from "../errors.js";
import type { LiveSessionGateway } from "../gemini/live-session-gateway.js";
import { GeminiCorrectionExtractor, type CorrectionExtractor, type GenerateContentClient } from "../gemini/correction-extractor.js";

// S15: POST /api/sessions/:id/turns → corrections extracted from the transcript, stored without duplicates.
const KEY = "AIzaSyFAKE_turns_key_0123456789abcdef";
const catalog = loadScenarioCatalog(resolve(import.meta.dirname, "../../../../content"));

const gateway: LiveSessionGateway = {
  createSession: async ({ expireTime }) => ({ interactionId: "int-1", authToken: "tok", expiresAt: expireTime.toISOString() }),
};

class FakeExtractor implements CorrectionExtractor {
  calls: { learner: string; tutor: string }[] = [];
  result: MistakeInput[] = [];
  failWith: Error | null = null;
  async extract(input: { learner: string; tutor: string }): Promise<MistakeInput[]> {
    this.calls.push(input);
    if (this.failWith) throw this.failWith;
    return this.result;
  }
}

let db: DatabaseSync;
let extractor: CorrectionExtractor;
let fake: FakeExtractor;
let logs: string[];

function app() {
  const service = new SessionService({
    sessions: new SessionRepository(db),
    mistakes: new MistakeRepository(db),
    catalog,
    gateway,
    extractor,
    maxSessionMinutes: 20,
  });
  return createApp({
    service,
    catalog,
    appConfig: { maxSessionMinutes: 20, inactivityWarnSeconds: 30, inactivityEndSeconds: 45 },
    log: (m) => logs.push(m),
  });
}

beforeEach(() => {
  db = openDatabase(":memory:");
  fake = new FakeExtractor();
  extractor = fake;
  logs = [];
});
afterEach(() => db.close());

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const mistakeCount = () => (db.prepare("SELECT COUNT(*) AS n FROM mistakes").get() as { n: number }).n;

async function newSession(a: ReturnType<typeof app>): Promise<string> {
  const res = await a.request("/api/sessions", post({ mode: "free", level: "B1" }));
  return ((await res.json()) as CreateSessionResponse).sessionId;
}

const turn = { learner: " Yesterday we go to the park. ", tutor: "Nice! Say 'we went', not 'we go'." };
const wentFix: MistakeInput = { category: "grammar", said: "we go", correct: "we went", tip: "Past tense for yesterday." };
const ateFix: MistakeInput = { category: "grammar", said: "we eat", correct: "we ate", tip: "Eat → ate." };

describe("POST /api/sessions/:id/turns", () => {
  it("200: extracts from the trimmed turn, stores and returns the new corrections", async () => {
    const a = app();
    const id = await newSession(a);
    fake.result = [wentFix, ateFix];
    const res = await a.request(`/api/sessions/${id}/turns`, post(turn));
    expect(res.status).toBe(200);
    const body = (await res.json()) as TurnResponse;
    expect(body).toEqual({
      mistakes: [
        { id: expect.any(Number), sessionId: id, ...wentFix, createdAt: expect.any(String) },
        { id: expect.any(Number), sessionId: id, ...ateFix, createdAt: expect.any(String) },
      ],
    });
    expect(fake.calls).toEqual([{ learner: "Yesterday we go to the park.", tutor: turn.tutor }]);
    expect(mistakeCount()).toBe(2);
  });

  it("returns [] and stores nothing when the same corrections come again (also within one batch)", async () => {
    const a = app();
    const id = await newSession(a);
    fake.result = [wentFix, { ...wentFix, correct: "We Went " }];
    const first = (await (await a.request(`/api/sessions/${id}/turns`, post(turn))).json()) as TurnResponse;
    expect(first.mistakes).toHaveLength(1);
    const res = await a.request(`/api/sessions/${id}/turns`, post(turn));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mistakes: [] });
    expect(mistakeCount()).toBe(1);
  });

  it("does not duplicate a correction the tool already reported, and the tool path returns the existing row", async () => {
    const a = app();
    const id = await newSession(a);
    const toolRes = await a.request(`/api/sessions/${id}/mistakes`, post(wentFix));
    expect(toolRes.status).toBe(201);
    const stored = (await toolRes.json()) as Mistake;

    fake.result = [{ ...wentFix, correct: "WE WENT", tip: "different tip" }];
    expect(await (await a.request(`/api/sessions/${id}/turns`, post(turn))).json()).toEqual({ mistakes: [] });

    const again = await a.request(`/api/sessions/${id}/mistakes`, post({ ...wentFix, said: "we goed" }));
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual(stored);
    expect(mistakeCount()).toBe(1);
  });

  it("returns the transcript-extracted row when the tool later reports the same correction", async () => {
    const a = app();
    const id = await newSession(a);
    fake.result = [{ category: "pronunciation", said: "tree", correct: "  THREE ", tip: "TH: tongue between teeth." }];
    const extracted = (await (await a.request(`/api/sessions/${id}/turns`, post(turn))).json()) as { mistakes: Mistake[] };
    expect(extracted.mistakes).toHaveLength(1);

    const tool = await a.request(
      `/api/sessions/${id}/mistakes`,
      post({ category: "pronunciation", said: "tree", correct: "three", tip: "Say TH." }),
    );
    expect(tool.status).toBe(201);
    expect(((await tool.json()) as Mistake).id).toBe(extracted.mistakes[0]!.id);
    expect(mistakeCount()).toBe(1);
  });

  it.each([
    ["empty learner", { learner: "   ", tutor: "ok" }],
    ["missing tutor", { learner: "hi" }],
    ["oversized tutor", { learner: "hi", tutor: "x".repeat(4001) }],
    ["malformed JSON", "{oops"],
  ])("400 invalid_request for %s: no extraction, table unchanged", async (_l, body) => {
    const a = app();
    const id = await newSession(a);
    await a.request(`/api/sessions/${id}/mistakes`, post(wentFix));
    const res = await a.request(`/api/sessions/${id}/turns`, post(body));
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiError).error.code).toBe("invalid_request");
    expect(fake.calls).toHaveLength(0);
    expect(mistakeCount()).toBe(1);
  });

  it("404 for an unknown session without calling the extractor", async () => {
    const res = await app().request("/api/sessions/ghost/turns", post(turn));
    expect(res.status).toBe(404);
    expect(((await res.json()) as ApiError).error.code).toBe("not_found");
    expect(fake.calls).toHaveLength(0);
    expect(mistakeCount()).toBe(0);
  });

  it("accepts a late turn right after the session ended", async () => {
    const a = app();
    const id = await newSession(a);
    await a.request(`/api/sessions/${id}/end`, post({ durationSeconds: 60, endReason: "user" }));
    fake.result = [wentFix];
    const res = await a.request(`/api/sessions/${id}/turns`, post(turn));
    expect(res.status).toBe(200);
    expect(((await res.json()) as TurnResponse).mistakes).toHaveLength(1);
  });

  it("429 quota_exceeded when the extractor hits the quota; nothing stored", async () => {
    const a = app();
    const id = await newSession(a);
    fake.failWith = new QuotaExceededError("status 429");
    const res = await a.request(`/api/sessions/${id}/turns`, post(turn));
    expect(res.status).toBe(429);
    const body = (await res.json()) as ApiError;
    expect(body.error.code).toBe("quota_exceeded");
    expect(body.error.message).toMatch(/free tier/i);
    expect(mistakeCount()).toBe(0);
  });

  it.each([
    ["403 with key in message", Object.assign(new Error(`API key ${KEY} not valid ?key=${KEY}`), { status: 403 }), 502, "upstream_error"],
    ["non-JSON model output", null, 502, "upstream_error"],
    ["RESOURCE_EXHAUSTED", new Error(`RESOURCE_EXHAUSTED ${KEY}`), 429, "quota_exceeded"],
  ] as const)("real extractor failure (%s): %i, nothing stored, key absent from body and logs", async (_l, err, status, code) => {
    const client = {
      models: {
        generateContent: async () => {
          if (err) throw err;
          return { text: `not json ${KEY}` };
        },
      },
    } as unknown as GenerateContentClient;
    extractor = new GeminiCorrectionExtractor({ apiKey: KEY, model: "gemini-flash-lite-latest" }, client);
    const a = app();
    const id = await newSession(a);
    const res = await a.request(`/api/sessions/${id}/turns`, post(turn));
    expect(res.status).toBe(status);
    const text = await res.text();
    expect((JSON.parse(text) as ApiError).error.code).toBe(code);
    expect(text).not.toContain(KEY);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join("\n")).not.toContain(KEY);
    expect(mistakeCount()).toBe(0);
  });
});
