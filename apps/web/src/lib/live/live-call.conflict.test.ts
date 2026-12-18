import { afterEach, beforeEach, expect, it, vi } from "vitest";

// S14 / L16: Google sometimes keeps the failed WebRTC attempt attached, so the WebSocket
// fallback gets "another client is already connected". LiveCall must re-attach with backoff.
const CONFLICT = "another client is already connected";

type FakeSession = {
  detached: number;
  completed: number;
  sent: object[];
  receive(): AsyncGenerator<object>;
  send(e: object): Promise<void>;
  detach(): void;
  complete(): Promise<void>;
  cancel(): Promise<void>;
  transport?: { setAudioEnabled(on: boolean): void };
};

const h = vi.hoisted(() => ({
  plan: [] as Array<() => Promise<unknown>>,
  connects: [] as Array<{ id: string; token: string; ws: boolean }>,
  audio: [] as Array<{ closed: number; played: string[] }>,
}));

function session(events: object[], hang = false, webrtc = false): FakeSession {
  let release = () => {};
  const s: FakeSession = {
    detached: 0,
    completed: 0,
    sent: [],
    async *receive() {
      for (const e of events) {
        await Promise.resolve();
        yield e;
      }
      if (hang) await new Promise<void>((r) => (release = r));
    },
    async send(e) {
      s.sent.push(e);
    },
    detach() {
      s.detached++;
      release();
    },
    async complete() {
      s.completed++;
      release();
    },
    async cancel() {},
  };
  if (webrtc) s.transport = { setAudioEnabled() {} };
  return s;
}

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    interactions: unknown;
    constructor(o: { apiKey: string }) {
      this.interactions = {
        connect: async (id: string, opts: { transport?: unknown }) => {
          h.connects.push({ id, token: o.apiKey, ws: opts.transport === "websocket" });
          return h.plan.shift()!();
        },
      };
    }
  },
  InteractionWebRTCTransport: class {
    close() {}
  },
}));

vi.mock("./ws-audio.js", () => ({
  WsAudio: class {
    closed = 0;
    played: string[] = [];
    constructor() {
      h.audio.push(this);
    }
    async start() {}
    async close() {
      this.closed++;
    }
    setMuted() {}
    outputStart() {}
    play(d: string) {
      this.played.push(d);
    }
    bargeIn() {}
  },
}));

const { LiveCall } = await import("./live-call.js");
const { resetTransportMemory } = await import("./transport.js");

const rtcFail = async () => {
  throw new Error("WebRTC SDP signaling request failed.");
};
const conflict = async () => session([{ event_type: "error", error: { code: "FAILED_PRECONDITION", message: CONFLICT } }]);

function call() {
  const states: string[] = [];
  const fatal: Array<{ r: string; e: Error }> = [];
  const c = new LiveCall({
    interactionId: "int-1",
    authToken: "auth_tokens/tok",
    persistMistake: async () => {},
    handlers: {
      onState: (s: string) => states.push(s),
      onTranscript() {},
      onUserActivity() {},
      onModelActivity() {},
      onMistake() {},
      onFatal: (r: string, e: Error) => fatal.push({ r, e }),
    },
  } as unknown as ConstructorParameters<typeof LiveCall>[0]);
  return { c, states, fatal };
}

beforeEach(() => {
  vi.useFakeTimers();
  h.plan = [];
  h.connects = [];
  h.audio = [];
  resetTransportMemory();
  const track = { enabled: true, stop() {} };
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) },
  });
  vi.stubGlobal("document", { createElement: () => ({ remove() {} }), body: { append() {} } });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("re-attaches the same interaction after 3 s and keeps the audio pipeline", async () => {
  h.plan.push(rtcFail, conflict, async () => session([{ event_type: "output.audio.append", data: "AAAA" }], true));
  const { c, states, fatal } = call();
  await c.start();
  await vi.advanceTimersByTimeAsync(2999);
  expect(h.connects).toHaveLength(2);
  expect(states.at(-1)).toBe("reconnecting");
  await vi.advanceTimersByTimeAsync(1);
  expect(h.connects).toHaveLength(3);
  expect(h.connects.slice(1).every((x) => x.id === "int-1" && x.token === "auth_tokens/tok" && x.ws)).toBe(true);
  expect(states.at(-1)).toBe("live");
  expect(fatal).toEqual([]);
  expect(h.audio).toHaveLength(1);
  expect(h.audio[0]!.played).toEqual(["AAAA"]);
  await c.end();
});

it("backs off 3/6/9/12 s and then fails", async () => {
  h.plan.push(rtcFail, conflict, conflict, conflict, conflict, conflict);
  const { c, fatal } = call();
  await c.start();
  await vi.advanceTimersByTimeAsync(29_999);
  expect(h.connects).toHaveLength(5);
  await vi.advanceTimersByTimeAsync(1);
  expect(h.connects).toHaveLength(6);
  expect(fatal).toHaveLength(1);
  expect(fatal[0]!.e.message).toMatch(/another client is already connected/);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.connects).toHaveLength(6);
});

it("end() during the backoff stops further attempts", async () => {
  h.plan.push(rtcFail, conflict, async () => session([], true));
  const { c, fatal } = call();
  await c.start();
  await vi.advanceTimersByTimeAsync(1000);
  const p = c.end();
  await vi.advanceTimersByTimeAsync(60_000);
  await p;
  expect(h.connects).toHaveLength(2);
  expect(fatal).toEqual([]);
});

it("a conflict is fatal in WebRTC mode; other errors stay fatal in WebSocket mode", async () => {
  h.plan.push(async () => session([{ event_type: "error", error: { code: "X", message: CONFLICT } }], false, true));
  const a = call();
  await a.c.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(a.fatal).toHaveLength(1);

  h.plan.push(rtcFail, async () => session([{ event_type: "error", error: { code: "INTERNAL", message: "boom" } }]));
  const b = call();
  await b.c.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(b.fatal[0]!.e.message).toMatch(/boom/);
  expect(h.connects).toHaveLength(3);
});
