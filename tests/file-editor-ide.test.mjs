import test from "node:test";
import assert from "node:assert/strict";
import { extractSymbols, filterSymbols, symbolAt, parseBlame, breadcrumbs } from "../mods/file-editor/ide.js";

test("outline finds declarations across languages", () => {
  const js = "export class Foo {\n  bar(x) {\n    if (x) {\n  }\n}\nconst go = async () => 1;\nfunction baz() {}\n";
  assert.deepEqual(extractSymbols(js).map((s) => [s.name, s.kind, s.line]), [
    ["Foo", "class", 1], ["bar", "method", 2], ["go", "function", 6], ["baz", "function", 7],
  ]);
  assert.deepEqual(extractSymbols("def a():\n  pass\n# Title\n## Sub").map((s) => s.name), ["a", "Title", "Sub"]);
  assert.deepEqual(extractSymbols("pub fn run() {}\nfunc (s *S) Go() {}").map((s) => s.name), ["run", "Go"]);
});

test("filter and cursor lookup", () => {
  const syms = extractSymbols("function alpha() {}\nfunction beta() {}\n");
  assert.deepEqual(filterSymbols(syms, "bt").map((s) => s.name), ["beta"]);
  assert.equal(symbolAt(syms, 25).name, "beta");
  assert.equal(symbolAt(syms, 0).name, "alpha");
});

test("blame porcelain reuses commit metadata for repeated shas", () => {
  const sha = "a".repeat(40);
  const out = parseBlame(`${sha} 1 1 2\nauthor Ann\nauthor-time 1700000000\nsummary Init\nfilename f\n\tone\n${sha} 2 2\nfilename f\n\ttwo\n`);
  assert.deepEqual(out.map((l) => [l.line, l.author, l.summary, l.text]), [[1, "Ann", "Init", "one"], [2, "Ann", "Init", "two"]]);
});

test("breadcrumbs", () => {
  assert.deepEqual(breadcrumbs("a/b"), [{ label: "a", path: "a" }, { label: "b", path: "a/b" }]);
  assert.deepEqual(breadcrumbs(""), []);
});

test("indent and outdent selected lines", async () => {
  const { planLineEdit } = await import("../mods/file-editor/editor-shortcuts.js");
  const text = "a\n  b\nc";
  const inEdit = planLineEdit(text, { start: 0, end: 5 }, "indent", 1, "  ");
  assert.equal(inEdit.text, "  a\n    b");
  const outEdit = planLineEdit(text, { start: 2, end: 5 }, "indent", -1, "  ");
  assert.equal(outEdit.text, "b");
  assert.equal(planLineEdit(text, { start: 0, end: 0 }, "indent", -1, "  "), null);
});

test("block comment toggles per line", async () => {
  const { planLineEdit } = await import("../mods/file-editor/editor-shortcuts.js");
  const on = planLineEdit("  a {}\nb", { start: 0, end: 8 }, "comment", 0, ["/*", "*/"]);
  assert.equal(on.text, "  /* a {} */\n/* b */");
  const off = planLineEdit(on.text, { start: 0, end: on.text.length }, "comment", 0, ["/*", "*/"]);
  assert.equal(off.text, "  a {}\nb");
});
