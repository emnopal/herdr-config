import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitValues, filterChangedFiles } from "../scm.js";
import { commandsFor, doneText, diffRows, splitDiffRows, filterCommits } from "../git.js";
import { executeAction } from "../execute.js";

// 1. Amend commit values, commands, and execution against a disposable repo.
const emptyGroups = { staged: [], changes: [], conflicts: [] };
assert.equal(commitValues(emptyGroups, "reword", { amend: true, hasHead: false }), null, "unborn repo cannot amend");
assert.deepEqual(commitValues(emptyGroups, "reword", { amend: true, hasHead: true }), {
  message: "reword",
  all: false,
  amend: true,
});
assert.deepEqual(
  commandsFor({ type: "commit" }, { message: "subject\n\nbody line", all: false, amend: true }),
  [["commit", "--amend", "-m", "subject\n\nbody line"]]
);
assert.equal(doneText({ type: "commit" }, { amend: true }), "Amended last commit");

const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@t",
};
const dir = mkdtempSync(join(tmpdir(), "git-amend-"));
execFileSync("git", ["init", "-q", "-b", "main", dir], { env });
const exec = async (p, args) => {
  const r = spawnSync(p, args, { cwd: dir, env, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
assert.equal(
  (await executeAction({ type: "commit" }, { message: "nope", all: false, amend: true }, { root: dir, head: null, current: "main" }, exec)).ok,
  false
);
writeFileSync(join(dir, "a.txt"), "one\n");
execFileSync("git", ["add", "a.txt"], { cwd: dir, env });
execFileSync("git", ["commit", "-qm", "initial"], { cwd: dir, env });
const head1 = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, env, encoding: "utf8" }).trim();
writeFileSync(join(dir, "a.txt"), "two\n");
const res = await executeAction(
  { type: "commit" },
  { message: "amended title\n\namended body", all: true, smart: true, amend: true },
  { root: dir, head: head1, current: "main" },
  exec
);
assert.equal(res.ok, true);
assert.equal(execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: dir, env, encoding: "utf8" }).trim(), "1");
assert.equal(
  execFileSync("git", ["log", "-1", "--format=%B"], { cwd: dir, env, encoding: "utf8" }).trim(),
  "amended title\n\namended body"
);

// 2. Changed-file and commit filtering.
const changed = [
  { path: "src/editor/main.ts", status: "M" },
  { path: "src/git/graph.js", status: "A" },
  { path: "README.md", status: "U" },
];
assert.equal(filterChangedFiles(changed, "git added").length, 1);
assert.equal(filterChangedFiles(changed, "untracked")[0].path, "README.md");

const commits = [
  { hash: "abcdef1234567890", subject: "Add split diff toggle", author: "Naufal", email: "n@x", refs: [{ name: "main" }] },
  { hash: "1111222233334444", subject: "Initial import", author: "Alice", email: "a@x", refs: [{ name: "v0.1.0" }] },
];
assert.equal(filterCommits(commits, "split main").length, 1);
assert.equal(filterCommits(commits, "v0.1.0")[0].hash, "1111222233334444");

// 3. Side-by-side split diff pairing preserves hunk headers and aligns +/- blocks.
const patch = [
  "diff --git a/f.js b/f.js",
  "--- a/f.js",
  "+++ b/f.js",
  "@@ -10,3 +10,4 @@",
  " keep",
  "-old1",
  "+new1",
  "+new2",
  " tail",
].join("\n");
const unified = diffRows(patch);
unified[0].hunk = 0;
const split = splitDiffRows(unified);
assert.equal(split[0].kind, "@");
assert.equal(split[0].hunk, 0);
assert.deepEqual(split[1], {
  kind: "pair",
  left: { kind: " ", number: 10, text: "keep" },
  right: { kind: " ", number: 10, text: "keep" },
  line: 10,
});
assert.equal(split[2].left.text, "old1");
assert.equal(split[2].right.text, "new1");
assert.equal(split[2].line, 11);
assert.equal(split[3].left, null);
assert.equal(split[3].right.text, "new2");
assert.equal(split[3].line, 12);
console.log("editor upgrades tests passed");
