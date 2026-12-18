import { MISTAKE_CATEGORIES } from "./mistake.js";

/** Name of the client-side tool the tutor calls for every correction. */
export const REPORT_MISTAKE_TOOL = "report_mistake";

/** Function declaration sent to Gemini at interaction creation. Keep it concise. */
export const reportMistakeDeclaration = {
  type: "function",
  name: REPORT_MISTAKE_TOOL,
  description:
    "Record one correction you just gave the learner so it appears on their screen and in their history. Call it once per correction, right when you give it.",
  parameters: {
    type: "object",
    properties: {
      category: {
        type: "string",
        enum: [...MISTAKE_CATEGORIES],
        description: "Kind of mistake.",
      },
      said: {
        type: "string",
        description: "What the learner said or how it sounded, e.g. 'tree' for 'three'.",
      },
      correct: { type: "string", description: "The correct word or phrase." },
      tip: {
        type: "string",
        description: "One short, practical tip (max 20 words), e.g. 'Put your tongue between your teeth for TH.'",
      },
    },
    required: ["category", "said", "correct", "tip"],
  },
} as const;
