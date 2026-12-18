import {
  API_ERROR_CODES,
  type ApiErrorCode,
  type AppConfig,
  type CreateSessionRequest,
  type CreateSessionResponse,
  type EndSessionRequest,
  type Mistake,
  type MistakeInput,
  type RecurringMistakesResponse,
  type ScenariosResponse,
  type SessionDetail,
  type SessionSummary,
  type TurnInput,
  type TurnResponse,
} from "@talk-english/shared";

export type ApiRequestErrorCode = ApiErrorCode | "network_error";

/** Any failed API call. `status` is 0 when the request never reached the server. */
export class ApiRequestError extends Error {
  override readonly name = "ApiRequestError";
  constructor(
    readonly code: ApiRequestErrorCode,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function isApiErrorCode(v: unknown): v is ApiErrorCode {
  return typeof v === "string" && (API_ERROR_CODES as readonly string[]).includes(v);
}

async function toError(res: Response): Promise<ApiRequestError> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const err = (body as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
  if (err && isApiErrorCode(err.code) && typeof err.message === "string") {
    return new ApiRequestError(err.code, err.message, res.status);
  }
  return new ApiRequestError(codeForStatus(res.status), `Request failed with status ${res.status}`, res.status);
}

/** Fallback when the body is not an ApiError (e.g. a proxy error page). */
function codeForStatus(status: number): ApiErrorCode {
  if (status === 429) return "quota_exceeded";
  if (status === 404) return "not_found";
  if (status < 500) return "invalid_request";
  if (status === 500) return "internal_error";
  return "upstream_error";
}

async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: { accept: "application/json" } };
  if (body !== undefined) {
    init.headers = { accept: "application/json", "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (cause) {
    throw new ApiRequestError("network_error", cause instanceof Error ? cause.message : "Network error", 0);
  }
  if (!res.ok) throw await toError(res);
  return (await res.json()) as T;
}

const id = (v: string) => encodeURIComponent(v);

export const api = {
  getConfig: () => request<AppConfig>("GET", "/api/config"),
  getScenarios: () => request<ScenariosResponse>("GET", "/api/scenarios"),
  createSession: (req: CreateSessionRequest) => request<CreateSessionResponse>("POST", "/api/sessions", req),
  reportMistake: (sessionId: string, mistake: MistakeInput) =>
    request<Mistake>("POST", `/api/sessions/${id(sessionId)}/mistakes`, mistake),
  /** Sends one learner/tutor exchange; the server extracts and stores the tutor's corrections (S15). */
  submitTurn: (sessionId: string, turn: TurnInput) =>
    request<TurnResponse>("POST", `/api/sessions/${id(sessionId)}/turns`, turn),
  endSession: (sessionId: string, req: EndSessionRequest) =>
    request<SessionSummary>("POST", `/api/sessions/${id(sessionId)}/end`, req),
  listSessions: (limit = 20) => request<{ sessions: SessionSummary[] }>("GET", `/api/sessions?limit=${limit}`),
  getSession: (sessionId: string) => request<SessionDetail>("GET", `/api/sessions/${id(sessionId)}`),
  getRecurringMistakes: (limit = 5) =>
    request<RecurringMistakesResponse>("GET", `/api/mistakes/recurring?limit=${limit}`),
};
