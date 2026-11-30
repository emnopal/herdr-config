const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

test("space menu copies the target space's live path, with saved-folder fallback", () => {
  let space = { id: "target", folder: "/saved project", machine: "remote", tabs: [{ id: "target-tab" }] };
  let panes = [{ tab: "other-tab", cwd: "/wrong" }, { tab: "target-tab", cwd: "/live project/日本語" }];
  const copied = [];
  const closed = [];
  const env = {
    View: class {},
    spaces: () => [space],
    panes: () => panes,
    props: () => ({ tab: "space", target: { id: "target" }, overlay: "menu" }),
    shared: () => null,
    closeOverlay: (id) => closed.push(id),
    run: () => assert.fail("copy must not dispatch an app command"),
  };
  const source = fs.readFileSync("mods/my-menu/main.js", "utf8")
    .replace(/^import .*;$/gm, "")
    .replace("export default class Menu", "globalThis.Menu = class Menu");
  vm.runInNewContext(source, env);
  const menu = new env.Menu();
  const cx = { write_to_clipboard: (text) => copied.push(text) };
  for (const git of [null, "main", "linked"]) {
    menu.git = git;
    const index = vm.runInNewContext('items(props(), null).findIndex((it) => it[1] === "copy-path")', env);
    menu.choose(index, cx);
    assert.equal(copied.at(-1), "/live project/日本語");
    assert.equal(closed.at(-1), "menu");
  }
  panes = [];
  menu.choose(1, cx);
  assert.equal(copied.at(-1), "/saved project");
  space = { ...space, folder: "" };
  assert.equal(vm.runInNewContext('items(props(), null).some((it) => it[1] === "copy-path")', env), false);
  space = { id: "other" };
  assert.equal(vm.runInNewContext('items(props(), null).some((it) => it[1] === "copy-path")', env), false);
});
