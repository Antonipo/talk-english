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

  it("starts the keepalive even when resume() never settles (Chrome without user activation)", async () => {
    // gate is never released: resume() stays pending, as in real Chrome.
    const sent: string[] = [];
    const audio = new WsAudio({ stream: {} as MediaStream, send: (b) => sent.push(b) });
    let done = false;
    void audio.start().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toBe(true);
    expect(sent.length).toBeGreaterThanOrEqual(5);
    await audio.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resolves start() immediately when resume wins and leaves only the pump interval", async () => {
    const audio = new WsAudio({ stream: {} as MediaStream, send: () => {} });
    release();
    await audio.start();
    expect(vi.getTimerCount()).toBe(1);
    await audio.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits at most 300 ms for a resume that never settles", async () => {
    const audio = new WsAudio({ stream: {} as MediaStream, send: () => {} });
    let done = false;
    void audio.start().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(299);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    await audio.close();
  });

  it("does not stack gesture listeners and ignores gestures after close()", async () => {
    resumeShouldFail = true;
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const audio = new WsAudio({ stream: {} as MediaStream, send: () => {} });
    release();
    await audio.start();
    for (let i = 0; i < 5; i++) document.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(0);
    expect(add).toHaveBeenCalledTimes(4);
    expect(remove).not.toHaveBeenCalled();
    await audio.close();
    expect(remove).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(400);
    expect(vi.getTimerCount()).toBe(0);
    const calls = contexts.map((c) => c.resumeCalls);
    document.dispatchEvent(new Event("keydown"));
    await vi.advanceTimersByTimeAsync(0);
    expect(contexts.map((c) => c.resumeCalls)).toEqual(calls);
  });

  it("keeps listening for gestures until the audio is actually running", async () => {
    resumeShouldFail = true;
    const audio = new WsAudio({ stream: {} as MediaStream, send: () => {} });
    release();
    await audio.start();
    // A touch pointerdown does not grant activation: resume still fails, keep listening.
    document.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(0);
    expect(contexts.every((c) => c.state === "suspended")).toBe(true);
    resumeShouldFail = false;
    document.dispatchEvent(new Event("touchend"));
    await vi.advanceTimersByTimeAsync(0);
    expect(contexts.every((c) => c.state === "running")).toBe(true);
    await audio.close();
  });
});
