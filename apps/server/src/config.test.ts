import { describe, expect, it } from "vitest";
import { loadConfig, toAppConfig } from "./config.js";

describe("loadConfig", () => {
  it("applies documented defaults", () => {
    const c = loadConfig({ GEMINI_API_KEY: "k" });
    expect(c).toEqual({
      geminiApiKey: "k",
      port: 8787,
      host: "127.0.0.1",
      dataDir: "./data",
      contentDir: "../../content",
      staticDir: undefined,
      maxSessionMinutes: 20,
      inactivityWarnSeconds: 30,
      inactivityEndSeconds: 45,
      geminiModel: "gemini-live-duplex-1",
      geminiVoice: "Fola",
      thinkingLevel: "low",
      extractionModel: "gemini-flash-lite-latest",
    });
    expect(toAppConfig(c)).toEqual({ maxSessionMinutes: 20, inactivityWarnSeconds: 30, inactivityEndSeconds: 45 });
  });

  it("parses overrides and treats empty strings as unset", () => {
    const c = loadConfig({
      GEMINI_API_KEY: "k",
      PORT: "9000",
      MAX_SESSION_MINUTES: "10",
      THINKING_LEVEL: "high",
      STATIC_DIR: "",
      DATA_DIR: "/data",
      EXTRACTION_MODEL: "gemini-flash-lite",
    });
    expect(c.extractionModel).toBe("gemini-flash-lite");
    expect(c.port).toBe(9000);
    expect(c.maxSessionMinutes).toBe(10);
    expect(c.thinkingLevel).toBe("high");
    expect(c.staticDir).toBeUndefined();
    expect(c.dataDir).toBe("/data");
  });

  it("requires GEMINI_API_KEY and reports invalid values by name", () => {
    expect(() => loadConfig({})).toThrow(/GEMINI_API_KEY/);
    expect(() => loadConfig({ GEMINI_API_KEY: "k", THINKING_LEVEL: "minimal" })).toThrow(/THINKING_LEVEL/);
    expect(() => loadConfig({ GEMINI_API_KEY: "k", PORT: "abc" })).toThrow(/PORT/);
  });

  it("rejects an inactivity end time that is not after the warning", () => {
    expect(() =>
      loadConfig({ GEMINI_API_KEY: "k", INACTIVITY_WARN_SECONDS: "50", INACTIVITY_END_SECONDS: "40" }),
    ).toThrow(/INACTIVITY_END_SECONDS/);
  });

  it("never echoes the API key in errors", () => {
    try {
      loadConfig({ GEMINI_API_KEY: "secret-key-123", PORT: "nope" });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain("secret-key-123");
    }
  });
});
