import { describe, expect, it } from "vitest";
import { reportMistakeDeclaration } from "@talk-english/shared";
import { GeminiLiveGateway, type InteractionsClient } from "./live-session-gateway.js";
import { QuotaExceededError, UpstreamError } from "../errors.js";

const options = { apiKey: "secret-key", model: "gemini-live-duplex-1", voice: "Fola", thinkingLevel: "low" } as const;

function fakeClient(overrides: Partial<{ create: (p: unknown) => Promise<unknown>; token: (id: string, p: unknown) => Promise<unknown> }> = {}) {
  const calls: { create?: unknown; token?: [string, unknown] } = {};
  const client = {
    interactions: {
      create: async (p: unknown) => {
        calls.create = p;
        return overrides.create ? overrides.create(p) : { id: "int-1" };
      },
      authTokens: {
        create: async (id: string, p: unknown) => {
          calls.token = [id, p];
          return overrides.token ? overrides.token(id, p) : { auth_token: "tok-1", expires_at: "2026-01-01T10:25:00Z" };
        },
      },
    },
  } as unknown as InteractionsClient;
  return { client, calls };
}

describe("GeminiLiveGateway", () => {
  it("creates an unstored interaction with the tutor prompt and mints a scoped token", async () => {
    const { client, calls } = fakeClient();
    const gw = new GeminiLiveGateway(options, client);
    const expireTime = new Date("2026-01-01T10:25:00.000Z");
    const r = await gw.createSession({ systemInstruction: "PROMPT", expireTime });
    expect(r).toEqual({ interactionId: "int-1", authToken: "tok-1", expiresAt: "2026-01-01T10:25:00Z" });
    expect(calls.create).toEqual({
      model: "gemini-live-duplex-1",
      store: false,
      system_instruction: "PROMPT",
      tools: [reportMistakeDeclaration],
      generation_config: { thinking_level: "low", speech_config: [{ voice: "Fola", language: "en-US" }] },
      api_version: "v1beta",
    });
    expect(calls.token).toEqual(["int-1", { expire_time: "2026-01-01T10:25:00.000Z", api_version: "v1beta" }]);
  });

  it("falls back to the requested expiry when the token response omits it", async () => {
    const { client } = fakeClient({ token: async () => ({ auth_token: "tok" }) });
    const r = await new GeminiLiveGateway(options, client).createSession({
      systemInstruction: "P",
      expireTime: new Date("2026-01-01T10:25:00.000Z"),
    });
    expect(r.expiresAt).toBe("2026-01-01T10:25:00.000Z");
  });

  it.each([
    ["HTTP 429 status", Object.assign(new Error("Too many requests"), { status: 429 })],
    ["RESOURCE_EXHAUSTED message", new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}')],
  ])("maps quota errors (%s) to QuotaExceededError", async (_label, err) => {
    const { client } = fakeClient({ create: async () => Promise.reject(err) });
    await expect(new GeminiLiveGateway(options, client).createSession({ systemInstruction: "P", expireTime: new Date() })).rejects.toBeInstanceOf(
      QuotaExceededError,
    );
  });

  it("maps other failures to UpstreamError without leaking the API key", async () => {
    const { client } = fakeClient({ token: async () => Promise.reject(Object.assign(new Error("bad key secret-key"), { status: 403 })) });
    const p = new GeminiLiveGateway(options, client).createSession({ systemInstruction: "P", expireTime: new Date() });
    await expect(p).rejects.toBeInstanceOf(UpstreamError);
    await expect(p).rejects.toSatisfy((e: UpstreamError) => !e.message.includes("secret-key") && !String(e.detail).includes("secret-key"));
  });

  it("treats a response without id or token as an upstream error", async () => {
    const { client } = fakeClient({ create: async () => ({}) });
    await expect(new GeminiLiveGateway(options, client).createSession({ systemInstruction: "P", expireTime: new Date() })).rejects.toBeInstanceOf(
      UpstreamError,
    );
  });
});
