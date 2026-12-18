import { QuotaExceededError, UpstreamError } from "../errors.js";

/**
 * Maps any Gemini SDK failure to a domain error: 429 / RESOURCE_EXHAUSTED → QuotaExceededError,
 * anything else → UpstreamError with `userMessage`. The API key is redacted from the logged detail.
 */
export function toGeminiError(err: unknown, apiKey: string, userMessage: string): QuotaExceededError | UpstreamError {
  const status = typeof err === "object" && err !== null && "status" in err ? (err as { status: unknown }).status : undefined;
  const raw = err instanceof Error ? err.message : String(err);
  const detail = redact(`${status === undefined ? "" : `status ${String(status)}: `}${raw}`, apiKey).slice(0, 500);
  if (status === 429 || /RESOURCE_EXHAUSTED/.test(raw)) return new QuotaExceededError(detail);
  return new UpstreamError(userMessage, detail);
}

export function redact(text: string, apiKey: string): string {
  return apiKey ? text.replaceAll(apiKey, "[redacted]") : text;
}
