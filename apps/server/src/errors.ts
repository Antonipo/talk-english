import type { ApiErrorCode } from "@talk-english/shared";

/** Base class for expected, client-facing failures. The message is safe to show to the user. */
export abstract class DomainError extends Error {
  abstract readonly code: ApiErrorCode;
  /** Server-side diagnostic detail; logged, never sent to clients. */
  readonly detail: string | undefined;

  constructor(message: string, detail?: string) {
    super(message);
    this.name = new.target.name;
    this.detail = detail;
  }
}

export class InvalidRequestError extends DomainError {
  readonly code = "invalid_request" as const;
}

export class NotFoundError extends DomainError {
  readonly code = "not_found" as const;
}

export const QUOTA_EXCEEDED_MESSAGE =
  "Gemini free tier limit reached (1 concurrent session, 5 sessions per day). Wait for any other session to end or try again later.";

/** Gemini 429 / RESOURCE_EXHAUSTED. Always carries the user-facing free tier message. */
export class QuotaExceededError extends DomainError {
  readonly code = "quota_exceeded" as const;

  constructor(detail?: string) {
    super(QUOTA_EXCEEDED_MESSAGE, detail);
  }
}

export class UpstreamError extends DomainError {
  readonly code = "upstream_error" as const;
}
