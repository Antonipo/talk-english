import { MistakeInputSchema, REPORT_MISTAKE_TOOL, type MistakeInput } from "@talk-english/shared";

/**
 * Pure dispatcher for raw Live Interactions server events.
 * Knows nothing about the SDK or the DOM: input is `unknown`, output is typed callbacks.
 */

export type TranscriptSource = "user" | "model";
export type TranscriptionType = "interim" | "final";

export interface LiveEventHandlers {
  onTranscriptStart?(e: { transcriptId: string; source: TranscriptSource }): void;
  onTranscriptDelta?(e: { transcriptId: string; type: TranscriptionType; text: string; source: TranscriptSource | undefined }): void;
  onTranscriptStop?(e: { transcriptId: string }): void;
  /** A valid `report_mistake` call. Answer it with a successful `function_result`. */
  onMistake?(call: { callId: string; name: string; mistake: MistakeInput }): void;
  /** An unusable function call. Answer it with `function_result` and `is_error: true`. */
  onToolError?(call: { callId: string; name: string; message: string }): void;
  onStatus?(status: string): void;
  onReconnectRequired?(): void;
  onFinished?(kind: "completed" | "cancelled"): void;
  onError?(e: { code: string; message: string }): void;
  /**
   * Output audio frames (base64 16-bit PCM). Only the WebSocket transport provides these handlers;
   * without them the events are ignored, as WebRTC plays audio through its media track.
   */
  onAudioStart?(e: { mimeType: string | undefined; streamId: string | undefined }): void;
  onAudioAppend?(e: { data: string; streamId: string | undefined }): void;
  onAudioStop?(e: { streamId: string | undefined }): void;
}

type Raw = Record<string, unknown>;

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const source = (v: unknown): TranscriptSource | undefined => (v === "user" || v === "model" ? v : undefined);

/** Validates tool arguments; the API may send them as an object or a JSON string. */
function parseMistake(value: unknown): ReturnType<typeof MistakeInputSchema.safeParse> {
  let input = value;
  if (typeof value === "string") {
    try {
      input = JSON.parse(value);
    } catch {
      input = undefined;
    }
  }
  return MistakeInputSchema.safeParse(input);
}

function routeFunctionCall(ev: Raw, h: LiveEventHandlers): boolean {
  const callId = str(ev.call_id);
  if (!callId) return false;
  const name = str(ev.name) ?? "";
  if (name !== REPORT_MISTAKE_TOOL) {
    h.onToolError?.({ callId, name, message: `Unknown tool: ${name}` });
    return true;
  }
  const parsed = parseMistake(ev.arguments);
  if (parsed.success) {
    h.onMistake?.({ callId, name, mistake: parsed.data });
  } else {
    const detail = parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ");
    h.onToolError?.({ callId, name, message: `Invalid arguments: ${detail}` });
  }
  return true;
}

/** Dispatches one raw server event. Returns true when a handler was selected. */
export function routeEvent(raw: unknown, h: LiveEventHandlers): boolean {
  if (typeof raw !== "object" || raw === null) return false;
  const ev = raw as Raw;
  const type = str(ev.event_type);

  switch (type) {
    case "output.transcript.start":
    case "output.transcript.delta":
    case "output.transcript.stop": {
      const transcriptId = str(ev.transcript_id);
      if (!transcriptId) return false;
      if (type === "output.transcript.start") {
        h.onTranscriptStart?.({ transcriptId, source: source(ev.source) ?? "model" });
      } else if (type === "output.transcript.delta") {
        const kind: TranscriptionType = ev.transcription_type === "interim" ? "interim" : "final";
        h.onTranscriptDelta?.({ transcriptId, type: kind, text: str(ev.text) ?? "", source: source(ev.source) });
      } else {
        h.onTranscriptStop?.({ transcriptId });
      }
      return true;
    }
    case "output.audio.start":
      if (!h.onAudioStart) return false;
      h.onAudioStart({ mimeType: str(ev.mime_type), streamId: str(ev.stream_id) });
      return true;
    case "output.audio.append": {
      const data = str(ev.data);
      if (!h.onAudioAppend || data === undefined) return false;
      h.onAudioAppend({ data, streamId: str(ev.stream_id) });
      return true;
    }
    case "output.audio.stop":
      if (!h.onAudioStop) return false;
      h.onAudioStop({ streamId: str(ev.stream_id) });
      return true;
    case "function_call":
      return routeFunctionCall(ev, h);
    case "interaction.status_update":
      h.onStatus?.(str(ev.status) ?? "unknown");
      return true;
    case "interaction.requires_reconnection":
      h.onReconnectRequired?.();
      return true;
    case "interaction.completed":
      h.onFinished?.("completed");
      return true;
    case "interaction.cancelled":
    case "interaction.canceled":
      h.onFinished?.("cancelled");
      return true;
    case "error": {
      const err = (typeof ev.error === "object" && ev.error !== null ? ev.error : {}) as Raw;
      h.onError?.({ code: str(err.code) ?? "unknown", message: str(err.message) ?? "Unknown error" });
      return true;
    }
    default:
      // step.*, media.* and anything new are intentionally ignored.
      return false;
  }
}
