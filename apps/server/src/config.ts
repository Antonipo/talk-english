import { z } from "zod";
import type { AppConfig } from "@talk-english/shared";

const THINKING_LEVELS = ["low", "medium", "high"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

const int = (min: number, max: number, fallback: number) => z.coerce.number().int().min(min).max(max).default(fallback);

const EnvSchema = z
  .object({
    GEMINI_API_KEY: z.string({ error: "is required" }).trim().min(1, "is required"),
    PORT: int(1, 65_535, 8787),
    // Loopback by default: a local run must not expose the API (and the key's quota) to the network.
    HOST: z.string().default("127.0.0.1"),
    DATA_DIR: z.string().default("./data"),
    CONTENT_DIR: z.string().default("../../content"),
    STATIC_DIR: z.string().optional(),
    MAX_SESSION_MINUTES: int(1, 240, 20),
    INACTIVITY_WARN_SECONDS: int(5, 3600, 30),
    INACTIVITY_END_SECONDS: int(5, 3600, 45),
    GEMINI_MODEL: z.string().default("gemini-live-duplex-1"),
    GEMINI_VOICE: z.string().default("Fola"),
    THINKING_LEVEL: z.enum(THINKING_LEVELS).default("low"),
    // Small text model that extracts corrections from each transcript turn (S15).
    EXTRACTION_MODEL: z.string().default("gemini-flash-lite-latest"),
  })
  .refine((e) => e.INACTIVITY_END_SECONDS > e.INACTIVITY_WARN_SECONDS, {
    message: "must be greater than INACTIVITY_WARN_SECONDS",
    path: ["INACTIVITY_END_SECONDS"],
  });

export interface ServerConfig {
  geminiApiKey: string;
  port: number;
  host: string;
  dataDir: string;
  contentDir: string;
  staticDir: string | undefined;
  maxSessionMinutes: number;
  inactivityWarnSeconds: number;
  inactivityEndSeconds: number;
  geminiModel: string;
  geminiVoice: string;
  thinkingLevel: ThinkingLevel;
  extractionModel: string;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Parse the process environment into a typed config. Pure: pass any env-like record. */
export function loadConfig(env: Record<string, string | undefined>): ServerConfig {
  // Treat empty strings (e.g. `STATIC_DIR=` in compose) as unset so defaults apply.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    // Only variable names and rule messages; never input values (they may contain the API key).
    const problems = parsed.error.issues.map((i) => `${i.path.join(".") || "env"} ${i.message}`);
    throw new ConfigError(`Invalid configuration: ${problems.join("; ")}`);
  }
  const e = parsed.data;
  return {
    geminiApiKey: e.GEMINI_API_KEY,
    port: e.PORT,
    host: e.HOST,
    dataDir: e.DATA_DIR,
    contentDir: e.CONTENT_DIR,
    staticDir: e.STATIC_DIR,
    maxSessionMinutes: e.MAX_SESSION_MINUTES,
    inactivityWarnSeconds: e.INACTIVITY_WARN_SECONDS,
    inactivityEndSeconds: e.INACTIVITY_END_SECONDS,
    geminiModel: e.GEMINI_MODEL,
    geminiVoice: e.GEMINI_VOICE,
    thinkingLevel: e.THINKING_LEVEL,
    extractionModel: e.EXTRACTION_MODEL,
  };
}

/** The subset of the config the browser may see. */
export function toAppConfig(c: ServerConfig): AppConfig {
  return {
    maxSessionMinutes: c.maxSessionMinutes,
    inactivityWarnSeconds: c.inactivityWarnSeconds,
    inactivityEndSeconds: c.inactivityEndSeconds,
  };
}
