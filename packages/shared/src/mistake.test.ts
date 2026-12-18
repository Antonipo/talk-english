import { describe, expect, it } from "vitest";
import { CreateSessionRequestSchema, MistakeInputSchema } from "./index.js";

describe("CreateSessionRequestSchema", () => {
  it("accepts free mode without scenario", () => {
    expect(CreateSessionRequestSchema.safeParse({ mode: "free", level: "B1" }).success).toBe(true);
  });
  it("requires scenarioId for roleplay", () => {
    expect(CreateSessionRequestSchema.safeParse({ mode: "roleplay", level: "B1" }).success).toBe(false);
  });
  it("rejects unknown levels", () => {
    expect(CreateSessionRequestSchema.safeParse({ mode: "free", level: "Z9" }).success).toBe(false);
  });
});

describe("MistakeInputSchema", () => {
  it("trims and accepts a valid mistake", () => {
    const r = MistakeInputSchema.parse({ category: "pronunciation", said: " tree ", correct: "three", tip: "Tongue between teeth." });
    expect(r.said).toBe("tree");
  });
  it("rejects unknown categories and empty fields", () => {
    expect(MistakeInputSchema.safeParse({ category: "spelling", said: "a", correct: "b", tip: "c" }).success).toBe(false);
    expect(MistakeInputSchema.safeParse({ category: "grammar", said: "", correct: "b", tip: "c" }).success).toBe(false);
  });
});
