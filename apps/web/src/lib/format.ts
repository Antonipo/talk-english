import type { EndReason, MistakeCategory } from "@talk-english/shared";
import { ApiRequestError } from "./api/client.js";
import { LiveCallError } from "./live/errors.js";

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds < 60) return `${seconds} s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s ? `${m} min ${s} s` : `${m} min`;
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

export const END_REASON_LABELS: Record<EndReason, string> = {
  user: "You ended the session",
  time_limit: "Time limit reached",
  inactivity: "Ended after inactivity",
  error: "Ended by an error",
  disconnected: "Connection lost",
};

export const CATEGORY_LABELS: Record<MistakeCategory, string> = {
  pronunciation: "Pronunciation",
  grammar: "Grammar",
  vocabulary: "Vocabulary",
};

export interface FriendlyError {
  title: string;
  message: string;
}

/** Turns any failure into clear English copy for the learner. */
export function friendlyError(err: unknown): FriendlyError {
  if (err instanceof LiveCallError) {
    const titles = {
      microphone: "Microphone unavailable",
      quota: "Daily limit reached",
      network: "Connection problem",
      upstream: "The tutor is unavailable",
      unavailable: "The tutor is unavailable",
    } as const;
    if (err.kind === "unavailable") {
      // Raw transport errors stay in the console; the learner gets actionable copy (S14).
      return {
        title: titles.unavailable,
        message:
          "Google's live tutor service seems to be temporarily unavailable — both connection methods failed. " +
          "Check your internet connection and try again in a few minutes.",
      };
    }
    return { title: titles[err.kind], message: err.message };
  }
  if (err instanceof ApiRequestError) {
    switch (err.code) {
      case "quota_exceeded":
        return {
          title: "Daily limit reached",
          message: `${err.message} The Gemini free tier allows only a few live sessions per day.`,
        };
      case "network_error":
        return { title: "Server unreachable", message: "Could not reach the app server. Is it running?" };
      case "not_found":
        return { title: "Not found", message: err.message };
      case "upstream_error":
        return { title: "The tutor is unavailable", message: err.message };
      default:
        return { title: "Something went wrong", message: err.message };
    }
  }
  return { title: "Something went wrong", message: err instanceof Error ? err.message : "Unexpected error." };
}
