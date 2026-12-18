import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiRequestError } from "./client.js";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function mockFetch(...responses: Response[]) {
  const fn = vi.fn<typeof fetch>();
  for (const r of responses) fn.mockResolvedValueOnce(r);
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("api client — success", () => {
  it("GET /api/config parses the body", async () => {
    const config = { maxSessionMinutes: 20, inactivityWarnSeconds: 30, inactivityEndSeconds: 45 };
    const fetch = mockFetch(jsonResponse(200, config));
    await expect(api.getConfig()).resolves.toEqual(config);
    expect(fetch).toHaveBeenCalledWith("/api/config", expect.objectContaining({ method: "GET" }));
  });

  it("POST /api/sessions sends JSON and returns the 201 body", async () => {
    const created = { sessionId: "s1", interactionId: "i1", authToken: "t", expiresAt: "2026-12-17T10:00:00Z", maxSessionMinutes: 20 };
    const fetch = mockFetch(jsonResponse(201, created));
    await expect(api.createSession({ mode: "roleplay", level: "B1", scenarioId: "airport" })).resolves.toEqual(created);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/sessions");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({ mode: "roleplay", level: "B1", scenarioId: "airport" });
  });

  it.each([
    ["getScenarios", () => api.getScenarios(), "/api/scenarios", "GET"],
    ["listSessions", () => api.listSessions(20), "/api/sessions?limit=20", "GET"],
    ["getSession", () => api.getSession("a b"), "/api/sessions/a%20b", "GET"],
    ["getRecurringMistakes", () => api.getRecurringMistakes(5), "/api/mistakes/recurring?limit=5", "GET"],
    ["endSession", () => api.endSession("s1", { durationSeconds: 90, endReason: "user" }), "/api/sessions/s1/end", "POST"],
    [
      "reportMistake",
      () => api.reportMistake("s1", { category: "grammar", said: "he go", correct: "he goes", tip: "Third person -s." }),
      "/api/sessions/s1/mistakes",
      "POST",
    ],
  ] as const)("%s calls %s", async (_name, call, url, method) => {
    const fetch = mockFetch(jsonResponse(200, { ok: true }));
    await expect(call()).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ method }));
  });

  it("submitTurn POSTs the turn as JSON and returns the new mistakes", async () => {
    const mistake = { id: 1, sessionId: "s 1", category: "grammar", said: "we go", correct: "we went", tip: "Past.", createdAt: "x" };
    const fetch = mockFetch(jsonResponse(200, { mistakes: [mistake] }));
    await expect(api.submitTurn("s 1", { learner: "we go", tutor: "we went" })).resolves.toEqual({ mistakes: [mistake] });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/sessions/s%201/turns");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({ learner: "we go", tutor: "we went" });
  });
});

describe("api client — errors", () => {
  it("turns an ApiError body into ApiRequestError with code, message and status", async () => {
    mockFetch(jsonResponse(404, { error: { code: "not_found", message: "Session not found" } }));
    const err = await api.getSession("nope").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ code: "not_found", message: "Session not found", status: 404 });
  });

  it("surfaces 429 quota_exceeded with the server message", async () => {
    const message = "Gemini free tier limit reached (5 sessions/day). Try again tomorrow.";
    mockFetch(jsonResponse(429, { error: { code: "quota_exceeded", message } }));
    const err = await api.createSession({ mode: "free", level: "A2" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ code: "quota_exceeded", message, status: 429 });
  });

  it("falls back to a generic code when the error body is not an ApiError", async () => {
    mockFetch(new Response("<html>Bad gateway</html>", { status: 502 }));
    const err = await api.getConfig().catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "upstream_error", status: 502 });
    expect((err as Error).message).toMatch(/502/);
  });

  it("maps a bare 429 (no ApiError body) to quota_exceeded", async () => {
    mockFetch(new Response("Too Many Requests", { status: 429 }));
    await expect(api.createSession({ mode: "free", level: "B2" })).rejects.toMatchObject({ code: "quota_exceeded", status: 429 });
  });

  it("maps a 500 without body to internal_error", async () => {
    mockFetch(new Response(null, { status: 500 }));
    await expect(api.getConfig()).rejects.toMatchObject({ code: "internal_error", status: 500 });
  });

  it("maps a fetch rejection to a network_error", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Failed to fetch")));
    const err = await api.getConfig().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ code: "network_error", status: 0 });
  });
});
