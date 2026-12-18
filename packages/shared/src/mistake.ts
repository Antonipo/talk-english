import { z } from "zod";

export const MISTAKE_CATEGORIES = ["pronunciation", "grammar", "vocabulary"] as const;
export const MistakeCategorySchema = z.enum(MISTAKE_CATEGORIES);
export type MistakeCategory = z.infer<typeof MistakeCategorySchema>;

/** A correction reported by the tutor through the report_mistake tool. */
export const MistakeInputSchema = z.object({
  category: MistakeCategorySchema,
  said: z.string().trim().min(1).max(200),
  correct: z.string().trim().min(1).max(200),
  tip: z.string().trim().min(1).max(400),
});
export type MistakeInput = z.infer<typeof MistakeInputSchema>;

export interface Mistake extends MistakeInput {
  id: number;
  sessionId: string;
  createdAt: string;
}

export interface RecurringMistake {
  category: MistakeCategory;
  correct: string;
  /** Most recent way the learner said it. */
  said: string;
  tip: string;
  count: number;
}
