import { describe, expect, it } from "vitest";
import { GeminiCorrectionExtractor, type GenerateContentClient } from "./correction-extractor.js";
import { QuotaExceededError, UpstreamError } from "../errors.js";

const KEY = "AIzaSyFAKE_extractor_key_0123456789";
const turn = { learner: "Yesterday we go to the park and we eat ice cream.", tutor: "Nice! Instead of 'we go', say 'we went'." };

function fakeClient(respond: (params: unknown) => Promise<unknown>) {
  const calls: unknown[] = [];
  const client = {
    models: {
      generateContent: async (params: unknown) => {
        calls.push(params);
        return respond(params);
      },
    },
  } as unknown as GenerateContentClient;
  return { client, calls };
}

const extractor = (client: GenerateContentClient) => new GeminiCorrectionExtractor({ apiKey: KEY, model: "gemini-flash-lite-latest" }, client);

describe("GeminiCorrectionExtractor", () => {
  it("asks the model for deterministic JSON and returns the parsed corrections", async () => {
    const items = [
      { category: "grammar", said: "we go", correct: "we went", tip: "Use the past tense for yesterday." },
      { category: "grammar", said: " we eat ", correct: "we ate", tip: "Eat → ate in the past." },
    ];
    const { client, calls } = fakeClient(async () => ({ text: JSON.stringify(items) }));
    const r = await extractor(client).extract(turn);
    expect(r).toEqual([items[0], { ...items[1], said: "we eat" }]);

    const params = calls[0] as {
      model: string;
      contents: string;
      config: { temperature: number; responseMimeType: string; responseJsonSchema: { type: string }; systemInstruction: string };
    };
    expect(params.model).toBe("gemini-flash-lite-latest");
    expect(params.config.temperature).toBe(0);
    expect(params.config.responseMimeType).toBe("application/json");
    expect(params.config.responseJsonSchema.type).toBe("array");
    expect(params.config.systemInstruction).toMatch(/only corrections the tutor explicitly gave/i);
    // Any correction about how a word or sound was pronounced is "pronunciation", even when the transcript spelling looks right.
    expect(params.config.systemInstruction).toMatch(/about how a word or sound was pronounced.*"pronunciation"/i);
    // The learner transcript is auto-corrected ("tree" arrives as "three"): take "said" from the tutor's words (L15).
    expect(params.config.systemInstruction).toMatch(/for pronunciation, "said" is how the tutor says it sounded/i);
    expect(params.config.systemInstruction).toMatch(/"correct" must be the exact form the tutor said/i);
    expect(params.config.systemInstruction).toMatch(/never suggest alternatives of your own/i);
    expect(params.config.systemInstruction).toMatch(/skip a grammar or vocabulary correction when the learner's words already match/i);
    // Echoes like "Playing football" were read as corrections the tutor never gave (L13).
    expect(params.config.systemInstruction).toMatch(/repeating, echoing or acknowledging the learner's words is not a correction/i);
    expect(params.contents).toContain(turn.learner);
    expect(params.contents).toContain(turn.tutor);
  });

  it("drops invalid items and keeps valid ones", async () => {
    const { client } = fakeClient(async () => ({
      text: JSON.stringify([
        { category: "spelling", said: "a", correct: "b", tip: "c" },
        { category: "grammar", said: "", correct: "b", tip: "c" },
        "nonsense",
        { category: "vocabulary", said: "make a photo", correct: "take a photo", tip: "We take photos." },
      ]),
    }));
    expect(await extractor(client).extract(turn)).toEqual([
      { category: "vocabulary", said: "make a photo", correct: "take a photo", tip: "We take photos." },
    ]);
  });

  // Case marks word stress, a priority of the prompt; hyphens split syllables (L17).
  it.each([
    ["pronunciation", "comFORtable", "COMfortable"],
    ["pronunciation", "com-FOR-ta-ble", "COM-for-ta-ble"],
    ["grammar", "its", "it's"],
    ["pronunciation", "live", "leave"],
  ] as const)("keeps the real %s correction %s → %s", async (category, said, correct) => {
    const item = { category, said, correct, tip: "Tip." };
    const { client } = fakeClient(async () => ({ text: JSON.stringify([item]) }));
    expect(await extractor(client).extract(turn)).toEqual([item]);
  });

  // A non-correction like "three → three" (said and correct only differ in case/space/punctuation) is noise (L15).
  it("drops items whose said and correct are the same text", async () => {
    const { client } = fakeClient(async () => ({
      text: JSON.stringify([
        { category: "pronunciation", said: "Three", correct: "three.", tip: "TH sound." },
        { category: "pronunciation", said: "tree", correct: "three", tip: "TH sound." },
      ]),
    }));
    expect(await extractor(client).extract(turn)).toEqual([{ category: "pronunciation", said: "tree", correct: "three", tip: "TH sound." }]);
  });

  it("returns [] when the tutor gave no correction", async () => {
    const { client } = fakeClient(async () => ({ text: "[]" }));
    expect(await extractor(client).extract(turn)).toEqual([]);
  });

  it.each([
    ["non-JSON text", { text: "Sure! Here are the corrections" }],
    ["a JSON object instead of an array", { text: '{"category":"grammar"}' }],
    ["an empty response", { text: undefined }],
  ])("treats %s as an upstream error", async (_label, response) => {
    const { client } = fakeClient(async () => response);
    await expect(extractor(client).extract(turn)).rejects.toBeInstanceOf(UpstreamError);
  });

  it.each([
    ["HTTP 429", Object.assign(new Error(`Too many requests for ${KEY}`), { status: 429 })],
    ["RESOURCE_EXHAUSTED", new Error(`{"error":{"status":"RESOURCE_EXHAUSTED"}} ${KEY}`)],
  ])("maps quota errors (%s) to QuotaExceededError without the key", async (_l, err) => {
    const { client } = fakeClient(async () => Promise.reject(err));
    const p = extractor(client).extract(turn);
    await expect(p).rejects.toBeInstanceOf(QuotaExceededError);
    await expect(p).rejects.toSatisfy((e: QuotaExceededError) => !String(e.detail).includes(KEY) && !e.message.includes(KEY));
  });

  it("maps other failures to UpstreamError and redacts the key", async () => {
    const { client } = fakeClient(async () => Promise.reject(Object.assign(new Error(`API key ${KEY} not valid`), { status: 403 })));
    const p = extractor(client).extract(turn);
    await expect(p).rejects.toBeInstanceOf(UpstreamError);
    await expect(p).rejects.toSatisfy(
      (e: UpstreamError) => !e.message.includes(KEY) && String(e.detail).includes("[redacted]") && !String(e.detail).includes(KEY),
    );
  });
});
