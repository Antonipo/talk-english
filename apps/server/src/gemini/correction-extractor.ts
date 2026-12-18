import { GoogleGenAI } from "@google/genai";
import { MISTAKE_CATEGORIES, MistakeInputSchema, type MistakeInput } from "@talk-english/shared";
import { UpstreamError } from "../errors.js";
import { toGeminiError } from "./upstream-error.js";

export interface TurnText {
  learner: string;
  tutor: string;
}

/** Port: finds the corrections the tutor gave in one exchange (S15). */
export interface CorrectionExtractor {
  extract(input: TurnText): Promise<MistakeInput[]>;
}

export interface GeminiExtractorOptions {
  apiKey: string;
  model: string;
}

/** The slice of the SDK client we use (injectable for tests). */
export type GenerateContentClient = Pick<GoogleGenAI, "models">;

const FAILURE_MESSAGE = "Could not analyse the last exchange for corrections.";

const SYSTEM_INSTRUCTION = `You read one exchange between an English learner and their English tutor.
Extract ONLY corrections the tutor explicitly gave the learner in this exchange (pronunciation, grammar or vocabulary).
For each correction:
- category: "pronunciation", "grammar" or "vocabulary". Any correction about how a word or sound was pronounced is "pronunciation", even when the transcript spells the learner's word correctly.
- said: what the learner said. For pronunciation, "said" is how the tutor says it sounded (e.g. "tree"); the learner transcript is auto-corrected and often shows the right word, so do not copy it.
- correct: "correct" must be the exact form the tutor said is right. Never suggest alternatives of your own (no contractions, synonyms or style changes the tutor did not give).
- tip: one short tip (max 20 words) taken from the tutor's explanation.
Skip a grammar or vocabulary correction when the learner's words already match the tutor's corrected form.
Return [] when the tutor gave no correction. Never invent corrections the tutor did not give, even if the learner made other mistakes.
Repeating, echoing or acknowledging the learner's words is not a correction (for example "Playing football" or "Nice!"). Only include a correction when the tutor explicitly points out an error or explicitly gives the corrected form as a correction.`;

const RESPONSE_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: {
      category: { type: "string", enum: [...MISTAKE_CATEGORIES] },
      said: { type: "string" },
      correct: { type: "string" },
      tip: { type: "string" },
    },
    required: ["category", "said", "correct", "tip"],
  },
} as const;

/** Small text model with structured JSON output; deterministic (temperature 0). */
export class GeminiCorrectionExtractor implements CorrectionExtractor {
  readonly #options: GeminiExtractorOptions;
  readonly #client: GenerateContentClient;

  constructor(options: GeminiExtractorOptions, client?: GenerateContentClient) {
    this.#options = options;
    // v1 rejects systemInstruction ("Developer instruction is not enabled for api version v1").
    this.#client = client ?? new GoogleGenAI({ apiKey: options.apiKey, apiVersion: "v1beta" });
  }

  async extract({ learner, tutor }: TurnText): Promise<MistakeInput[]> {
    let text: string | undefined;
    try {
      const response = await this.#client.models.generateContent({
        model: this.#options.model,
        contents: `Learner said:\n${learner}\n\nTutor replied:\n${tutor}`,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          temperature: 0,
          responseMimeType: "application/json",
          responseJsonSchema: RESPONSE_SCHEMA,
        },
      });
      text = response.text;
    } catch (err) {
      throw toGeminiError(err, this.#options.apiKey, FAILURE_MESSAGE);
    }
    return parseCorrections(text);
  }
}

/** Keeps only items that satisfy the shared contract; anything not a JSON array is an upstream failure. */
function parseCorrections(text: string | undefined): MistakeInput[] {
  let data: unknown;
  try {
    data = JSON.parse(text ?? "");
  } catch {
    throw new UpstreamError(FAILURE_MESSAGE, "extraction model returned non-JSON output");
  }
  if (!Array.isArray(data)) throw new UpstreamError(FAILURE_MESSAGE, "extraction model did not return a JSON array");
  return data.flatMap((item) => {
    const parsed = MistakeInputSchema.safeParse(item);
    return parsed.success && !isNoOp(parsed.data) ? [parsed.data] : [];
  });
}

/** "three → three" is not a correction; case marks stress ("comFORtable" → "COMfortable"), so keep it there. */
function isNoOp(m: MistakeInput): boolean {
  const keepCase = m.category === "pronunciation" && /\p{Ll}\p{Lu}|\p{Lu}{2}/u.test(`${m.said} ${m.correct}`);
  const norm = (t: string) =>
    (keepCase ? t : t.toLowerCase())
      .replace(/’/g, "'")
      .replace(/[^\p{L}\p{N}'-]+/gu, " ")
      .trim();
  return norm(m.said) === norm(m.correct);
}
