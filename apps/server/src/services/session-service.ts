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
  TurnInput,
} from "@talk-english/shared";
import type { ScenarioCatalog } from "../content/scenario-catalog.js";
import type { MistakeRepository } from "../db/mistake-repository.js";
import type { SessionRecord, SessionRepository } from "../db/session-repository.js";
import { NotFoundError } from "../errors.js";
import type { CorrectionExtractor } from "../gemini/correction-extractor.js";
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
  extractor: CorrectionExtractor;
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

  /**
   * Tool path (report_mistake). A correction already stored for this session (same category and
   * correct form, e.g. extracted from the transcript first) is not stored again: the existing row
   * is returned, so the caller still gets a valid Mistake.
   */
  addMistake(sessionId: string, input: MistakeInput): Mistake {
    this.#require(sessionId);
    return this.#d.mistakes.insertIfAbsent(sessionId, input, this.#d.now().toISOString()).mistake;
  }

  /**
   * Transcript path (S15): extracts the corrections the tutor gave in one exchange and stores the
   * new ones. Late turns after End are accepted. Returns only newly stored mistakes.
   */
  async processTurn(sessionId: string, turn: TurnInput): Promise<Mistake[]> {
    this.#require(sessionId);
    const extracted = await this.#d.extractor.extract(turn);
    const createdAt = this.#d.now().toISOString();
    return extracted.flatMap((m) => {
      const r = this.#d.mistakes.insertIfAbsent(sessionId, m, createdAt);
      return r.created ? [r.mistake] : [];
    });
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
