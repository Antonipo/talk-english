import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { createApp } from "./app.js";
import { openDatabase } from "../db/database.js";
import { SessionRepository } from "../db/session-repository.js";
import { MistakeRepository } from "../db/mistake-repository.js";
import { loadScenarioCatalog } from "../content/scenario-catalog.js";
import { SessionService } from "../services/session-service.js";
import { GeminiLiveGateway, type InteractionsClient } from "../gemini/live-session-gateway.js";
import { loadConfig } from "../config.js";

// S10: the long-lived key must never leave the server (responses, logs, config errors).
const KEY = "AIzaSyFAKE_probe_key_0123456789abcdefgh";
const NOW = new Date("2026-01-01T10:00:00.000Z");
const catalog = loadScenarioCatalog(resolve(import.meta.dirname, "../../../../content"));

let db: DatabaseSync;
let logs: string[];
let tokenRequests: unknown[];

function build(opts: { maxSessionMinutes?: number; failWith?: unknown } = {}) {
  const client = {
    interactions: {
      create: async () => {
        if (opts.failWith) throw opts.failWith;
        return { id: "int-1", api_key: KEY };
      },
      authTokens: {
        create: async (_id: string, p: unknown) => {
          tokenRequests.push(p);
          return { auth_token: "auth_tokens/abc", expires_at: "x", extra: KEY };
        },
      },
    },
  } as unknown as InteractionsClient;
  const gateway = new GeminiLiveGateway({ apiKey: KEY, model: "gemini-live-duplex-1", voice: "Fola", thinkingLevel: "low" }, client);
  const maxSessionMinutes = opts.maxSessionMinutes ?? 20;
  const service = new SessionService({
    sessions: new SessionRepository(db),
    mistakes: new MistakeRepository(db),
    catalog,
    gateway,
    extractor: { extract: async () => [] },
    maxSessionMinutes,
    now: () => NOW,
  });
  return createApp({
    service,
    catalog,
    appConfig: { maxSessionMinutes, inactivityWarnSeconds: 30, inactivityEndSeconds: 45 },
    log: (m) => logs.push(m),
  });
}

const post = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

beforeEach(() => {
  db = openDatabase(":memory:");
  logs = [];
  tokenRequests = [];
});
afterEach(() => db.close());

describe("credential handling", () => {
  it("returns only the session fields and never the key", async () => {
    const res = await build().request("/api/sessions", post({ mode: "free", level: "B1" }));
    const text = await res.text();
    expect(res.status).toBe(201);
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["authToken", "expiresAt", "interactionId", "maxSessionMinutes", "sessionId"]);
    expect(text).not.toContain(KEY);
  });

  it.each([20, 1, 240])("mints the token for the session length + 5 min (max %i)", async (m) => {
    await build({ maxSessionMinutes: m }).request("/api/sessions", post({ mode: "free", level: "B1" }));
    expect(tokenRequests[0]).toMatchObject({ expire_time: new Date(NOW.getTime() + (m + 5) * 60_000).toISOString() });
  });

  it.each([
    ["403 with key in message", Object.assign(new Error(`API key ${KEY} not valid ?key=${KEY}`), { status: 403 }), 502],
    ["429 quota", Object.assign(new Error(`quota for ${KEY}`), { status: 429 }), 429],
    ["RESOURCE_EXHAUSTED", new Error(`RESOURCE_EXHAUSTED ${KEY}`), 429],
    ["plain string", `boom ${KEY}`, 502],
  ])("keeps the key out of responses and logs on upstream failure (%s)", async (_l, err, status) => {
    const res = await build({ failWith: err }).request("/api/sessions", post({ mode: "free", level: "B1" }));
    expect(res.status).toBe(status);
    expect(await res.text()).not.toContain(KEY);
    expect(logs.join("\n")).not.toContain(KEY);
  });

  it("sends no CORS headers to other origins", async () => {
    const app = build();
    const pre = await app.request("/api/sessions", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    const res = await app.request("/api/sessions", post({ mode: "free", level: "B1" }, { origin: "https://evil.example" }));
    expect(pre.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("never echoes key-like values in config errors", () => {
    for (const env of [{ GEMINI_API_KEY: KEY, PORT: KEY }, { GEMINI_API_KEY: KEY, MAX_SESSION_MINUTES: KEY }]) {
      expect(() => loadConfig(env)).toThrow();
      try { loadConfig(env); } catch (e) { expect(String(e)).not.toContain(KEY); }
    }
  });
});
