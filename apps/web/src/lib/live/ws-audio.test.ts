import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WsAudio } from "./ws-audio.js";

let release!: () => void;
let gate: Promise<void>;
let contexts: FakeContext[];
let resumeShouldFail: boolean;

class FakeContext {
  sampleRate = 48000;
  currentTime = 0;
  state: "suspended" | "running" | "closed" = "suspended";
  destination = {};
  audioWorklet = { addModule: async () => {} };
  resumeCalls = 0;
  constructor() {
    contexts.push(this);
  }
  createMediaStreamSource() {
    return { connect() {} };
  }
  async resume() {
    this.resumeCalls++;
    await gate;
    if (resumeShouldFail) throw new Error("NotAllowedError: autoplay");
    this.state = "running";
  }
  async close() {
    this.state = "closed";
  }
}
class FakeNode {
  port: { onmessage: unknown } = { onmessage: null };
  connect() {}
  disconnect() {}
}

beforeEach(() => {
  contexts = [];
  resumeShouldFail = false;
  gate = new Promise((r) => (release = r));
  vi.useFakeTimers();
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("AudioWorkletNode", FakeNode);
  vi.stubGlobal("document", new EventTarget());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("WsAudio", () => {
  it("close() while start() awaits resume leaves no interval and sends nothing", async () => {
    const sent: string[] = [];
    const audio = new WsAudio({ stream: {} as MediaStream, send: (b) => sent.push(b) });
    const started = audio.start();
    await vi.advanceTimersByTimeAsync(0);
    await audio.close();
    release();
    await started;
    await vi.advanceTimersByTimeAsync(300);
    expect(sent).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps sending keepalive chunks and resumes suspended audio on the next user gesture", async () => {
    resumeShouldFail = true;
    const sent: string[] = [];
    const audio = new WsAudio({ stream: {} as MediaStream, send: (b) => sent.push(b) });
    release();
    await audio.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.length).toBeGreaterThan(0);
    expect(contexts.every((c) => c.state === "suspended")).toBe(true);

    resumeShouldFail = false;
    document.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(0);
    expect(contexts.every((c) => c.state === "running")).toBe(true);

    // The gesture listener is one-shot: later clicks do not resume again.
    const calls = contexts.map((c) => c.resumeCalls);
    document.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(0);
    expect(contexts.map((c) => c.resumeCalls)).toEqual(calls);
    await audio.close();
  });
});
