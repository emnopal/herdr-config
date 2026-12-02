const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

test("Better Files opens the editor with the file's machine and reuses a live local editor", () => {
  const calls = [];
  let tabs = [];
  let entries = {};
  const env = {
    spaces: () => [{ id: "space", active: true, tabs }],
    panes: () => [{ tab: "editor", mod: "file-editor" }],
    shared: () => entries,
    run: (name, args) => calls.push({ name, args }),
    baseName: (path) => path.slice(path.lastIndexOf("/") + 1),
    parentOf: (path) => path.slice(0, path.lastIndexOf("/")) || "/",
  };
  const source = fs.readFileSync("mods/better-files/actions/open.js", "utf8")
    .replace(/^import .*;$/gm, "").replace("export const openMethods", "globalThis.openMethods").replace(/^export /gm, "");
  vm.runInNewContext(source, env);
  const file = { path: "/repo with spaces/a.js", on: null };
  env.openMethods.editFile(file);
  assert.equal(calls[0].name, "tab.new");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].args.props)), {
    folder: "/repo with spaces", file: "a.js", on: null, viewMode: "code",
  });
  entries[file.path] = { tabId: "editor" };
  tabs = [{ id: "editor" }];
  env.openMethods.editFile(file);
  assert.equal(calls.at(-1).name, "tab.select");
  env.openMethods.editFile({ ...file, on: "remote" });
  assert.equal(calls.at(-1).name, "tab.new");
  assert.equal(calls.at(-1).args.props.on, "remote");
  tabs = [];
  env.openMethods.editFile(file);
  assert.equal(calls.at(-1).name, "tab.new");

  const opened = [];
  const browser = {
    editOnOpen: true,
    editFile: (file) => opened.push(["edit", file]),
    openFile: (file) => opened.push(["preview", file]),
  };
  const remote = { ...file, on: "remote" };
  env.openMethods.openFromTree.call(browser, file);
  env.openMethods.openFromTree.call(browser, remote);
  browser.editOnOpen = false;
  env.openMethods.openFromTree.call(browser, file);
  assert.deepEqual(opened, [["edit", file], ["preview", remote], ["preview", file]]);
});
