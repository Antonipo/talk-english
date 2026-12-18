import { describe, expect, it } from "vitest";
import { Transcript } from "./transcript.js";

describe("Transcript", () => {
  it("creates a row on start with its source and no text", () => {
    const t = new Transcript();
    t.start("tr_0", "model");
    expect(t.rows).toEqual([{ id: "tr_0", source: "model", text: "", interim: "", done: false }]);
  });

  it("appends final deltas and keeps interim as a replaceable preview", () => {
    const t = new Transcript();
    t.start("tr_0", "user");
    t.delta("tr_0", "interim", "I go");
    t.delta("tr_0", "interim", "I goes to");
    expect(t.rows[0]).toMatchObject({ text: "", interim: "I goes to" });
    t.delta("tr_0", "final", "I goes to work");
    expect(t.rows[0]).toMatchObject({ text: "I goes to work", interim: "" });
    t.delta("tr_0", "final", " every day.");
    expect(t.rows[0]).toMatchObject({ text: "I goes to work every day.", interim: "" });
  });

  it("clears the interim preview with an empty interim delta", () => {
    const t = new Transcript();
    t.start("a", "user");
    t.delta("a", "interim", "maybe");
    t.delta("a", "interim", "");
    expect(t.rows[0]?.interim).toBe("");
  });

  it("marks a row done on stop and keeps a pending interim as text", () => {
    const t = new Transcript();
    t.start("a", "user");
    t.delta("a", "final", "Hello");
    t.delta("a", "interim", " there");
    t.stop("a");
    expect(t.rows[0]).toEqual({ id: "a", source: "user", text: "Hello there", interim: "", done: true });
  });

  it("orders rows by start, not by latest activity", () => {
    const t = new Transcript();
    t.start("a", "model");
    t.start("b", "user");
    t.delta("a", "final", "late model text");
    expect(t.rows.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("creates a row for a delta whose start was missed", () => {
    const t = new Transcript();
    t.delta("x", "final", "Hi", "user");
    t.delta("y", "final", "Hey");
    expect(t.rows).toEqual([
      { id: "x", source: "user", text: "Hi", interim: "", done: false },
      { id: "y", source: "model", text: "Hey", interim: "", done: false },
    ]);
  });

  it("ignores stop for an unknown id and a duplicate start", () => {
    const t = new Transcript();
    t.start("a", "user");
    t.delta("a", "final", "keep");
    t.start("a", "model");
    t.stop("zzz");
    expect(t.rows).toEqual([{ id: "a", source: "user", text: "keep", interim: "", done: false }]);
  });

  it("keeps only the most recent rows when over the cap", () => {
    const t = new Transcript(3);
    for (const id of ["1", "2", "3", "4", "5"]) t.start(id, "user");
    expect(t.rows.map((r) => r.id)).toEqual(["3", "4", "5"]);
    t.delta("1", "final", "old row revived?");
    expect(t.rows.map((r) => r.id)).toEqual(["4", "5", "1"]);
  });

  it("defaults the cap to 50 rows", () => {
    const t = new Transcript();
    for (let i = 0; i < 60; i++) t.start(`r${i}`, "model");
    expect(t.rows).toHaveLength(50);
    expect(t.rows[0]?.id).toBe("r10");
  });

  it("returns snapshots that later updates do not mutate", () => {
    const t = new Transcript();
    t.start("a", "user");
    const before = t.rows;
    t.delta("a", "final", "changed");
    expect(before[0]?.text).toBe("");
    expect(t.rows[0]?.text).toBe("changed");
  });
});
