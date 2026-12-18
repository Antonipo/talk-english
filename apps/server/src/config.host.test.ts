import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig HOST", () => {
  it("binds to loopback by default so a local run never exposes the API key quota to the network", () => {
    expect(loadConfig({ GEMINI_API_KEY: "k" }).host).toBe("127.0.0.1");
  });
  it("accepts an explicit HOST (the Docker image sets 0.0.0.0)", () => {
    expect(loadConfig({ GEMINI_API_KEY: "k", HOST: "0.0.0.0" }).host).toBe("0.0.0.0");
  });
});
