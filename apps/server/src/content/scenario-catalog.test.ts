import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadScenarioCatalog } from "./scenario-catalog.js";

const CONTENT_DIR = resolve(import.meta.dirname, "../../../../content");
const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempContent(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "talk-english-content-"));
  temps.push(dir);
  mkdirSync(join(dir, "scenarios"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, "scenarios", name), body);
  return dir;
}

const valid = {
  id: "cafe",
  title: "At a café",
  emoji: "☕",
  description: "Order a drink.",
  tutorRole: "a barista",
  learnerGoal: "order a coffee",
};

describe("loadScenarioCatalog", () => {
  it("loads the real content directory sorted by title", () => {
    const catalog = loadScenarioCatalog(CONTENT_DIR);
    const list = catalog.list();
    expect(list.length).toBeGreaterThanOrEqual(6);
    const titles = list.map((s) => s.title);
    expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
    expect(catalog.get("airport")?.title).toBe("At the airport");
    expect(catalog.get("missing")).toBeUndefined();
  });

  it("ignores non-json files", () => {
    const dir = tempContent({ "cafe.json": JSON.stringify(valid), "README.md": "# notes" });
    expect(loadScenarioCatalog(dir).list().map((s) => s.id)).toEqual(["cafe"]);
  });

  it("fails fast naming an invalid file", () => {
    const dir = tempContent({ "cafe.json": JSON.stringify(valid), "broken.json": JSON.stringify({ ...valid, id: "Bad Id" }) });
    expect(() => loadScenarioCatalog(dir)).toThrow(/broken\.json/);
  });

  it("fails fast naming a file with malformed JSON", () => {
    const dir = tempContent({ "oops.json": "{ not json" });
    expect(() => loadScenarioCatalog(dir)).toThrow(/oops\.json/);
  });

  it("rejects duplicate scenario ids", () => {
    const dir = tempContent({ "a.json": JSON.stringify(valid), "b.json": JSON.stringify({ ...valid, title: "Other" }) });
    expect(() => loadScenarioCatalog(dir)).toThrow(/b\.json.*cafe|cafe.*b\.json/);
  });
});
