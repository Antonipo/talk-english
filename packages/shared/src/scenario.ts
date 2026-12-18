import { z } from "zod";

/** A role-play scenario loaded from content/scenarios/*.json. */
export const ScenarioSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  emoji: z.string().min(1),
  description: z.string().min(1),
  /** Role the tutor plays, e.g. "a hiring manager at a tech company". */
  tutorRole: z.string().min(1),
  /** Goal the learner should reach in the role-play. */
  learnerGoal: z.string().min(1),
});
export type Scenario = z.infer<typeof ScenarioSchema>;

export const MODES = ["free", "roleplay"] as const;
export const ModeSchema = z.enum(MODES);
export type Mode = z.infer<typeof ModeSchema>;
