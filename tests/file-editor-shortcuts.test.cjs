const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");

test("saving keeps edits made while the write is pending in the buffer and dirty cache", async () => {
  const { countLines, isContentDirty, splitPathInfo } = await import("../mods/file-editor/file-logic.js");
  const source = readFileSync("mods/file-editor/main.js", "utf8");
  const method = source.slice(source.indexOf("  saveFile(cx) {"), source.indexOf("\n  /**", source.indexOf("  saveFile(cx) {")));
  let finishWrite;
  const write = new Promise((resolve) => { finishWrite = resolve; });
  const { saveFile } = runInNewContext(`({ ${method} })`, {
    countLines, isContentDirty, splitPathInfo,
    notify() {},
    writeTextFile: (path, text, expected) => {
      assert.equal(path, "/repo/file.js");
      assert.equal(text, "first edit");
      assert.equal(expected, "original");
      return write;
    },
  });
  let value = "first edit";
  let cached;
  let pending;
  const cx = { notify() {}, spawn(task) { pending = task(cx); } };
  const editor = {
    root: "/repo", file: "file.js", rawText: "original", code: { value: () => value },
    isReadonly: () => false,
    updateCachedTabState(patch) {
      cached = { dirty: this.dirty, preparedText: this.preparedText, ...patch };
    },
  };
  saveFile.call(editor, cx);
  value = "first edit\nsecond edit";
  finishWrite();
  await pending;
  assert.equal(editor.rawText, "first edit");
  assert.equal(editor.lineCount, 2);
  assert.equal(cached.dirty, true);
  assert.equal(cached.preparedText, value);
});

test("native indentation follows tabs or repeated space increases", async () => {
  const { detectIndentation } = await import("../mods/file-editor/editor-shortcuts.js");
  assert.deepEqual(detectIndentation("def f():\n    if ready:\n        return\n\n    done()"), { hard_tabs: false, tab_size: 4 });
  assert.deepEqual(detectIndentation("\uFEFFroot\r\n\tchild\r\n\t\tleaf"), { hard_tabs: true, tab_size: 4 });
  assert.deepEqual(detectIndentation("plain\n\n    \n"), { hard_tabs: false, tab_size: 2 });
});

test("join lines preserves the BOM, first indent and untouched CRLF", async () => {
  const { planLineEdit } = await import("../mods/file-editor/editor-shortcuts.js");
  const text = "\uFEFF  one \r\n    two\r\n   three\r\nfour";
  const end = text.indexOf("four");
  const edit = planLineEdit(text, { start: 1, end }, "join");
  assert.equal(text.slice(0, edit.range.start) + edit.text + text.slice(edit.range.end), "\uFEFF  one two three\r\nfour");
  assert.deepEqual(edit.selection, { start: 6, end: 6 });
  assert.equal(planLineEdit(text, { start: end, end }, "join"), null);
});

test("duplicate selection copies exact text and selects the copy", async () => {
  const { planLineEdit } = await import("../mods/file-editor/editor-shortcuts.js");
  assert.deepEqual(planLineEdit("x 🌱 y", { start: 2, end: 4 }, "duplicate-selection"), {
    range: { start: 4, end: 4 },
    text: "🌱",
    selection: { start: 4, end: 6 },
  });
  assert.deepEqual(planLineEdit("one\r\ntwo", { start: 6, end: 6 }, "duplicate-selection"), {
    range: { start: 8, end: 8 },
    text: "\r\ntwo",
    selection: { start: 11, end: 11 },
  });
});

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
