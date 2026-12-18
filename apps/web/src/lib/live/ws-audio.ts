import {
  base64ToBytes,
  bytesToBase64,
  CHUNK_MS,
  Downsampler,
  dueChunks,
  floatToPcm16,
  INPUT_RATE,
  parsePcmRate,
  pcm16ToFloat,
  PcmChunker,
  PlaybackClock,
  zeroChunk,
} from "./pcm.js";

/**
 * Audio pipeline for the WebSocket fallback (S14). WebRTC carries audio itself; over WebSocket
 * we stream 16 kHz PCM up every 100 ms and play the tutor's 24 kHz PCM through Web Audio.
 * Survives reconnects: LiveCall swaps the session, this keeps capturing and playing.
 */

/** Forwards mono Float32 blocks (~43 ms at 48 kHz) to the main thread, where tested helpers convert them. */
const CAPTURE_WORKLET = `
class TalkEnglishCapture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(2048);
          this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("talk-english-capture", TalkEnglishCapture);
`;

const PUMP_INTERVAL_MS = 50;
const BARGE_IN_THRESHOLD_S = 0.25;
const FADE_S = 0.05;
const RESUME_WAIT_MS = 300;
const ZERO_CHUNK_BASE64 = bytesToBase64(zeroChunk());

export interface WsAudioOptions {
  stream: MediaStream;
  /** Sends one base64 `input.audio.append` chunk; drops it when no session is connected. */
  send(base64: string): void;
}

export class WsAudio {
  readonly #opts: WsAudioOptions;
  readonly #chunker = new PcmChunker();
  readonly #clock = new PlaybackClock(0.05);
  readonly #sources = new Set<AudioBufferSourceNode>();
  #capture: AudioContext | null = null;
  #playback: AudioContext | null = null;
  #node: AudioWorkletNode | null = null;
  #gain: GainNode | null = null;
  #timer: ReturnType<typeof setInterval> | undefined;
  #startedAt = 0;
  #sent = 0;
  #muted = false;
  #closed = false;
  #outputRate = parsePcmRate(undefined);

  constructor(opts: WsAudioOptions) {
    this.#opts = opts;
  }

  /** Builds the capture graph and starts the continuous 100 ms sender. */
  async start(): Promise<void> {
    const capture = new AudioContext();
    this.#capture = capture;
    this.#playback = new AudioContext();
    const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: "text/javascript" }));
    try {
      await capture.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    if (this.#closed) return;
    const downsampler = new Downsampler(capture.sampleRate, INPUT_RATE);
    const node = new AudioWorkletNode(capture, "talk-english-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
    });
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      if (!this.#muted) this.#chunker.push(floatToPcm16(downsampler.process(e.data)));
    };
    capture.createMediaStreamSource(this.#opts.stream).connect(node);
    node.connect(capture.destination); // keeps the worklet pulled; it outputs silence
    this.#node = node;
    await this.#resumeContexts();
    // End clicked while resuming: never start the sender after close().
    if (this.#closed) return;
    // Autoplay policy can keep contexts suspended; the keepalive still runs and the next gesture resumes audio.
    if (this.#suspended()) this.#resumeOnNextGesture();
    this.#startedAt = performance.now();
    this.#sent = 0;
    this.#timer = setInterval(() => this.#pump(), PUMP_INTERVAL_MS);
    this.#pump();
  }

  /** Muted still sends zero-PCM on the same cadence: the session must never go quiet. */
  setMuted(muted: boolean): void {
    this.#muted = muted;
    if (muted) this.#chunker.clear();
  }

  /** `output.audio.start`: the stream's mime type sets the playback rate. */
  outputStart(mimeType: string | undefined): void {
    this.#outputRate = parsePcmRate(mimeType);
  }

  /** `output.audio.append`: schedules the chunk right after the previous one. */
  play(base64: string): void {
    const ctx = this.#playback;
    if (!ctx || this.#closed) return;
    const samples = pcm16ToFloat(base64ToBytes(base64));
    if (samples.length === 0) return;
    const buffer = ctx.createBuffer(1, samples.length, this.#outputRate);
    buffer.copyToChannel(samples, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#output(ctx));
    source.onended = () => this.#sources.delete(source);
    this.#sources.add(source);
    source.start(this.#clock.schedule(ctx.currentTime, buffer.duration));
  }

  /** The learner is talking over queued tutor audio: fade out fast and drop the rest. */
  bargeIn(): void {
    const ctx = this.#playback;
    const gain = this.#gain;
    if (!ctx || !gain || !this.#clock.shouldFlush(ctx.currentTime, BARGE_IN_THRESHOLD_S)) return;
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + FADE_S);
    for (const source of this.#sources) {
      try {
        source.stop(now + FADE_S);
      } catch {
        // already stopped
      }
    }
    this.#sources.clear();
    this.#gain = null; // next chunk gets a fresh, full-volume gain node
    this.#clock.reset();
    setTimeout(() => gain.disconnect(), 200);
  }

  /** Stops the sender and closes both audio contexts. Does not stop the mic tracks (LiveCall owns them). */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    clearInterval(this.#timer);
    this.#removeGestureListener?.();
    if (this.#node) {
      this.#node.port.onmessage = null;
      this.#node.disconnect();
      this.#node = null;
    }
    this.#sources.clear();
    const contexts = [this.#capture, this.#playback];
    this.#capture = null;
    this.#playback = null;
    await Promise.all(contexts.map((c) => c?.close().catch(() => undefined)));
  }

  /**
   * Without user activation Chrome keeps `resume()` pending forever instead of rejecting,
   * so never block on it: wait at most RESUME_WAIT_MS, then let the caller check the state.
   */
  async #resumeContexts(): Promise<void> {
    const contexts = [this.#capture, this.#playback];
    const resumed = Promise.all(contexts.map((c) => c?.resume().catch(() => undefined)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((r) => (timer = setTimeout(r, RESUME_WAIT_MS)));
    await Promise.race([resumed, timeout]);
    clearTimeout(timer);
  }

  #suspended(): boolean {
    return [this.#capture, this.#playback].some((c) => c !== null && c.state !== "running");
  }

  #removeGestureListener: (() => void) | undefined;

  #resumeOnNextGesture(): void {
    if (typeof document === "undefined") return;
    // Keep listening until audio really runs: a touch pointerdown, for example, grants no activation.
    const onGesture = async () => {
      if (this.#closed) return;
      await this.#resumeContexts();
      if (!this.#suspended()) this.#removeGestureListener?.();
    };
    const events = ["pointerdown", "pointerup", "touchend", "keydown"] as const;
    for (const e of events) document.addEventListener(e, onGesture);
    this.#removeGestureListener = () => {
      for (const e of events) document.removeEventListener(e, onGesture);
      this.#removeGestureListener = undefined;
    };
  }

  #output(ctx: AudioContext): GainNode {
    if (!this.#gain) {
      this.#gain = ctx.createGain();
      this.#gain.connect(ctx.destination);
    }
    return this.#gain;
  }

  /** Sends every chunk due since start: mic audio when available, otherwise silence. */
  #pump(): void {
    if (this.#closed) return;
    const elapsed = performance.now() - this.#startedAt;
    const due = dueChunks(elapsed, this.#sent);
    for (let i = 0; i < due; i++) {
      const chunk = this.#muted ? undefined : this.#chunker.take();
      this.#opts.send(chunk ? bytesToBase64(chunk) : ZERO_CHUNK_BASE64);
      this.#sent++;
    }
    // A throttled timer (background tab) skips what it missed instead of bursting later.
    this.#sent = Math.max(this.#sent, Math.floor(elapsed / CHUNK_MS) + 1);
  }
}
