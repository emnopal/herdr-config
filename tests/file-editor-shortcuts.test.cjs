const { test } = require("node:test");
const assert = require("node:assert/strict");

test("selection starts at the cursor and cycles through literal matches", async () => {
  const { nextSelectionMatch } = await import("../mods/file-editor/editor-shortcuts.js");
  const text = "é_clair + é_clair";
  const first = nextSelectionMatch(text, { start: 2, end: 2 });
  assert.deepEqual(first, { start: 0, end: 7 });
  const second = nextSelectionMatch(text, first);
  assert.deepEqual(second, { start: 10, end: 17 });
  assert.deepEqual(nextSelectionMatch(text, second), first);
});

test("line comment toggle preserves CRLF, indentation, BOM, and the next line", async () => {
  const { planLineEdit } = await import("../mods/file-editor/editor-shortcuts.js");
  const original = "\uFEFF  first\r\n\r\n  second\r\nthird";
  const selection = { start: 1, end: original.indexOf("third") };
  const edit = planLineEdit(original, selection, "comment", 0, "//");
  const apply = (text, { range, text: replacement }) =>
    text.slice(0, range.start) + replacement + text.slice(range.end);
  const commented = apply(original, edit);
  assert.equal(commented, "\uFEFF  // first\r\n\r\n  // second\r\nthird");
  assert.equal(edit.selection.end, commented.indexOf("third"));
  const undo = planLineEdit(commented, edit.selection, "comment", 0, "//");
  assert.equal(apply(commented, undo), original);
  assert.deepEqual(undo.selection, selection);
  assert.equal(planLineEdit(original, selection, "comment", 0), null);
});
