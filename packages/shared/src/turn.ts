import { z } from "zod";
import type { Mistake } from "./mistake.js";

export const TURN_LEARNER_MAX = 2000;
export const TURN_TUTOR_MAX = 4000;

/** One exchange of the live transcript: what the learner said and the tutor's reply (S15). */
export const TurnInputSchema = z.object({
  learner: z.string().trim().min(1).max(TURN_LEARNER_MAX),
  tutor: z.string().trim().min(1).max(TURN_TUTOR_MAX),
});
export type TurnInput = z.infer<typeof TurnInputSchema>;

/** Corrections extracted from the turn that were newly stored (duplicates are omitted). */
export interface TurnResponse {
  mistakes: Mistake[];
}
