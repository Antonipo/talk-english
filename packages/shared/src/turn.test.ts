import { describe, expect, it } from "vitest";
import { TURN_LEARNER_MAX, TURN_TUTOR_MAX, TurnInputSchema } from "./index.js";

describe("TurnInputSchema", () => {
  it("trims both sides", () => {
    expect(TurnInputSchema.parse({ learner: "  we go to park ", tutor: " We went to the park. " })).toEqual({
      learner: "we go to park",
      tutor: "We went to the park.",
    });
  });

  it("rejects empty (after trim), missing and oversized fields", () => {
    expect(TurnInputSchema.safeParse({ learner: "   ", tutor: "ok" }).success).toBe(false);
    expect(TurnInputSchema.safeParse({ learner: "hi" }).success).toBe(false);
    expect(TurnInputSchema.safeParse({ learner: "x".repeat(TURN_LEARNER_MAX + 1), tutor: "ok" }).success).toBe(false);
    expect(TurnInputSchema.safeParse({ learner: "hi", tutor: "x".repeat(TURN_TUTOR_MAX + 1) }).success).toBe(false);
    expect(TurnInputSchema.safeParse({ learner: "x".repeat(TURN_LEARNER_MAX), tutor: "x".repeat(TURN_TUTOR_MAX) }).success).toBe(true);
    expect([TURN_LEARNER_MAX, TURN_TUTOR_MAX]).toEqual([2000, 4000]);
  });
});
