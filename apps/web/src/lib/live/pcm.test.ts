import { describe, expect, it } from "vitest";
import {
  base64ToBytes,
  bytesToBase64,
  CHUNK_BYTES,
  Downsampler,
  dueChunks,
  floatToPcm16,
  parsePcmRate,
  pcm16ToFloat,
  PcmChunker,
  PlaybackClock,
  zeroChunk,
} from "./pcm.js";

describe("floatToPcm16", () => {
  it("converts to 16-bit little-endian with full-scale ends", () => {
    const bytes = floatToPcm16(new Float32Array([0, 1, -1, 0.5]));
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.byteLength).toBe(8);
    expect(Array.from(bytes)).toEqual([0x00, 0x00, 0xff, 0x7f, 0x00, 0x80, 0x00, 0x40]);
  });

  it("clips values outside [-1, 1]", () => {
    const view = new DataView(floatToPcm16(new Float32Array([2.5, -3])).buffer);
    expect(view.getInt16(0, true)).toBe(32767);
    expect(view.getInt16(2, true)).toBe(-32768);
  });
});

describe("pcm16ToFloat", () => {
  it("decodes little-endian 16-bit PCM to floats", () => {
    const out = pcm16ToFloat(new Uint8Array([0x00, 0x00, 0xff, 0x7f, 0x00, 0x80]));
    expect(out).toHaveLength(3);
    expect(out[0]).toBe(0);
    expect(out[1]).toBeCloseTo(1, 4);
    expect(out[2]).toBe(-1);
  });

  it("ignores a trailing odd byte", () => {
    expect(pcm16ToFloat(new Uint8Array([0, 0, 7]))).toHaveLength(1);
  });
});

describe("Downsampler", () => {
  it("turns 480 samples at 48 kHz into 160 samples at 16 kHz", () => {
    expect(new Downsampler(48_000, 16_000).process(new Float32Array(480))).toHaveLength(160);
  });

  it("averages each input span", () => {
    const out = new Downsampler(48_000, 16_000).process(new Float32Array([1, 2, 3, 4, 5, 6]));
    expect(Array.from(out)).toEqual([2, 5]);
  });

  it("gives the same output for split and whole input (streaming state)", () => {
    const input = Float32Array.from({ length: 441 * 4 }, (_, i) => Math.sin(i / 7));
    const whole = new Downsampler(44_100, 16_000).process(input);
    const split = new Downsampler(44_100, 16_000);
    const parts = [split.process(input.subarray(0, 128)), split.process(input.subarray(128, 1000)), split.process(input.subarray(1000))];
    const joined = Float32Array.from(parts.flatMap((p) => Array.from(p)));
    expect(joined).toHaveLength(whole.length);
    expect(Math.abs(whole.length - Math.floor((input.length * 16_000) / 44_100))).toBeLessThanOrEqual(1);
    joined.forEach((v, i) => expect(v).toBeCloseTo(whole[i]!, 6));
  });

  it("passes input through when the rates match", () => {
    expect(Array.from(new Downsampler(16_000, 16_000).process(new Float32Array([0.25, -0.5])))).toEqual([0.25, -0.5]);
  });
});

describe("PcmChunker", () => {
  it("emits exact 3,200-byte (100 ms at 16 kHz) chunks and keeps the remainder", () => {
    expect(CHUNK_BYTES).toBe(3200);
    const chunker = new PcmChunker();
    chunker.push(new Uint8Array(3000));
    expect(chunker.take()).toBeUndefined();
    chunker.push(Uint8Array.from({ length: 3500 }, (_, i) => (i % 250) + 1));
    const first = chunker.take();
    const second = chunker.take();
    expect(first?.byteLength).toBe(3200);
    expect(second?.byteLength).toBe(3200);
    expect(first?.[2999]).toBe(0);
    expect(first?.[3000]).toBe(1); // the second push continues the first chunk
    expect(second?.[0]).toBe(201);
    expect(chunker.take()).toBeUndefined();
    expect(chunker.pending).toBe(6500 - 6400);
  });

  it("drops the oldest queued chunks beyond the limit", () => {
    const chunker = new PcmChunker(3200, 2);
    chunker.push(new Uint8Array(3200).fill(1));
    chunker.push(new Uint8Array(3200).fill(2));
    chunker.push(new Uint8Array(3200).fill(3));
    expect(chunker.take()?.[0]).toBe(2);
    expect(chunker.take()?.[0]).toBe(3);
    expect(chunker.take()).toBeUndefined();
  });

  it("clear() forgets queued audio", () => {
    const chunker = new PcmChunker();
    chunker.push(new Uint8Array(7000));
    chunker.clear();
    expect(chunker.take()).toBeUndefined();
    expect(chunker.pending).toBe(0);
  });
});

describe("zeroChunk", () => {
  it("is 3,200 bytes of silence", () => {
    const zero = zeroChunk();
    expect(zero.byteLength).toBe(3200);
    expect(zero.every((b: number) => b === 0)).toBe(true);
  });
});

describe("base64", () => {
  it("round-trips PCM bytes", () => {
    const bytes = floatToPcm16(Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 3)));
    const encoded = bytesToBase64(bytes);
    expect(typeof encoded).toBe("string");
    expect(Array.from(base64ToBytes(encoded))).toEqual(Array.from(bytes));
  });

  it("encodes known bytes", () => {
    expect(bytesToBase64(new Uint8Array([0, 0, 0xff, 0x7f]))).toBe("AAD/fw==");
    expect(Array.from(base64ToBytes("AAD/fw=="))).toEqual([0, 0, 0xff, 0x7f]);
  });
});

describe("parsePcmRate", () => {
  it.each([
    ["audio/pcm;rate=24000", 24_000],
    ["audio/pcm; rate=16000", 16_000],
    ["audio/pcm", 24_000],
    [undefined, 24_000],
    ["audio/pcm;rate=abc", 24_000],
  ])("%s → %i", (mime, rate) => {
    expect(parsePcmRate(mime)).toBe(rate);
  });
});

describe("dueChunks", () => {
  it("keeps a 100 ms cadence from the start time", () => {
    expect(dueChunks(0, 0)).toBe(1);
    expect(dueChunks(99, 1)).toBe(0);
    expect(dueChunks(100, 1)).toBe(1);
    expect(dueChunks(350, 1)).toBe(3);
  });

  it("caps catch-up after a long stall", () => {
    expect(dueChunks(60_000, 0, 100, 20)).toBe(20);
  });
});

describe("PlaybackClock", () => {
  it("schedules consecutive buffers gap-free", () => {
    const clock = new PlaybackClock(0.05);
    const a = clock.schedule(10, 0.1);
    const b = clock.schedule(10.02, 0.1);
    const c = clock.schedule(10.03, 0.2);
    expect(a).toBeCloseTo(10.05);
    expect(b).toBeCloseTo(a + 0.1);
    expect(c).toBeCloseTo(b + 0.1);
    expect(clock.queued(10.05)).toBeCloseTo(0.4);
  });

  it("restarts with the lead after an underrun", () => {
    const clock = new PlaybackClock(0.05);
    clock.schedule(1, 0.1);
    expect(clock.schedule(5, 0.1)).toBeCloseTo(5.05);
    expect(clock.queued(6)).toBe(0);
  });

  it("flushes on barge-in only when more than the threshold is queued", () => {
    const clock = new PlaybackClock(0);
    clock.schedule(0, 0.2);
    expect(clock.shouldFlush(0, 0.25)).toBe(false);
    clock.schedule(0, 0.1);
    expect(clock.shouldFlush(0, 0.25)).toBe(true);
    clock.reset();
    expect(clock.queued(0)).toBe(0);
    expect(clock.schedule(0.5, 0.1)).toBeCloseTo(0.5);
  });
});
