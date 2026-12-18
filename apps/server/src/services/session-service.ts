import { randomUUID } from "node:crypto";
import type {
  CreateSessionRequest,
  CreateSessionResponse,
  EndSessionRequest,
  Mistake,
  MistakeInput,
  RecurringMistake,
  Scenario,
  SessionDetail,
  SessionSummary,
} from "@talk-english/shared";
import type { ScenarioCatalog } from "../content/scenario-catalog.js";
import type { MistakeRepository } from "../db/mistake-repository.js";
import type { SessionRecord, SessionRepository } from "../db/session-repository.js";
import { NotFoundError } from "../errors.js";
import type { LiveSessionGateway } from "../gemini/live-session-gateway.js";
import { buildSystemInstruction } from "../tutor/prompt-builder.js";

/** Recurring mistakes fed into each new session's prompt. */
const PROMPT_RECURRING_LIMIT = 5;
/** Token outlives the max session length by this margin. */
const TOKEN_MARGIN_MINUTES = 5;

export interface SessionServiceDeps {
  sessions: SessionRepository;
  mistakes: MistakeRepository;
  catalog: ScenarioCatalog;
  gateway: LiveSessionGateway;
  maxSessionMinutes: number;
  now?: () => Date;
  newId?: () => string;
}

export class SessionService {
  readonly #d: Required<SessionServiceDeps>;

  constructor(deps: SessionServiceDeps) {
    this.#d = { now: () => new Date(), newId: randomUUID, ...deps };
  }

  async createSession(req: CreateSessionRequest): Promise<CreateSessionResponse> {
    const { sessions, mistakes, gateway, maxSessionMinutes, now, newId } = this.#d;
    let scenario: Scenario | undefined;
    if (req.mode === "roleplay") {
      scenario = this.#d.catalog.get(req.scenarioId ?? "");
      if (!scenario) throw new NotFoundError(`Scenario "${req.scenarioId ?? ""}" not found`);
    }

    const systemInstruction = buildSystemInstruction({
      level: req.level,
      mode: req.mode,
      scenario,
      recurringMistakes: mistakes.recurring(PROMPT_RECURRING_LIMIT),
    });
    const startedAt = now();
    const expireTime = new Date(startedAt.getTime() + (maxSessionMinutes + TOKEN_MARGIN_MINUTES) * 60_000);
    const live = await gateway.createSession({ systemInstruction, expireTime });

    // Persist only once Gemini accepted the session, so failed attempts leave no trace.
    const sessionId = newId();
    sessions.insert({
      id: sessionId,
      mode: req.mode,
      level: req.level,
      scenarioId: scenario?.id ?? null,
      startedAt: startedAt.toISOString(),
    });
    return { sessionId, ...live, maxSessionMinutes };
  }

  addMistake(sessionId: string, input: MistakeInput): Mistake {
    this.#require(sessionId);
    return this.#d.mistakes.insert(sessionId, input, this.#d.now().toISOString());
  }

  /** Ends the session; if it already ended, returns the stored summary unchanged. */
  endSession(sessionId: string, req: EndSessionRequest): SessionSummary {
    this.#require(sessionId);
    this.#d.sessions.end(sessionId, { endedAt: this.#d.now().toISOString(), ...req });
    return this.#summary(this.#require(sessionId));
  }

  listSessions(limit: number): SessionSummary[] {
    return this.#d.sessions.list(limit).map((r) => this.#summary(r));
  }

  getSession(sessionId: string): SessionDetail {
    const record = this.#require(sessionId);
    return { ...this.#summary(record), mistakes: this.#d.mistakes.listBySession(sessionId) };
  }

  recurringMistakes(limit: number): RecurringMistake[] {
    return this.#d.mistakes.recurring(limit);
  }

  #require(sessionId: string): SessionRecord {
    const record = this.#d.sessions.findById(sessionId);
    if (!record) throw new NotFoundError(`Session "${sessionId}" not found`);
    return record;
  }

  #summary(r: SessionRecord): SessionSummary {
    const title = r.scenarioId ? (this.#d.catalog.get(r.scenarioId)?.title ?? null) : null;
    return { ...r, scenarioTitle: title };
  }
}
