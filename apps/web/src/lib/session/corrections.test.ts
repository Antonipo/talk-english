import { describe, expect, it } from "vitest";
import type { MistakeInput } from "@talk-english/shared";
import { CorrectionList } from "./corrections.js";

const went: MistakeInput = { category: "grammar", said: "we go", correct: "we went", tip: "Past tense." };
const ate: MistakeInput = { category: "grammar", said: "we eat", correct: "we ate", tip: "Eat → ate." };

describe("CorrectionList", () => {
  it("shows newest first with stable unique keys", () => {
    const list = new CorrectionList();
    expect(list.add([went, ate])).toBe(true);
    expect(list.items.map((i) => i.mistake.correct)).toEqual(["we ate", "we went"]);
    expect(new Set(list.items.map((i) => i.key)).size).toBe(2);
  });

  it("drops duplicates by category + case/whitespace-insensitive correct form (tool + transcript paths)", () => {
    const list = new CorrectionList();
    list.add([went]);
    const before = list.items;
    expect(list.add([{ ...went, correct: " We WENT ", tip: "other" }])).toBe(false);
    expect(list.items).toBe(before);
    expect(list.add([{ ...went, category: "vocabulary" }])).toBe(true);
    expect(list.add([ate, { ...ate, said: "we eated" }])).toBe(true);
    expect(list.items.map((i) => `${i.mistake.category}:${i.mistake.correct}`)).toEqual([
      "grammar:we ate",
      "vocabulary:we went",
      "grammar:we went",
    ]);
  });

  it("keeps at most `cap` items but still remembers dropped ones", () => {
    const list = new CorrectionList(2);
    list.add([went, ate, { category: "vocabulary", said: "x", correct: "y", tip: "z" }]);
    expect(list.items.map((i) => i.mistake.correct)).toEqual(["y", "we ate"]);
    expect(list.add([went])).toBe(false);
  });
});
