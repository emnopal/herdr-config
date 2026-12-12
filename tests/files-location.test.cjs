const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const source = fs.readFileSync("mods/files-open-with/panel.js", "utf8");
const code = source.slice(source.indexOf("function location("), source.indexOf("const key ="));
test("viewer focus preserves the tree, terminal cd and space switches still follow", () => {
  let space = { id: "a", active: true, folder: "/original", tabs: [{ id: "terminal" }, { id: "viewer" }] };
  let focus = { pane: "file", tab: "viewer", space: "a" };
  let list = [{ pane: "shell", tab: "terminal", cwd: "/current" }, { pane: "file", tab: "viewer", mod: "files-open-with" }];
  const env = { spaces: () => [space], focused: () => focus, panes: () => list };
  vm.createContext(env); vm.runInContext(code, env);
  const previous = { space: "a", cwd: "/expanded", on: null };
  assert.equal(env.location(previous).cwd, "/expanded");
  assert.equal(env.location().cwd, "/current");
  focus = { pane: "shell", tab: "terminal", space: "a" };
  assert.equal(env.location(previous).cwd, "/current");
  space = { id: "b", active: true, machine: "remote", folder: "/remote", tabs: [{ id: "btab" }] };
  assert.equal(env.location(previous).cwd, "/remote");
  assert.equal(env.location(previous).on, "remote");
  focus = { pane: null, terminal: "remote/t1", cwd: "/block", space: "b" };
  assert.equal(env.location(previous).cwd, "/block");
});
test("Explorer badges preserve Git status, paths, and changed folder ancestry", async () => {
  const { parseExplorerGitStatus } = await import("../mods/file-editor/file-logic.js");
  const status = [
    " M outside.js", " M app/src/modified.js", "?? app/src/ untracked ",
    "A  app/added.js", "AM app/both.js", "AA app/conflict.js", " D app/src/deep/deleted.js",
    "R  app/renamed.js", "app/old.js", "T  app/type.js", "M  app/staged.js",
  ].join("\0") + "\0";
  const { marks, folders } = parseExplorerGitStatus(status, "app/", 9);
  assert.deepEqual(Object.fromEntries(Object.entries(marks).map(([path, badge]) => [path, badge.text])), {
    "src/modified.js": "M", "src/ untracked ": "U", "added.js": "A", "both.js": "M",
    "conflict.js": "!", "src/deep/deleted.js": "D", "renamed.js": "R",
    "type.js": "T", "staged.js": "M",
  });
  assert.equal(marks["both.js"].label, "Staged: Added · Working tree: Modified");
  assert.equal(marks["renamed.js"].label, "Staged: Renamed (from app/old.js)");
  assert.deepEqual([...folders].sort(), [["src", "conflict"], ["src/deep", "conflict"]]);
  const ignoredStatus = parseExplorerGitStatus(["!! app/node_modules/", "!! app/.env", "!! other/x"].join("\0"), "app/", 9);
  assert.deepEqual([...ignoredStatus.ignored].sort(), [".env", "node_modules"]);
  const { isGitIgnored } = await import("../mods/file-editor/file-logic.js");
  assert.equal(isGitIgnored(ignoredStatus.ignored, "node_modules/a/b.js"), true);
  assert.equal(isGitIgnored(ignoredStatus.ignored, "node_modules_x"), false);
});
