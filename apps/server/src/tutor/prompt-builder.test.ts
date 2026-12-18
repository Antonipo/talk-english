import { describe, expect, it } from "vitest";
import type { RecurringMistake, Scenario } from "@talk-english/shared";
import { buildSystemInstruction } from "./prompt-builder.js";

// Copied verbatim from the Gemini Live Duplex docs; must match exactly.
const BACKCHANNEL = [
  "Model backchannel frequency: LOW.",
  '- Do not emit mid-turn backchannels (e.g., "mm-hmm", "yeah", "right") while the user is speaking; remain completely silent until the user finishes their turn (unless explicitly asked to echo or confirm).',
].join("\n");
const INTERRUPTION = [
  "Model interruption frequency: LOW.",
  "- Never interrupt the user mid-turn, finish their sentences, or chime in during pauses or stalls\u2014even if they state a factual error, planning contradiction, or safety hazard. Always wait until the user completely finishes their turn before responding (unless the user explicitly instructs you to interrupt or count down together).",
].join("\n");

const scenario: Scenario = {
  id: "job-interview",
  title: "Job interview",
  emoji: "💼",
  description: "Practice a job interview.",
  tutorRole: "a friendly hiring manager at a software company",
  learnerGoal: "introduce yourself and talk about your experience",
};

const mistakes: RecurringMistake[] = [
  { category: "pronunciation", correct: "three", said: "tree", tip: "Put your tongue between your teeth.", count: 4 },
  { category: "grammar", correct: "she goes", said: "she go", tip: "Add -s for he/she/it.", count: 2 },
];

describe("buildSystemInstruction", () => {
  it("ends with the verbatim backchannel and interruption knobs, in order, after a blank line", () => {
    const p = buildSystemInstruction({ level: "B1", mode: "free", recurringMistakes: [] });
    expect(p.endsWith(`\n\n${BACKCHANNEL}\n\n${INTERRUPTION}`)).toBe(true);
    expect(p.split("Model backchannel frequency").length).toBe(2);
    expect(p.split("Model interruption frequency").length).toBe(2);
    expect(p).toContain("stalls\u2014even");
  });

  it("greets first, keeps turns short and asks questions", () => {
    const p = buildSystemInstruction({ level: "B1", mode: "free", recurringMistakes: [] });
    expect(p).toMatch(/greet the learner/i);
    expect(p).toMatch(/speak first|as soon as the session starts/i);
    expect(p).toMatch(/1\u20133 sentences/);
    expect(p).toMatch(/question/i);
    expect(p).toMatch(/only English/i);
  });

  it("describes the correction policy and the report_mistake tool", () => {
    const p = buildSystemInstruction({ level: "B2", mode: "free", recurringMistakes: [] });
    expect(p).toContain("`report_mistake`");
    expect(p).toMatch(/finished speaking/i);
    // A mild accent is fine only when the target sound itself is right (TH said as d is still corrected).
    expect(p).toMatch(/mild accent when the target sound is produced correctly/i);
    expect(p).not.toMatch(/accent features that do not affect intelligibility/i);
    expect(p).toMatch(/clearly and slowly/i);
  });

  it("caps corrections at two per turn and no level guidance contradicts the pronunciation focus (S2)", () => {
    for (const level of ["A2", "B1", "B2", "C1"] as const) {
      const p = buildSystemInstruction({ level, mode: "free", recurringMistakes: [] });
      expect(p).toContain("at most two issues in total");
      expect(p).not.toContain("(at most two)");
      expect(p).not.toContain("subtle errors and more natural ways to say things");
      expect(p).not.toMatch(/push for precision/i);
    }
  });

  it("makes pronunciation the main focus and grammar secondary (user request L12)", () => {
    const p = buildSystemInstruction({ level: "B1", mode: "free", recurringMistakes: [] });
    expect(p).toMatch(/main goal is to improve the learner's pronunciation/i);
    // Listen to the sound actually produced, not the word the learner meant.
    expect(p).toMatch(/sounds the learner actually produces, not the words they meant/i);
    // Concrete sound targets typical for Spanish speakers.
    for (const target of [/TH/, /ship.*sheep/i, /\bV\b.*\bB\b/, /word stress/i, /final consonants/i]) expect(p).toMatch(target);
    // Model, ask for one repeat, confirm.
    expect(p).toMatch(/ask the learner to repeat it once/i);
    expect(p).toMatch(/tell them whether it improved/i);
    // Grammar and vocabulary only when they block understanding, at most one per turn.
    expect(p).toMatch(/then a grammar or vocabulary mistake only if it makes the learner hard to understand/i);
    expect(p).not.toMatch(/at most the one or two most important/i);
  });

  it.each([
    ["A2", /A2/],
    ["B1", /B1/],
    ["B2", /B2/],
    ["C1", /C1/],
  ] as const)("adapts guidance to level %s", (level, re) => {
    const p = buildSystemInstruction({ level, mode: "free", recurringMistakes: [] });
    expect(p).toMatch(re);
    for (const other of ["A2", "B1", "B2", "C1"].filter((l) => l !== level)) {
      expect(p).not.toContain(`CEFR ${other}`);
    }
  });

  it("gives distinct pacing for A2 and C1", () => {
    const a2 = buildSystemInstruction({ level: "A2", mode: "free", recurringMistakes: [] });
    const c1 = buildSystemInstruction({ level: "C1", mode: "free", recurringMistakes: [] });
    expect(a2).toMatch(/slowly/i);
    expect(c1).toMatch(/natural pace/i);
  });

  it("includes the scenario role, goal and in-character correction rule in roleplay", () => {
    const p = buildSystemInstruction({ level: "B1", mode: "roleplay", scenario, recurringMistakes: [] });
    expect(p).toContain(scenario.tutorRole);
    expect(p).toContain(scenario.learnerGoal);
    expect(p).toMatch(/stay in character/i);
    expect(p).toContain("Quick tip:");
    expect(p).toMatch(/greet the learner in character/i);
  });

  it("does not mention role-play details in free mode", () => {
    const p = buildSystemInstruction({ level: "B1", mode: "free", scenario, recurringMistakes: [] });
    expect(p).not.toContain(scenario.tutorRole);
    expect(p).not.toContain("Quick tip:");
  });

  it("lists recurring mistakes only when present", () => {
    const without = buildSystemInstruction({ level: "B1", mode: "free", recurringMistakes: [] });
    expect(without).not.toMatch(/recurring mistakes/i);
    const withM = buildSystemInstruction({ level: "B1", mode: "free", recurringMistakes: mistakes });
    expect(withM).toMatch(/recurring mistakes/i);
    expect(withM).toContain('"tree"');
    expect(withM).toContain('"three"');
    expect(withM).toContain("she go");
    expect(withM).toMatch(/practice/i);
    expect(withM.endsWith(INTERRUPTION)).toBe(true);
  });

  it("is pure (same input, same output)", () => {
    const input = { level: "B2", mode: "roleplay", scenario, recurringMistakes: mistakes } as const;
    expect(buildSystemInstruction(input)).toBe(buildSystemInstruction(input));
  });
});
