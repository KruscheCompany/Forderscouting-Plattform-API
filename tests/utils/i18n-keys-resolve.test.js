"use strict";

const fs = require("fs");
const path = require("path");
const de = require("../../de.json");
const en = require("../../en.json");

const SRC = path.join(__dirname, "..", "..", "src");

const sourceFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".js") ? [full] : [];
  });

// Every literal key passed to t(ctx, "...") in src/.
const usedKeys = () => {
  const call = /\bt\(\s*ctx\s*,\s*(["'])((?:\\.|(?!\1).)*)\1/g;
  const keys = new Map();
  for (const file of sourceFiles(SRC)) {
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(call)) {
      const where = `${path.relative(SRC, file)}:${source.slice(0, match.index).split("\n").length}`;
      keys.set(match[2], [...(keys.get(match[2]) || []), where]);
    }
  }
  return keys;
};

describe("translation keys used by t()", () => {
  const keys = usedKeys();

  test("the scan finds the t() calls", () => {
    expect(keys.size).toBeGreaterThan(50);
  });

  // t() only reads flat keys, and the translation sync re-nests keys at ".",
  // so a key must be a flat string in both files and must not contain ".".
  test.each(["de", "en"])("every key resolves as a flat, dot-free key in %s.json", (locale) => {
    const dict = locale === "de" ? de : en;
    const broken = [...keys]
      .filter(([key]) => typeof dict[key] !== "string" || key.includes("."))
      .map(([key, where]) => `${key}  (${where.join(", ")})`);
    expect(broken).toEqual([]);
  });
});
