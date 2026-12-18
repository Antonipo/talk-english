import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ScenarioSchema, type Scenario } from "@talk-english/shared";

export interface ScenarioCatalog {
  /** All scenarios sorted by title. */
  list(): Scenario[];
  get(id: string): Scenario | undefined;
}

/** Load and validate every `*.json` in `<contentDir>/scenarios`. Throws naming the offending file. */
export function loadScenarioCatalog(contentDir: string): ScenarioCatalog {
  const dir = join(contentDir, "scenarios");
  const byId = new Map<string, Scenario>();
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();

  for (const file of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(dir, file), "utf8"));
    } catch (err) {
      throw new Error(`Invalid scenario file ${file}: ${(err as Error).message}`);
    }
    const parsed = ScenarioSchema.safeParse(raw);
    if (!parsed.success) {
      const problems = parsed.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; ");
      throw new Error(`Invalid scenario file ${file}: ${problems}`);
    }
    if (byId.has(parsed.data.id)) {
      throw new Error(`Invalid scenario file ${file}: duplicate id "${parsed.data.id}"`);
    }
    byId.set(parsed.data.id, parsed.data);
  }

  const sorted = [...byId.values()].sort((a, b) => a.title.localeCompare(b.title));
  return {
    list: () => sorted,
    get: (id) => byId.get(id),
  };
}
