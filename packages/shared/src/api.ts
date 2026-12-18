import { z } from "zod";
import { LevelSchema, type Level } from "./levels.js";
import { ModeSchema, type Mode, type Scenario } from "./scenario.js";
import type { Mistake, RecurringMistake } from "./mistake.js";

export const END_REASONS = ["user", "time_limit", "inactivity", "error", "disconnected"] as const;
export const EndReasonSchema = z.enum(END_REASONS);
export type EndReason = z.infer<typeof EndReasonSchema>;

export const CreateSessionRequestSchema = z
  .object({
    mode: ModeSchema,
    level: LevelSchema,
    scenarioId: z.string().optional(),
  })
  .refine((v) => v.mode !== "roleplay" || !!v.scenarioId, {
    message: "scenarioId is required for roleplay",
    path: ["scenarioId"],
  });
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

export interface CreateSessionResponse {
  sessionId: string;
  interactionId: string;
  authToken: string;
  expiresAt: string;
  maxSessionMinutes: number;
}

export const EndSessionRequestSchema = z.object({
  durationSeconds: z.number().int().min(0).max(24 * 3600),
  endReason: EndReasonSchema,
});
export type EndSessionRequest = z.infer<typeof EndSessionRequestSchema>;

export interface SessionSummary {
  id: string;
  mode: Mode;
  level: Level;
  scenarioId: string | null;
  scenarioTitle: string | null;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  endReason: EndReason | null;
  mistakeCount: number;
}

export interface SessionDetail extends SessionSummary {
  mistakes: Mistake[];
}

export interface AppConfig {
  maxSessionMinutes: number;
  inactivityWarnSeconds: number;
  inactivityEndSeconds: number;
}

export interface ScenariosResponse {
  scenarios: Scenario[];
}

export interface RecurringMistakesResponse {
  mistakes: RecurringMistake[];
}

export const API_ERROR_CODES = [
  "invalid_request",
  "not_found",
  "quota_exceeded",
  "upstream_error",
  "internal_error",
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface ApiError {
  error: { code: ApiErrorCode; message: string };
}
