import { describe, expect, it, vi } from "vitest";
import { routeEvent, type LiveEventHandlers } from "./event-router.js";

function handlers(): Required<LiveEventHandlers> {
  return {
    onTranscriptStart: vi.fn(),
    onTranscriptDelta: vi.fn(),
    onTranscriptStop: vi.fn(),
    onMistake: vi.fn(),
    onToolError: vi.fn(),
    onStatus: vi.fn(),
    onReconnectRequired: vi.fn(),
    onFinished: vi.fn(),
    onError: vi.fn(),
  };
}

function calledOnly(h: Required<LiveEventHandlers>, name: keyof LiveEventHandlers): void {
  for (const [key, fn] of Object.entries(h)) {
    expect(fn, key).toHaveBeenCalledTimes(key === name ? 1 : 0);
  }
}

describe("routeEvent — transcripts", () => {
  it("dispatches transcript start with id and source", () => {
    const h = handlers();
    expect(routeEvent({ event_type: "output.transcript.start", transcript_id: "tr_0", source: "user" }, h)).toBe(true);
    expect(h.onTranscriptStart).toHaveBeenCalledWith({ transcriptId: "tr_0", source: "user" });
    calledOnly(h, "onTranscriptStart");
  });

  it("dispatches interim and final deltas with their text", () => {
    const h = handlers();
    routeEvent({ event_type: "output.transcript.delta", transcript_id: "tr_1", transcription_type: "interim", text: "hel" }, h);
    routeEvent({ event_type: "output.transcript.delta", transcript_id: "tr_1", transcription_type: "final", text: "Hello" }, h);
    expect(h.onTranscriptDelta).toHaveBeenNthCalledWith(1, { transcriptId: "tr_1", type: "interim", text: "hel", source: undefined });
    expect(h.onTranscriptDelta).toHaveBeenNthCalledWith(2, { transcriptId: "tr_1", type: "final", text: "Hello", source: undefined });
  });

  it("treats a delta without transcription_type as final and keeps a source when present", () => {
    const h = handlers();
    routeEvent({ event_type: "output.transcript.delta", transcript_id: "tr_2", source: "model", text: "Hi" }, h);
    expect(h.onTranscriptDelta).toHaveBeenCalledWith({ transcriptId: "tr_2", type: "final", text: "Hi", source: "model" });
  });

  it("dispatches transcript stop", () => {
    const h = handlers();
    routeEvent({ event_type: "output.transcript.stop", transcript_id: "tr_0" }, h);
    expect(h.onTranscriptStop).toHaveBeenCalledWith({ transcriptId: "tr_0" });
    calledOnly(h, "onTranscriptStop");
  });

  it("ignores transcript events without a transcript_id", () => {
    const h = handlers();
    expect(routeEvent({ event_type: "output.transcript.start", source: "user" }, h)).toBe(false);
    for (const fn of Object.values(h)) expect(fn).not.toHaveBeenCalled();
  });
});

describe("routeEvent — report_mistake", () => {
  const args = { category: "pronunciation", said: " tree ", correct: "three", tip: "Tongue between teeth." };

  it("validates arguments and dispatches a typed mistake", () => {
    const h = handlers();
    routeEvent({ event_type: "function_call", call_id: "c1", name: "report_mistake", arguments: args }, h);
    expect(h.onMistake).toHaveBeenCalledWith({
      callId: "c1",
      name: "report_mistake",
      mistake: { category: "pronunciation", said: "tree", correct: "three", tip: "Tongue between teeth." },
    });
    calledOnly(h, "onMistake");
  });

  it("accepts arguments sent as a JSON string", () => {
    const h = handlers();
    routeEvent({ event_type: "function_call", call_id: "c2", name: "report_mistake", arguments: JSON.stringify(args) }, h);
    expect(h.onMistake).toHaveBeenCalledTimes(1);
  });

  it("routes invalid arguments to the tool error path", () => {
    const h = handlers();
    routeEvent({ event_type: "function_call", call_id: "c3", name: "report_mistake", arguments: { category: "spelling", said: "a" } }, h);
    expect(h.onToolError).toHaveBeenCalledWith(expect.objectContaining({ callId: "c3", name: "report_mistake" }));
    const [call] = vi.mocked(h.onToolError).mock.calls[0]!;
    expect(call.message).toMatch(/invalid/i);
    calledOnly(h, "onToolError");
  });

  it("routes unknown tools to the tool error path", () => {
    const h = handlers();
    routeEvent({ event_type: "function_call", call_id: "c4", name: "launch_rocket", arguments: {} }, h);
    expect(h.onToolError).toHaveBeenCalledWith({ callId: "c4", name: "launch_rocket", message: "Unknown tool: launch_rocket" });
  });

  it("ignores a function call without call_id (nothing to answer)", () => {
    const h = handlers();
    expect(routeEvent({ event_type: "function_call", name: "report_mistake", arguments: args }, h)).toBe(false);
    expect(h.onMistake).not.toHaveBeenCalled();
    expect(h.onToolError).not.toHaveBeenCalled();
  });
});

describe("routeEvent — lifecycle", () => {
  it("dispatches status updates", () => {
    const h = handlers();
    routeEvent({ event_type: "interaction.status_update", interaction_id: "i", status: "in_progress" }, h);
    expect(h.onStatus).toHaveBeenCalledWith("in_progress");
    calledOnly(h, "onStatus");
  });

  it("dispatches requires_reconnection", () => {
    const h = handlers();
    routeEvent({ event_type: "interaction.requires_reconnection" }, h);
    calledOnly(h, "onReconnectRequired");
  });

  it.each([
    ["interaction.completed", "completed"],
    ["interaction.cancelled", "cancelled"],
    ["interaction.canceled", "cancelled"],
  ])("dispatches %s as finished(%s)", (eventType, kind) => {
    const h = handlers();
    routeEvent({ event_type: eventType }, h);
    expect(h.onFinished).toHaveBeenCalledWith(kind);
    calledOnly(h, "onFinished");
  });

  it("dispatches errors with code and message, with defaults when missing", () => {
    const h = handlers();
    routeEvent({ event_type: "error", error: { code: "RESOURCE_EXHAUSTED", message: "Quota" } }, h);
    routeEvent({ event_type: "error" }, h);
    expect(h.onError).toHaveBeenNthCalledWith(1, { code: "RESOURCE_EXHAUSTED", message: "Quota" });
    expect(h.onError).toHaveBeenNthCalledWith(2, { code: "unknown", message: "Unknown error" });
  });
});

describe("routeEvent — ignored input", () => {
  it.each([
    [{ event_type: "step.start" }],
    [{ event_type: "step.delta", delta: {} }],
    [{ event_type: "output.audio.append" }],
    [{ event_type: "something.new" }],
    [{}],
    [null],
    ["text"],
    [42],
  ])("ignores %j", (raw) => {
    const h = handlers();
    expect(routeEvent(raw, h)).toBe(false);
    for (const fn of Object.values(h)) expect(fn).not.toHaveBeenCalled();
  });

  it("works with a partial handler set", () => {
    expect(() => routeEvent({ event_type: "interaction.requires_reconnection" }, {})).not.toThrow();
  });
});
