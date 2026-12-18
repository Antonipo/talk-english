/**
 * Pure PCM helpers for the WebSocket transport (S14). No DOM or SDK access, so they are unit-tested.
 * Input to Gemini: 16 kHz, 16-bit little-endian mono PCM in 100 ms chunks.
 * Output from Gemini: 16-bit little-endian PCM, 24 kHz unless the mime type says otherwise.
 */

export const INPUT_RATE = 16_000;
export const CHUNK_MS = 100;
/** 100 ms of 16 kHz 16-bit mono. */
export const CHUNK_BYTES = (INPUT_RATE * 2 * CHUNK_MS) / 1000;
export const DEFAULT_OUTPUT_RATE = 24_000;

/** Float32 [-1, 1] → Int16 little-endian bytes, clipping out-of-range samples. */
export function floatToPcm16(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(i * 2, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
  }
  return bytes;
}

/** Int16 little-endian bytes → Float32 [-1, 1]. A trailing odd byte is ignored. */
export function pcm16ToFloat(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const count = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const v = view.getInt16(i * 2, true);
    out[i] = v < 0 ? v / 0x8000 : v / 0x7fff;
  }
  return out;
}

/** Streaming box-average downsampler (e.g. 48 kHz → 16 kHz); keeps state across blocks. */
export class Downsampler {
  readonly #ratio: number;
  #carry = new Float32Array(0);
  #carryStart = 0; // absolute input index of #carry[0]
  #next = 0; // absolute index of the next output sample

  constructor(inRate: number, outRate: number) {
    this.#ratio = inRate / outRate;
  }

  process(input: Float32Array): Float32Array {
    if (this.#ratio === 1) return input.slice();
    const buf = new Float32Array(this.#carry.length + input.length);
    buf.set(this.#carry);
    buf.set(input, this.#carry.length);
    const end = this.#carryStart + buf.length;
    const out: number[] = [];
    while (Math.floor((this.#next + 1) * this.#ratio) <= end) {
      const a = Math.floor(this.#next * this.#ratio) - this.#carryStart;
      const b = Math.floor((this.#next + 1) * this.#ratio) - this.#carryStart;
      let sum = 0;
      for (let i = a; i < b; i++) sum += buf[i] ?? 0;
      out.push(b > a ? sum / (b - a) : (buf[Math.min(a, buf.length - 1)] ?? 0));
      this.#next++;
    }
    const keep = Math.floor(this.#next * this.#ratio) - this.#carryStart;
    this.#carry = buf.slice(keep);
    this.#carryStart += keep;
    return Float32Array.from(out);
  }
}

/** Collects PCM bytes into fixed-size chunks; keeps at most `maxChunks` (drops the oldest). */
export class PcmChunker {
  readonly #chunkBytes: number;
  readonly #maxChunks: number;
  readonly #ready: Uint8Array[] = [];
  #partial: Uint8Array;
  #fill = 0;

  constructor(chunkBytes = CHUNK_BYTES, maxChunks = 5) {
    this.#chunkBytes = chunkBytes;
    this.#maxChunks = maxChunks;
    this.#partial = new Uint8Array(chunkBytes);
  }

  /** Bytes waiting for a full chunk. */
  get pending(): number {
    return this.#fill;
  }

  push(bytes: Uint8Array): void {
    let offset = 0;
    while (offset < bytes.byteLength) {
      const n = Math.min(this.#chunkBytes - this.#fill, bytes.byteLength - offset);
      this.#partial.set(bytes.subarray(offset, offset + n), this.#fill);
      this.#fill += n;
      offset += n;
      if (this.#fill === this.#chunkBytes) {
        this.#ready.push(this.#partial);
        if (this.#ready.length > this.#maxChunks) this.#ready.shift();
        this.#partial = new Uint8Array(this.#chunkBytes);
        this.#fill = 0;
      }
    }
  }

  take(): Uint8Array | undefined {
    return this.#ready.shift();
  }

  clear(): void {
    this.#ready.length = 0;
    this.#fill = 0;
  }
}

export function zeroChunk(bytes = CHUNK_BYTES): Uint8Array {
  return new Uint8Array(bytes);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Sample rate from a mime type such as `audio/pcm;rate=24000`; 24 kHz by default. */
export function parsePcmRate(mimeType: string | undefined): number {
  const match = /rate\s*=\s*(\d+)/i.exec(mimeType ?? "");
  const rate = match ? Number(match[1]) : NaN;
  return Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_OUTPUT_RATE;
}

/**
 * Chunks to send now to keep one chunk per `chunkMs` since the sender started
 * (the first chunk is due at 0 ms). Capped so a throttled timer does not flood the socket.
 */
export function dueChunks(elapsedMs: number, sent: number, chunkMs = CHUNK_MS, maxBurst = 20): number {
  const expected = Math.floor(Math.max(0, elapsedMs) / chunkMs) + 1;
  return Math.min(maxBurst, Math.max(0, expected - sent));
}

/** Gap-free scheduling of consecutive audio buffers on an AudioContext clock (seconds). */
export class PlaybackClock {
  readonly #lead: number;
  #next = 0;

  /** `lead`: start delay after an underrun, to absorb network jitter. */
  constructor(lead = 0.05) {
    this.#lead = lead;
  }

  /** Returns the start time for a buffer of `duration` seconds. */
  schedule(now: number, duration: number): number {
    const start = this.#next >= now ? this.#next : now + this.#lead;
    this.#next = start + duration;
    return start;
  }

  /** Seconds of audio still queued after `now`. */
  queued(now: number): number {
    return Math.max(0, this.#next - now);
  }

  /** Learner barge-in: flush only when more than `threshold` seconds are still queued. */
  shouldFlush(now: number, threshold = 0.25): boolean {
    return this.queued(now) > threshold;
  }

  reset(): void {
    this.#next = 0;
  }
}
