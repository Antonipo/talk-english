import {
  GoogleGenAI,
  InteractionWebRTCTransport,
  type InteractionWebRTCConnection,
  type InteractionWebSocketConnection,
} from "@google/genai";
import type { MistakeInput } from "@talk-english/shared";
import { classifyLiveError, classifyMicrophoneError, LiveCallError } from "./errors.js";
import { routeEvent, type LiveEventHandlers } from "./event-router.js";
import { Transcript, type TranscriptRow } from "./transcript.js";
import {
  attachConflictDelayMs,
  isAttachConflict,
  preferredTransport,
  rememberWebRtcFailure,
  shouldFallbackToWebSocket,
  type LiveTransport,
} from "./transport.js";
import { TurnAccumulator, type Turn } from "./turns.js";
import { WsAudio } from "./ws-audio.js";

/** Only module that touches the Gemini SDK, the microphone and the audio output. */

export type LiveCallState = "connecting" | "live" | "reconnecting";
export type { LiveTransport } from "./transport.js";

export interface LiveCallHandlers {
  onState(state: LiveCallState): void;
  /** Transport in use; `websocket` is the fallback when Google's WebRTC endpoint fails (S14). */
  onTransport?(transport: LiveTransport): void;
  onTranscript(rows: readonly TranscriptRow[]): void;
  onUserActivity(): void;
  onModelActivity(): void;
  onMistake(mistake: MistakeInput): void;
  /**
   * A finished learner/tutor exchange from the transcript (S15), including the pending one flushed
   * when the call ends. Same for both transports.
   */
  onTurn?(turn: Turn): void;
  /** The call dropped and cannot continue. Not called after `end()`. */
  onFatal(reason: "error" | "disconnected", error: LiveCallError): void;
}

export interface LiveCallOptions {
  interactionId: string;
  authToken: string;
  handlers: LiveCallHandlers;
  /** Persists a mistake; called fire-and-forget. */
  persistMistake(mistake: MistakeInput): Promise<unknown>;
  maxReconnectAttempts?: number;
  connectTimeoutMs?: number;
  /** Shorter budget for the WebRTC attempt so the WebSocket fallback still starts quickly. */
  webrtcTimeoutMs?: number;
  completeTimeoutMs?: number;
}

type Session = InteractionWebRTCConnection | InteractionWebSocketConnection;

const AUDIO_CONSTRAINTS: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([p, new Promise<undefined>((resolve) => setTimeout(resolve, ms))]);

const isWebRtc = (s: Session): s is InteractionWebRTCConnection => "transport" in s;

/** The WebSocket fallback failed too: keep quota/microphone copy, otherwise report the service as unavailable. */
function bothTransportsFailed(err: unknown): LiveCallError {
  const classified = classifyLiveError(err);
  if (classified.kind === "quota" || classified.kind === "microphone") return classified;
  return new LiveCallError("unavailable", "Neither WebRTC nor WebSocket could connect to the live service.");
}

export class LiveCall {
  readonly #opts: LiveCallOptions;
  readonly #ai: GoogleGenAI;
  readonly #transcript = new Transcript(50);
  readonly #turns: TurnAccumulator;
  #mode: LiveTransport = preferredTransport();
  #stream: MediaStream | null = null;
  #audio: HTMLAudioElement | null = null;
  #rtcTransport: InteractionWebRTCTransport | null = null;
  #wsAudio: WsAudio | null = null;
  #session: Session | null = null;
  #connected = false;
  #muted = false;
  #ended = false;
  #endPromise: Promise<void> | null = null;
  #reconnectRequested = false;
  #finished = false;
  #fatal: LiveCallError | null = null;
  #retryAttach = false;
  #attachConflicts = 0;

  constructor(opts: LiveCallOptions) {
    this.#opts = opts;
    this.#ai = new GoogleGenAI({ apiKey: opts.authToken, apiVersion: "v1beta" });
    this.#turns = new TurnAccumulator({ onTurn: (turn) => opts.handlers.onTurn?.(turn) });
  }

  get transport(): LiveTransport {
    return this.#mode;
  }

  /** Captures the microphone and connects (WebRTC first, WebSocket fallback). Rejects with a classified LiveCallError. */
  async start(): Promise<void> {
    this.#opts.handlers.onState("connecting");
    try {
      this.#stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS, video: false });
    } catch (err) {
      throw classifyMicrophoneError(err);
    }
    if (this.#ended) return this.#release();

    try {
      if (this.#mode === "webrtc") await this.#startWebRtcWithFallback();
      else await this.#startWebSocket();
    } catch (err) {
      this.#release();
      throw classifyLiveError(err);
    }
    if (this.#ended) return;
    this.#opts.handlers.onTransport?.(this.#mode);
    this.#opts.handlers.onState("live");
    void this.#run();
  }

  setMuted(muted: boolean): void {
    this.#muted = muted;
    this.#wsAudio?.setMuted(muted);
    if (this.#session && isWebRtc(this.#session)) this.#session.transport.setAudioEnabled(!muted);
  }

  /** Completes the interaction (with timeout) and releases the microphone and audio. Idempotent. */
  end(): Promise<void> {
    this.#endPromise ??= this.#doEnd();
    return this.#endPromise;
  }

  async #doEnd(): Promise<void> {
    this.#ended = true;
    this.#turns.flush();
    // Stop the 100 ms sender before completing so no audio follows the completion request.
    const wsAudio = this.#wsAudio;
    this.#wsAudio = null;
    await wsAudio?.close();
    const session = this.#session;
    if (session) {
      const done = await withTimeout(
        session.complete().then(() => true, () => false),
        this.#opts.completeTimeoutMs ?? 3000,
      );
      if (!done) await withTimeout(session.cancel().catch(() => undefined), 1000);
    }
    this.#release();
  }

  async #startWebRtcWithFallback(): Promise<void> {
    try {
      await this.#connectWebRtc();
      return;
    } catch (err) {
      if (this.#ended || !shouldFallbackToWebSocket(err)) throw err;
      console.warn("WebRTC is unavailable; continuing the same interaction over WebSocket.", err);
    }
    try {
      await this.#switchToWebSocket();
    } catch (err) {
      console.warn("WebSocket fallback failed.", err);
      throw bothTransportsFailed(err);
    }
  }

  async #startWebSocket(): Promise<void> {
    try {
      await this.#startWsAudio();
      await this.#connectWebSocket();
    } catch (err) {
      console.warn("WebSocket connection failed.", err);
      // This tab already saw WebRTC fail, so both transports are out.
      throw bothTransportsFailed(err);
    }
  }

  /** Same interaction, same token, new transport: no new backend session (S14). */
  async #switchToWebSocket(): Promise<void> {
    rememberWebRtcFailure();
    this.#dropWebRtc();
    // WebRTC mutes by disabling the shared tracks; WebSocket mutes by sending zero-PCM instead.
    for (const track of this.#stream?.getAudioTracks() ?? []) track.enabled = true;
    this.#mode = "websocket";
    await this.#startWsAudio();
    await this.#connectWebSocket();
  }

  async #startWsAudio(): Promise<void> {
    if (this.#wsAudio) return;
    if (!this.#stream) throw new LiveCallError("upstream", "Call not initialised.");
    this.#wsAudio = new WsAudio({ stream: this.#stream, send: (data) => this.#sendAudio(data) });
    this.#wsAudio.setMuted(this.#muted);
    await this.#wsAudio.start();
  }

  #sendAudio(data: string): void {
    const session = this.#session;
    if (!session || !this.#connected || this.#ended || isWebRtc(session)) return;
    session.send({ event_type: "input.audio.append", data }).catch(() => {
      // Dropped while the socket closes or reconnects; the next chunk keeps the cadence.
    });
  }

  #connect(): Promise<void> {
    return this.#mode === "webrtc" ? this.#connectWebRtc() : this.#connectWebSocket();
  }

  async #connectWebRtc(): Promise<void> {
    if (!this.#stream) throw new LiveCallError("upstream", "Call not initialised.");
    if (!this.#audio) {
      const audio = document.createElement("audio");
      audio.autoplay = true;
      audio.hidden = true;
      document.body.append(audio);
      this.#audio = audio;
    }
    const transport = new InteractionWebRTCTransport({ mediaStream: this.#stream, audioElement: this.#audio });
    this.#rtcTransport = transport;
    const timeout = this.#opts.webrtcTimeoutMs ?? Math.min(this.#opts.connectTimeoutMs ?? 30_000, 15_000);
    const session = await this.#ai.interactions.connect(
      this.#opts.interactionId,
      { transport, api_version: "v1beta" },
      { timeout_ms: timeout },
    );
    this.#adopt(session);
    session.transport.setAudioEnabled(!this.#muted);
  }

  async #connectWebSocket(): Promise<void> {
    // Browser SDK sends the token as `?auth_token=` because it starts with `auth_tokens/`.
    const session = await this.#ai.interactions.connect(
      this.#opts.interactionId,
      { transport: "websocket", api_version: "v1beta" },
      { timeout_ms: this.#opts.connectTimeoutMs ?? 30_000 },
    );
    this.#adopt(session);
  }

  #adopt(session: Session): void {
    this.#session = session;
    this.#connected = true;
    // end() ran while we were connecting: always complete what we opened (S9).
    if (this.#ended) void session.complete().catch(() => session.detach());
  }

  #dropWebRtc(): void {
    this.#connected = false;
    if (this.#session && isWebRtc(this.#session)) this.#session.detach();
    this.#session = null;
    this.#rtcTransport?.close();
    this.#rtcTransport = null;
    if (this.#audio) {
      this.#audio.srcObject = null;
      this.#audio.remove();
      this.#audio = null;
    }
  }

  /** Receive loop with bounded reconnection on requires_reconnection or unexpected drops. */
  async #run(): Promise<void> {
    const maxAttempts = this.#opts.maxReconnectAttempts ?? 3;
    let attempts = 0;
    while (!this.#ended) {
      this.#reconnectRequested = false;
      let failure: unknown = null;
      try {
        const session = this.#session;
        if (!session) break;
        for await (const event of session.receive()) {
          attempts = 0; // a healthy connection resets the drop budget
          routeEvent(event, this.#eventHandlers);
          if (this.#ended || this.#fatal || this.#retryAttach) break;
        }
      } catch (err) {
        failure = err;
      }
      if (this.#ended) return;
      if (this.#retryAttach) {
        if (await this.#retryAfterAttachConflict()) continue;
        return;
      }
      if (this.#fatal) return this.#fail("error", this.#fatal);
      if (this.#finished) {
        return this.#fail("disconnected", new LiveCallError("upstream", "The tutor ended the conversation."));
      }

      // requires_reconnection, a clean close or a transport failure: resume the same interaction.
      if (!this.#reconnectRequested) attempts++;
      if (attempts > maxAttempts) {
        return this.#fail("disconnected", classifyLiveError(failure ?? new Error("connection lost")));
      }
      const next = await this.#reconnect(attempts, maxAttempts, failure);
      if (next === null) return;
      attempts = next;
    }
  }

  /**
   * The WebSocket fallback was rejected because Google still holds the ghost WebRTC attempt (L16):
   * wait with backoff and attach again to the same interaction. False when the call is over.
   */
  async #retryAfterAttachConflict(): Promise<boolean> {
    this.#retryAttach = false;
    const delay = attachConflictDelayMs(++this.#attachConflicts);
    if (delay === null) {
      this.#fail("error", classifyLiveError(new Error("another client is already connected")));
      return false;
    }
    this.#opts.handlers.onState("reconnecting");
    this.#connected = false;
    this.#session?.detach();
    await new Promise((r) => setTimeout(r, delay));
    if (this.#ended) return false;
    try {
      await this.#connectWebSocket();
    } catch (err) {
      if (this.#ended) return false;
      if (err instanceof Error && isAttachConflict(err.message)) {
        this.#retryAttach = true;
        return this.#retryAfterAttachConflict();
      }
      this.#fail("disconnected", classifyLiveError(err));
      return false;
    }
    if (this.#ended) return false;
    this.#opts.handlers.onState("live");
    return true;
  }

  /** detach() then connect again to the same interaction with the same token (S13), in the current mode. */
  async #reconnect(attempts: number, maxAttempts: number, failure: unknown): Promise<number | null> {
    this.#opts.handlers.onState("reconnecting");
    this.#connected = false;
    this.#session?.detach();
    let lastError = failure;
    for (let n = attempts; n <= maxAttempts; n++) {
      try {
        await this.#connect();
        if (this.#ended) return null;
        this.#opts.handlers.onState("live");
        return n;
      } catch (err) {
        if (this.#ended) return null;
        lastError = err;
        if (this.#mode === "webrtc" && shouldFallbackToWebSocket(err)) {
          try {
            await this.#switchToWebSocket();
            if (this.#ended) return null;
            this.#opts.handlers.onTransport?.("websocket");
            this.#opts.handlers.onState("live");
            return n;
          } catch (wsErr) {
            if (this.#ended) return null;
            lastError = bothTransportsFailed(wsErr);
          }
        }
        await new Promise((r) => setTimeout(r, 500 * (n + 1)));
      }
    }
    this.#fail("disconnected", classifyLiveError(lastError ?? new Error("connection lost")));
    return null;
  }

  readonly #handlers: LiveEventHandlers = {
    onTranscriptStart: ({ transcriptId, source }) => {
      this.#transcript.start(transcriptId, source);
      this.#turns.start(transcriptId, source);
      this.#activity(source);
    },
    onTranscriptDelta: ({ transcriptId, type, text, source }) => {
      this.#transcript.delta(transcriptId, type, text, source);
      this.#turns.delta(transcriptId, type, text, source);
      const row = this.#transcript.rows.find((r) => r.id === transcriptId);
      this.#activity(row?.source ?? source ?? "model");
    },
    onTranscriptStop: ({ transcriptId }) => {
      this.#transcript.stop(transcriptId);
      this.#turns.stop(transcriptId);
      this.#opts.handlers.onTranscript(this.#transcript.rows);
    },
    onMistake: ({ callId, name, mistake }) => {
      if (this.#ended) return; // stale gate
      this.#reply(callId, name, false, { saved: true });
      this.#opts.handlers.onMistake(mistake);
      this.#opts.persistMistake(mistake).catch((err: unknown) => console.warn("Could not save mistake", err));
    },
    onToolError: ({ callId, name, message }) => {
      if (this.#ended) return;
      this.#reply(callId, name, true, { error: message });
    },
    onReconnectRequired: () => {
      this.#reconnectRequested = true;
    },
    onFinished: () => {
      this.#finished = true;
    },
    onError: ({ code, message }) => {
      if (this.#mode === "websocket" && isAttachConflict(message)) {
        this.#retryAttach = true;
        return;
      }
      this.#fatal = classifyLiveError(new Error(message), code);
    },
  };

  /** WebSocket mode also carries the tutor's audio as events. */
  readonly #wsHandlers: LiveEventHandlers = {
    ...this.#handlers,
    onAudioStart: ({ mimeType }) => this.#wsAudio?.outputStart(mimeType),
    onAudioAppend: ({ data }) => {
      this.#wsAudio?.play(data);
      this.#opts.handlers.onModelActivity();
    },
    onAudioStop: () => undefined,
  };

  /** WebRTC plays audio from its media track, so only WebSocket mode routes audio events. */
  get #eventHandlers(): LiveEventHandlers {
    return this.#mode === "websocket" ? this.#wsHandlers : this.#handlers;
  }

  #activity(source: "user" | "model"): void {
    this.#opts.handlers.onTranscript(this.#transcript.rows);
    if (source === "user") {
      this.#wsAudio?.bargeIn(); // only flushes when >250 ms of tutor audio is still queued
      this.#opts.handlers.onUserActivity();
    } else this.#opts.handlers.onModelActivity();
  }

  /** Answers a function call immediately; the backend POST never blocks the model. */
  #reply(callId: string, name: string, isError: boolean, result: Record<string, unknown>): void {
    this.#session
      ?.send({ event_type: "function_result", call_id: callId, name, is_error: isError, result })
      .catch((err: unknown) => console.warn("Could not send function_result", err));
  }

  #fail(reason: "error" | "disconnected", error: LiveCallError): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#endPromise = Promise.resolve();
    this.#turns.flush();
    this.#session?.detach();
    this.#release();
    this.#opts.handlers.onFatal(reason, error);
  }

  #release(): void {
    this.#connected = false;
    void this.#wsAudio?.close();
    this.#wsAudio = null;
    this.#rtcTransport?.close();
    this.#rtcTransport = null;
    for (const track of this.#stream?.getTracks() ?? []) track.stop();
    this.#stream = null;
    if (this.#audio) {
      this.#audio.srcObject = null;
      this.#audio.remove();
      this.#audio = null;
    }
  }
}
