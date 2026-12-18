import { describe, expect, it, vi } from "vitest";
import { SessionGuard, type GuardEvent } from "./guards.js";

function setup(max = 20) {
  let now = 1_000_000;
  const events: GuardEvent[] = [];
  const guard = new SessionGuard({
    maxSessionMinutes: max,
    inactivityWarnSeconds: 30,
    inactivityEndSeconds: 45,
    now: () => now,
    onEvent: (e) => events.push(e),
  });
  const advance = (seconds: number) => {
    now += seconds * 1000;
    return guard.tick();
  };
  return { guard, events, advance };
}

describe("SessionGuard", () => {
  it("reports elapsed and remaining seconds", () => {
    const { guard, advance } = setup(20);
    guard.start();
    const snap = advance(61.4);
    expect(snap.elapsedSeconds).toBe(61);
    expect(snap.remainingSeconds).toBe(20 * 60 - 61);
    expect(snap.inactivityEndsIn).toBeNull();
  });

  it("does nothing before start", () => {
    const { events, advance } = setup();
    advance(3600);
    expect(events).toEqual([]);
  });

  it("warns once at 30 s without user speech with the seconds left", () => {
    const { guard, events, advance } = setup();
    guard.start();
    advance(29);
    expect(events).toEqual([]);
    const snap = advance(1);
    expect(events).toEqual([{ type: "warn", secondsLeft: 15 }]);
    expect(snap.inactivityEndsIn).toBe(15);
    expect(advance(5).inactivityEndsIn).toBe(10);
    expect(events).toHaveLength(1);
  });

  it("ends with reason inactivity at 45 s", () => {
    const { guard, events, advance } = setup();
    guard.start();
    advance(30);
    advance(14);
    expect(events.at(-1)?.type).toBe("warn");
    advance(1);
    expect(events.at(-1)).toEqual({ type: "end", reason: "inactivity" });
    expect(guard.ended).toBe(true);
  });

  it("resets on user speech and clears an active warning", () => {
    const { guard, events, advance } = setup();
    guard.start();
    advance(31);
    guard.noteUserSpeech();
    expect(events.at(-1)).toEqual({ type: "warn_cleared" });
    expect(guard.tick().inactivityEndsIn).toBeNull();
    advance(29);
    expect(events.filter((e) => e.type === "end")).toEqual([]);
    advance(1);
    expect(events.filter((e) => e.type === "warn")).toHaveLength(2);
  });

  it("user speech without an active warning emits nothing", () => {
    const { guard, events, advance } = setup();
    guard.start();
    advance(10);
    guard.noteUserSpeech();
    expect(events).toEqual([]);
  });

  it("ends with reason time_limit at max minutes", () => {
    const { guard, events, advance } = setup(1);
    guard.start();
    advance(25);
    guard.noteUserSpeech();
    advance(25);
    guard.noteUserSpeech();
    const snap = advance(10);
    expect(events).toEqual([{ type: "end", reason: "time_limit" }]);
    expect(snap.remainingSeconds).toBe(0);
  });

  it("emits end only once", () => {
    const { guard, events, advance } = setup(1);
    guard.start();
    advance(45);
    advance(60);
    advance(60);
    guard.noteUserSpeech();
    expect(events.filter((e) => e.type === "end")).toEqual([{ type: "end", reason: "inactivity" }]);
  });

  it("ignores user speech after stop()", () => {
    const { guard, events, advance } = setup();
    guard.start();
    advance(30);
    guard.stop();
    guard.noteUserSpeech();
    expect(events).toEqual([{ type: "warn", secondsLeft: 15 }]);
  });

  it("stop() freezes the guard without emitting", () => {
    const { guard, events, advance } = setup();
    guard.start();
    advance(10);
    guard.stop();
    const snap = advance(100);
    expect(events).toEqual([]);
    expect(snap.elapsedSeconds).toBe(10);
  });

  it("uses Date.now by default", () => {
    vi.useFakeTimers({ now: 0 });
    try {
      const guard = new SessionGuard({ maxSessionMinutes: 1, inactivityWarnSeconds: 30, inactivityEndSeconds: 45 });
      guard.start();
      vi.setSystemTime(12_000);
      expect(guard.tick().elapsedSeconds).toBe(12);
    } finally {
      vi.useRealTimers();
    }
  });
});
