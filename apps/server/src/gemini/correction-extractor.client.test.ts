import { describe, expect, it, vi } from "vitest";

const ctorArgs: unknown[] = [];
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = { generateContent: async () => ({ text: "[]" }) };
    constructor(opts: unknown) {
      ctorArgs.push(opts);
    }
  },
}));

const { GeminiCorrectionExtractor } = await import("./correction-extractor.js");

describe("GeminiCorrectionExtractor default client", () => {
  // The v1 API rejects systemInstruction ("Developer instruction is not enabled for api version v1").
  it("talks to the v1beta API", async () => {
    await new GeminiCorrectionExtractor({ apiKey: "k", model: "gemini-2.5-flash-lite" }).extract({ learner: "a", tutor: "b" });
    expect(ctorArgs).toEqual([{ apiKey: "k", apiVersion: "v1beta" }]);
  });
});
