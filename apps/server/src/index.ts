import { serve } from "@hono/node-server";
import { loadConfig, toAppConfig } from "./config.js";
import { loadScenarioCatalog } from "./content/scenario-catalog.js";
import { databaseFile, openDatabase } from "./db/database.js";
import { MistakeRepository } from "./db/mistake-repository.js";
import { SessionRepository } from "./db/session-repository.js";
import { GeminiCorrectionExtractor } from "./gemini/correction-extractor.js";
import { GeminiLiveGateway } from "./gemini/live-session-gateway.js";
import { createApp } from "./http/app.js";
import { SessionService } from "./services/session-service.js";

function main(): void {
  const config = loadConfig(process.env);
  const db = openDatabase(databaseFile(config.dataDir));
  const catalog = loadScenarioCatalog(config.contentDir);

  const service = new SessionService({
    sessions: new SessionRepository(db),
    mistakes: new MistakeRepository(db),
    catalog,
    gateway: new GeminiLiveGateway({
      apiKey: config.geminiApiKey,
      model: config.geminiModel,
      voice: config.geminiVoice,
      thinkingLevel: config.thinkingLevel,
    }),
    extractor: new GeminiCorrectionExtractor({ apiKey: config.geminiApiKey, model: config.extractionModel }),
    maxSessionMinutes: config.maxSessionMinutes,
  });
  const app = createApp({ service, catalog, appConfig: toAppConfig(config), staticDir: config.staticDir });

  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`talk-english server listening on http://${info.address}:${info.port}`);
  });

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`${signal} received, shutting down`);
    setTimeout(() => process.exit(1), 5_000).unref();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

try {
  main();
} catch (err) {
  console.error(`Failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
