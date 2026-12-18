import { LiveCallError, QUOTA } from "./errors.js";

/**
 * Transport choice for the live call (S14). Pure decision + a per-tab memory;
 * no SDK import so it stays unit-testable.
 */

export type LiveTransport = "webrtc" | "websocket";

let webrtcFailed = false;

/** WebRTC failed once in this tab: later sessions go straight to WebSocket. */
export function rememberWebRtcFailure(): void {
  webrtcFailed = true;
}

export function preferredTransport(): LiveTransport {
  return webrtcFailed ? "websocket" : "webrtc";
}

/** Test hook: forget the remembered failure. */
export function resetTransportMemory(): void {
  webrtcFailed = false;
}

/** SDK messages for WebRTC setup failures where the same interaction can still work over WebSocket. */
const SIGNALING_OR_NETWORK =
  /WebRTC SDP signaling (request failed|response)|WebRTC events data channel|Failed to complete WebRTC live setup|RTCPeerConnection failed|\btimed? ?out\b/i;

/**
 * True when a WebRTC connect failure (before the call is live) is a signaling, network or
 * timeout problem. Microphone, quota and auth (4xx) failures would fail over WebSocket too.
 */
export function shouldFallbackToWebSocket(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err instanceof LiveCallError) return false;
  if (err.name === "NotAllowedError" || err.name === "NotFoundError") return false;
  if (QUOTA.test(err.message)) return false;
  const httpStatus = (err as { httpStatus?: unknown }).httpStatus;
  if (typeof httpStatus === "number") return httpStatus >= 500;
  if (/HTTP status [1-4]\d\d\b/.test(err.message)) return false;
  return /HTTP status 5\d\d\b/.test(err.message) || SIGNALING_OR_NETWORK.test(err.message);
}
