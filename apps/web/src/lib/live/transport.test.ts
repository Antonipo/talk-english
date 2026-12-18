import { describe, expect, it } from "vitest";
import { LiveCallError } from "./errors.js";
import {
  attachConflictDelayMs,
  isAttachConflict,
  preferredTransport,
  rememberWebRtcFailure,
  resetTransportMemory,
  shouldFallbackToWebSocket,
} from "./transport.js";

/** Same shape as the SDK's APIWebRTCError (message + optional httpStatus/closeCode). */
function webrtcError(message: string, extra: { httpStatus?: number; closeCode?: number } = {}): Error {
  return Object.assign(new Error(message), extra);
}

describe("shouldFallbackToWebSocket", () => {
  it.each([
    ["the CORS-blocked signaling fetch", webrtcError("WebRTC SDP signaling request failed.")],
    ["a 502 from :webrtc", webrtcError("WebRTC SDP signaling failed with HTTP status 502.", { httpStatus: 502 })],
    [
      "a 503 with a server message",
      webrtcError("WebRTC SDP signaling failed with HTTP status 503: Service Unavailable", { httpStatus: 503 }),
    ],
    ["an unparseable signaling answer", webrtcError("WebRTC SDP signaling response must be valid JSON.")],
    ["a missing answer_sdp", webrtcError("WebRTC SDP signaling response is missing answer_sdp.")],
    ["a data channel timeout", webrtcError("Timed out waiting for WebRTC events data channel to open.", { closeCode: 1006 })],
    ["a data channel that never opened", webrtcError("WebRTC events data channel failed to open.", { closeCode: 1006 })],
    ["a generic WebRTC setup failure", webrtcError("Failed to complete WebRTC live setup.")],
    ["a client-side connect timeout", webrtcError("Request timed out")],
  ])("falls back on %s", (_label, err) => {
    expect(shouldFallbackToWebSocket(err)).toBe(true);
  });

  it.each([
    ["a blocked microphone", Object.assign(new Error("Permission denied"), { name: "NotAllowedError" })],
    ["a classified microphone error", new LiveCallError("microphone", "Microphone access was blocked.")],
    ["a classified quota error", new LiveCallError("quota", "The Gemini quota is used up.")],
    ["a 429 from signaling", webrtcError("WebRTC SDP signaling failed with HTTP status 429.", { httpStatus: 429 })],
    ["a RESOURCE_EXHAUSTED message", webrtcError("WebRTC SDP signaling failed with HTTP status 500: RESOURCE_EXHAUSTED")],
    ["a 401 auth failure", webrtcError("WebRTC SDP signaling failed with HTTP status 401.", { httpStatus: 401 })],
    ["a 403 auth failure", webrtcError("WebRTC SDP signaling failed with HTTP status 403: forbidden", { httpStatus: 403 })],
    ["an attempt we closed ourselves", webrtcError("The WebRTC connection attempt was superseded or closed.", { closeCode: 1006 })],
    ["a token setup failure", webrtcError("Live authentication setup failed.")],
    ["a non-error value", "boom"],
    ["nothing", undefined],
  ])("does not fall back on %s", (_label, err) => {
    expect(shouldFallbackToWebSocket(err)).toBe(false);
  });
});

describe("transport memory", () => {
  it("prefers WebRTC until a WebRTC failure is remembered for the tab", () => {
    resetTransportMemory();
    expect(preferredTransport()).toBe("webrtc");
    rememberWebRtcFailure();
    expect(preferredTransport()).toBe("websocket");
    expect(preferredTransport()).toBe("websocket");
    resetTransportMemory();
    expect(preferredTransport()).toBe("webrtc");
  });
});

// Google sometimes registers the failed WebRTC attempt server-side, so the WebSocket fallback is
// rejected with this error until that ghost client is dropped (L16).
describe("isAttachConflict", () => {
  it.each(["another client is already connected", "Another client is already connected to this interaction."])(
    "is true for %s",
    (m) => expect(isAttachConflict(m)).toBe(true),
  );
  it.each(["quota exceeded", "Invalid auth token.", ""])("is false for %s", (m) => expect(isAttachConflict(m)).toBe(false));
});

describe("attachConflictDelayMs", () => {
  it("backs off 3, 6, 9, 12 s and then gives up", () => {
    expect([1, 2, 3, 4, 5].map(attachConflictDelayMs)).toEqual([3000, 6000, 9000, 12000, null]);
  });
});
