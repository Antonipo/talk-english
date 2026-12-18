/** `unavailable`: neither WebRTC nor the WebSocket fallback could connect (S14). */
export type LiveErrorKind = "microphone" | "quota" | "network" | "upstream" | "unavailable";

/** A failure of the live call, already classified for the UI. */
export class LiveCallError extends Error {
  override readonly name = "LiveCallError";
  constructor(
    readonly kind: LiveErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export const QUOTA = /RESOURCE_EXHAUSTED|quota|429|rate limit/i;

export function classifyMicrophoneError(err: unknown): LiveCallError {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return new LiveCallError("microphone", "No microphone was found. Connect one and try again.");
  }
  return new LiveCallError(
    "microphone",
    "Microphone access was blocked. Allow the microphone for this site in your browser settings and try again.",
  );
}

/** Classifies a connect/runtime failure coming from the Live API. */
export function classifyLiveError(err: unknown, code?: string): LiveCallError {
  if (err instanceof LiveCallError) return err;
  const status = typeof err === "object" && err !== null ? (err as { status?: unknown }).status : undefined;
  let message = "";
  if (err instanceof Error) message = err.message;
  else if (typeof err === "string") message = err;
  if (status === 429 || QUOTA.test(`${code ?? ""} ${message}`)) {
    return new LiveCallError(
      "quota",
      "The Gemini quota is used up. The free tier allows a limited number of live sessions per day — try again later.",
    );
  }
  if (err instanceof TypeError || /\b(network|fetch|timed? ?out|ice|connection)\b/i.test(message)) {
    return new LiveCallError("network", "Could not reach the tutor. Check your internet connection and try again.");
  }
  return new LiveCallError("upstream", message ? `The tutor service failed: ${message}` : "The tutor service failed.");
}
