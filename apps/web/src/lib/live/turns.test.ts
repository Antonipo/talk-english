import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnAccumulator, type Turn } from "./turns.js";

let turns: Turn[];
let acc: TurnAccumulator;

beforeEach(() => {
  vi.useFakeTimers();
  turns = [];
  acc = new TurnAccumulator({ onTurn: (t) => turns.push(t), quietMs: 1500 });
});
afterEach(() => vi.useRealTimers());

/** One complete transcript: start, final deltas, stop. */
function say(id: string, source: "user" | "model", ...finals: string[]): void {
  acc.start(id, source);
  for (const text of finals) acc.delta(id, "final", text);
  acc.stop(id);
}

describe("TurnAccumulator", () => {
  it("does not emit the greeting (tutor text without learner text)", () => {
    say("m0", "model", "Hello! How was your day?");
    vi.advanceTimersByTime(5000);
    expect(turns).toEqual([]);
  });

  it("emits learner + tutor once after the quiet window", () => {
    say("m0", "model", "Hello!");
    vi.advanceTimersByTime(2000);
    say("u1", "user", "Yesterday we ", "go to the park.");
    say("m1", "model", "Nice! Say 'we went'.");
    vi.advanceTimersByTime(1499);
    expect(turns).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(turns).toEqual([{ learner: "Yesterday we go to the park.", tutor: "Nice! Say 'we went'." }]);
    vi.advanceTimersByTime(10_000);
    expect(turns).toHaveLength(1);
  });

  it("merges split tutor fragments that start within the window", () => {
    say("u1", "user", "I has two dog.");
    say("m1", "model", "Oh, nice.");
    vi.advanceTimersByTime(1000);
    say("m2", "model", "You should say 'I have two dogs'.");
    vi.advanceTimersByTime(1000);
    expect(turns).toEqual([]);
    vi.advanceTimersByTime(500);
    expect(turns).toEqual([{ learner: "I has two dog.", tutor: "Oh, nice. You should say 'I have two dogs'." }]);
  });

  it("joins several learner transcripts before the tutor answers", () => {
    say("u1", "user", "I went home.");
    say("u2", "user", "Then I eated.");
    say("m1", "model", "'Ate', not 'eated'.");
    vi.advanceTimersByTime(1500);
    expect(turns).toEqual([{ learner: "I went home. Then I eated.", tutor: "'Ate', not 'eated'." }]);
  });

  it("flushes the pending turn immediately when the learner speaks during the window", () => {
    say("u1", "user", "He go to work.");
    say("m1", "model", "He goes to work.");
    vi.advanceTimersByTime(500);
    acc.start("u2", "user");
    expect(turns).toEqual([{ learner: "He go to work.", tutor: "He goes to work." }]);
    acc.delta("u2", "final", "Okay, he goes.");
    acc.stop("u2");
    say("m2", "model", "Perfect!");
    vi.advanceTimersByTime(1500);
    expect(turns[1]).toEqual({ learner: "Okay, he goes.", tutor: "Perfect!" });
    expect(turns).toHaveLength(2);
  });

  it("ignores interim text and empty finals", () => {
    acc.start("u1", "user");
    acc.delta("u1", "interim", "we goes");
    acc.delta("u1", "final", "we go");
    acc.stop("u1");
    acc.start("m1", "model");
    acc.delta("m1", "interim", "We wen");
    acc.delta("m1", "final", "We went.");
    acc.stop("m1");
    vi.advanceTimersByTime(1500);
    expect(turns).toEqual([{ learner: "we go", tutor: "We went." }]);

    say("u2", "user", "Hello?");
    acc.start("m2", "model");
    acc.delta("m2", "interim", "only interim");
    acc.stop("m2");
    vi.advanceTimersByTime(5000);
    expect(turns).toHaveLength(1);
  });

  it("uses the source of the start event and of source-less deltas", () => {
    acc.delta("u1", "final", "I am agree.", "user");
    acc.stop("u1");
    acc.delta("m1", "final", "Just 'I agree'.");
    acc.stop("m1");
    vi.advanceTimersByTime(1500);
    expect(turns).toEqual([{ learner: "I am agree.", tutor: "Just 'I agree'." }]);
  });

  it("flush() emits a pending turn at call end and is a no-op afterwards", () => {
    say("u1", "user", "I am boring.");
    acc.start("m1", "model");
    acc.delta("m1", "final", "You mean 'bored'.");
    acc.flush();
    expect(turns).toEqual([{ learner: "I am boring.", tutor: "You mean 'bored'." }]);
    acc.flush();
    vi.advanceTimersByTime(5000);
    expect(turns).toHaveLength(1);
  });

  it("flush() does not emit when only the learner spoke", () => {
    say("u1", "user", "Hello?");
    acc.flush();
    expect(turns).toEqual([]);
  });

  it("caps learner and tutor text at the server limits", () => {
    say("u1", "user", "a".repeat(2500));
    say("m1", "model", "Say it again. ".repeat(320));
    vi.advanceTimersByTime(1500);
    expect(turns[0]!.learner).toHaveLength(2000);
    expect(turns[0]!.tutor).toHaveLength(4000);
  });

  // Duplex cuts replies off ("Playing football", "It") while the learner keeps talking; the
  // extractor read corrections into those fragments that the tutor never gave (L13).
  it("skips cut-off tutor fragments and carries the learner text into the next turn", () => {
    say("u1", "user", "I like to play footbal with my brother.");
    say("m1", "model", "Playing football");
    say("u2", "user", "I think it very good for the health.");
    say("m2", "model", "It");
    say("u3", "user", "We go to the park with our tree dogs.");
    say("m3", "model", "Fun! I heard tree instead of three. Put your tongue between your teeth: three.");
    vi.advanceTimersByTime(2000);
    expect(turns).toEqual([
      {
        learner: "I like to play footbal with my brother. I think it very good for the health. We go to the park with our tree dogs.",
        tutor: "Fun! I heard tree instead of three. Put your tongue between your teeth: three.",
      },
    ]);
  });

  it.each(["Say “three.”", "Three, not tree…", "It’s ‘three.’"])("keeps a short correction ending in %s", (tutor) => {
    say("u1", "user", "I have tree dogs.");
    say("m1", "model", tutor);
    vi.advanceTimersByTime(1500);
    expect(turns).toEqual([{ learner: "I have tree dogs.", tutor }]);
  });

  it("caps learner text carried across many cut-off fragments", () => {
    for (let i = 0; i < 60; i++) {
      say(`u${i}`, "user", "word ".repeat(10));
      say(`m${i}`, "model", "Playing football");
    }
    say("uz", "user", "Final sentence.");
    say("mz", "model", "Good. Say 'three', not 'tree'.");
    vi.advanceTimersByTime(1500);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.learner.length).toBeLessThanOrEqual(2000);
    expect(turns[0]!.learner.endsWith("Final sentence.")).toBe(true);
  });

  it("drops a cut-off fragment on flush but keeps a short complete correction", () => {
    say("u1", "user", "Hello there.");
    say("m1", "model", "Oh, that");
    acc.flush();
    expect(turns).toEqual([]);
    say("u2", "user", "I eated pizza.");
    say("m2", "model", "'Ate', not 'eated'.");
    acc.flush();
    expect(turns).toEqual([{ learner: "Hello there. I eated pizza.", tutor: "'Ate', not 'eated'." }]);
  });
});
