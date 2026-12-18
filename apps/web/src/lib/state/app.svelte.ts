import type { AppConfig, Level, Mode } from "@talk-english/shared";
import { api } from "../api/client.js";

export interface SessionSetup {
  mode: Mode;
  level: Level;
  scenarioId?: string;
  scenarioTitle?: string;
}

export type View =
  | { name: "home" }
  | { name: "session"; setup: SessionSetup }
  | { name: "summary"; sessionId: string; notice?: string }
  | { name: "history" };

interface AppState {
  view: View;
  config: AppConfig | null;
  /** Home selections survive a round trip through a session. */
  level: Level;
  mode: Mode;
  scenarioId: string | null;
}

/** Small runes-based app store. */
export const app = $state<AppState>({
  view: { name: "home" },
  config: null,
  level: "B1",
  mode: "free",
  scenarioId: null,
});

export function go(view: View): void {
  app.view = view;
  window.scrollTo({ top: 0 });
}

let configRequest: Promise<AppConfig> | null = null;

/** Loads `GET /api/config` once; a failed load can be retried. */
export function ensureConfig(): Promise<AppConfig> {
  configRequest ??= api.getConfig().then(
    (config) => (app.config = config),
    (err: unknown) => {
      configRequest = null;
      throw err;
    },
  );
  return configRequest;
}
