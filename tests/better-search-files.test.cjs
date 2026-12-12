const test = require("node:test");
const assert = require("node:assert/strict");

test("Better Search parses file:line:col queries, boosts open/recent files, matches multi-token paths, and formats grep rows", async () => {
  const M = await import("../mods/better-search/model.js");

  assert.deepEqual(M.parseFileQuery("mods/git/graph.js:140:8"), {
    query: "mods/git/graph.js",
    line: 140,
    column: 8,
  });
  assert.deepEqual(M.parseFileQuery("README.md#L42-L50"), {
    query: "README.md",
    line: 42,
    column: null,
  });
  assert.deepEqual(M.parseFileQuery("main.js"), {
    query: "main.js",
    line: null,
    column: null,
  });

  const files = [
    "package.json",
    "mods/git/graph.js",
    "mods/git/changes.js",
    "mods/better-search/main.js",
    "mods/file-editor/main.js",
  ];

  // Empty query in `/` mode puts open files first, then recent files, then git-modified files.
  const initial = M.fileRows(files, "", 10, {
    openFiles: new Set(["mods/git/changes.js"]),
    recentFiles: ["mods/file-editor/main.js"],
    gitMarks: { "mods/git/graph.js": "M" },
  });
  assert.equal(initial[0].path, "mods/git/changes.js");
  assert.equal(initial[0].detail, "open");
  assert.equal(initial[1].path, "mods/file-editor/main.js");
  assert.equal(initial[1].detail, "recent");
  assert.equal(initial[2].path, "mods/git/graph.js");
  assert.equal(initial[2].mark, "M");

  // Multi-token path search + `:line` coordinate extraction.
  const multi = M.fileRows(files, "git graph:250", 10);
  assert.equal(multi[0].path, "mods/git/graph.js");
  assert.equal(multi[0].line, 250);
  assert.ok(multi[0].hits.length > 0);

  // Live project text grep (`%` prefix).
  const grepped = M.search(
    {
      spaces: [],
      agents: [],
      machines: [],
      commands: [],
      grep: [{ path: "mods/git/changes.js", line: 88, column: 5, text: "  toggleAmend(cx) {" }],
    },
    "% toggleAmend"
  );
  assert.equal(grepped.length, 1);
  assert.equal(grepped[0].kind, "grep");
  assert.equal(grepped[0].title, "changes.js:88");
  assert.equal(grepped[0].line, 88);
});
