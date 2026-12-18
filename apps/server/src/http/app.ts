import { resolve } from "node:path";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { serveStatic } from "@hono/node-server/serve-static";
import { z } from "zod";
import {
  CreateSessionRequestSchema,
  EndSessionRequestSchema,
  MistakeInputSchema,
  TurnInputSchema,
  type ApiError,
  type ApiErrorCode,
  type AppConfig,
} from "@talk-english/shared";
import type { ScenarioCatalog } from "../content/scenario-catalog.js";
import { DomainError, InvalidRequestError, NotFoundError } from "../errors.js";
import type { SessionService } from "../services/session-service.js";

export interface AppDeps {
  service: SessionService;
  catalog: ScenarioCatalog;
  appConfig: AppConfig;
  /** Built SPA directory; when set, serves it with an index.html fallback. */
  staticDir?: string | undefined;
  log?: (message: string) => void;
}

const MAX_BODY_BYTES = 16 * 1024;

const STATUS: Record<ApiErrorCode, ContentfulStatusCode> = {
  invalid_request: 400,
  not_found: 404,
  quota_exceeded: 429,
  upstream_error: 502,
  internal_error: 500,
};

const limitQuery = (fallback: number, max: number) =>
  z.object({ limit: z.coerce.number().int().min(1).max(max).default(fallback) });
const SessionsQuery = limitQuery(20, 100);
const RecurringQuery = limitQuery(5, 50);

const apiError = (code: ApiErrorCode, message: string): ApiError => ({ error: { code, message } });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const msg = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
  throw new InvalidRequestError(`Invalid request: ${msg}`);
}

async function jsonBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new InvalidRequestError("Request body must be valid JSON");
  }
  return parse(schema, body);
}

const query = <T>(c: Context, schema: z.ZodType<T>): T =>
  parse(schema, Object.fromEntries(Object.entries(c.req.query()).filter(([, v]) => v !== "")));

export function createApp({ service, catalog, appConfig, staticDir, log = console.error }: AppDeps) {
  const app = new Hono();
  const scenarios = { scenarios: catalog.list() };

  app.use(
    "/api/*",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json(apiError("invalid_request", "Request body is too large"), 413),
    }),
  );

  app.get("/api/health", (c) => c.json({ ok: true }));
  app.get("/api/config", (c) => c.json(appConfig));
  app.get("/api/scenarios", (c) => c.json(scenarios));

  app.post("/api/sessions", async (c) => {
    const req = await jsonBody(c, CreateSessionRequestSchema);
    return c.json(await service.createSession(req), 201);
  });
  app.get("/api/sessions", (c) => c.json({ sessions: service.listSessions(query(c, SessionsQuery).limit) }));
  app.get("/api/sessions/:id", (c) => c.json(service.getSession(c.req.param("id"))));
  app.post("/api/sessions/:id/mistakes", async (c) => {
    const input = await jsonBody(c, MistakeInputSchema);
    return c.json(service.addMistake(c.req.param("id"), input), 201);
  });
  app.post("/api/sessions/:id/turns", async (c) => {
    const turn = await jsonBody(c, TurnInputSchema);
    return c.json({ mistakes: await service.processTurn(c.req.param("id"), turn) });
  });
  app.post("/api/sessions/:id/end", async (c) => {
    const req = await jsonBody(c, EndSessionRequestSchema);
    return c.json(service.endSession(c.req.param("id"), req));
  });
  app.get("/api/mistakes/recurring", (c) =>
    c.json({ mistakes: service.recurringMistakes(query(c, RecurringQuery).limit) }),
  );
  app.all("/api/*", () => {
    throw new NotFoundError("Not found");
  });

  if (staticDir) {
    const root = resolve(staticDir);
    app.use(
      "/*",
      serveStatic({
        root,
        onFound: (path, c) => {
          if (path.includes("/assets/")) c.header("Cache-Control", "public, max-age=31536000, immutable");
        },
      }),
    );
    // SPA fallback: unknown non-API GETs render the app shell.
    app.get("/*", serveStatic({ root, path: "index.html" }));
  }

  app.notFound((c) => c.json(apiError("not_found", "Not found"), 404));

  app.onError((err, c) => {
    if (err instanceof DomainError) {
      if (err.code === "quota_exceeded" || err.code === "upstream_error") {
        log(`[${err.code}] ${c.req.method} ${c.req.path}: ${err.detail ?? err.message}`);
      }
      return c.json(apiError(err.code, err.message), STATUS[err.code]);
    }
    log(`[internal_error] ${c.req.method} ${c.req.path}: ${err.name}: ${err.message}`.replace(/\s+/g, " "));
    return c.json(apiError("internal_error", "Something went wrong on the server"), 500);
  });

  return app;
}
