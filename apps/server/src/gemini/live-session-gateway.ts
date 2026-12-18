import { GoogleGenAI } from "@google/genai";
import { reportMistakeDeclaration } from "@talk-english/shared";
import type { ThinkingLevel } from "../config.js";
import { QuotaExceededError, UpstreamError } from "../errors.js";

export interface LiveSessionInput {
  systemInstruction: string;
  expireTime: Date;
}

export interface LiveSessionCredentials {
  interactionId: string;
  authToken: string;
  expiresAt: string;
}

/** Port for creating a live tutor interaction plus a browser-safe, interaction-scoped token. */
export interface LiveSessionGateway {
  createSession(input: LiveSessionInput): Promise<LiveSessionCredentials>;
}

export interface GeminiLiveOptions {
  apiKey: string;
  model: string;
  voice: string;
  thinkingLevel: ThinkingLevel;
}

/** The slice of the SDK client we use (injectable for tests). */
export type InteractionsClient = Pick<GoogleGenAI, "interactions">;

const API_VERSION = "v1beta";

/** The only module that talks to Gemini. */
export class GeminiLiveGateway implements LiveSessionGateway {
  readonly #options: GeminiLiveOptions;
  readonly #client: InteractionsClient;

  constructor(options: GeminiLiveOptions, client?: InteractionsClient) {
    this.#options = options;
    this.#client = client ?? new GoogleGenAI({ apiKey: options.apiKey, apiVersion: API_VERSION });
  }

  async createSession({ systemInstruction, expireTime }: LiveSessionInput): Promise<LiveSessionCredentials> {
    const { model, voice, thinkingLevel } = this.#options;
    try {
      const interaction = await this.#client.interactions.create({
        model,
        store: false,
        system_instruction: systemInstruction,
        tools: [reportMistakeDeclaration],
        generation_config: { thinking_level: thinkingLevel, speech_config: [{ voice, language: "en-US" }] },
        api_version: API_VERSION,
      });
      if (!interaction.id) throw new Error("interaction response has no id");

      const requestedExpiry = expireTime.toISOString();
      const token = await this.#client.interactions.authTokens.create(interaction.id, {
        expire_time: requestedExpiry,
        api_version: API_VERSION,
      });
      if (!token.auth_token) throw new Error("auth token response has no auth_token");

      return { interactionId: interaction.id, authToken: token.auth_token, expiresAt: token.expires_at ?? requestedExpiry };
    } catch (err) {
      throw this.#mapError(err);
    }
  }

  #mapError(err: unknown): Error {
    const status = typeof err === "object" && err !== null && "status" in err ? (err as { status: unknown }).status : undefined;
    const raw = err instanceof Error ? err.message : String(err);
    const detail = `${status === undefined ? "" : `status ${String(status)}: `}${raw}`
      .replaceAll(this.#options.apiKey, "[redacted]")
      .slice(0, 500);
    if (status === 429 || /RESOURCE_EXHAUSTED/.test(raw)) return new QuotaExceededError(detail);
    return new UpstreamError("Could not start the Gemini session. Please try again.", detail);
  }
}
