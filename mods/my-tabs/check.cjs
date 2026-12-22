// node mods/my-tabs/check.cjs: the tab bar's sidebar button, and a rail turning into a hide.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function element() {
  const node = { items: [], handlers: {}, style: {} };
  const proxy = new Proxy(node, { get(target, key) {
    if (key in target) return target[key];
    return (...args) => {
      if (key === "when") { if (args[0]) args[1](proxy); }
      else if (key === "child" || key === "trigger" || key === "content") node.items.push(args[0]);
      else if (key === "children") node.items.push(...args[0]);
      else if (key.startsWith("on_")) { if (args.length > 1 && typeof args[0] === "string") node.handlers[`${key}:${args[0]}`] = args.at(-1); node.handlers[key] ??= args.at(-1); }
      else if (key === "id") node.key = args[0];
      else node.style[key] = args[0];
      return proxy;
    };
  } });
  return proxy;
}
const find = (node, id) => !node || typeof node !== "object" ? null : node.key === id ? node : node.items.map(c => find(c, id)).find(Boolean) ?? null;

const state = {}, calls = [];
let sidebar;
let hideExcalidraw = false;
let gitGraph = false;
let betterPanels = false;
let gitControlsOnly = false;
let editorMode = false;
let spaceList = [];
let paneList = [];
const overlays = [];
const env = {
  props: () => ({ hideExcalidraw, gitGraph, betterPanels, gitControlsOnly, editorMode }),
  View: class {}, div: element, v_flex: element, h_flex: element, svg: element, image: element,
  Button: { new: (id) => element().id(id) },
  theme: () => new Proxy({}, { get: () => "#000" }), settings: () => ({ zoom: 1 }), window: () => ({ platform: "macos" }),
  layout: () => ({ id: "root", children: [sidebar, { id: "panel", hidden: true, children: [{ id: "panel-body", children: [{ id: "files" }, { id: "project-search" }, { id: "changes" }, { id: "graph" }, { id: "pull-requests" }, { id: "linear-issues" }, { id: "git-controls" }] }] }] }), shared: (k) => state[k],
  setShared: (k, v) => { state[k] = v; },
  run: (name, args) => calls.push([name, JSON.parse(JSON.stringify(args ?? {}))]), spaces: () => spaceList, panes: () => paneList, focused: () => null,
  openOverlay(spec) { overlays.push(spec); }, exec() {}, nextCommand: () => new Promise(() => {}),
  localStorage: { getItem: () => null, setItem() {} },
};
const source = fs.readFileSync(path.join(__dirname, "main.js"), "utf8")
  .replace(/^import .*;\r?\n/gm, "").replace("export default class", "globalThis.Mod = class");
const context = vm.createContext(env);
vm.runInContext(source, context);
const tabs = new context.Mod();
tabs.init({}, { spawn() {} });

// Shown at full width: the button hides it, and says so.
sidebar = { id: "sidebar", size: { px: 268 } };
let button = find(tabs.render(), "sidebar-toggle");
assert.equal(button.style.tooltip, "Hide sidebar");
button.handlers.on_click();
assert.deepEqual(calls, [["layout.toggle", { id: "sidebar" }]]);

// Hidden: the button is still there, to show it again.
calls.length = 0;
sidebar = { id: "sidebar", hidden: true, size: { px: 268 } };
assert.equal(find(tabs.render(), "sidebar-toggle").style.tooltip, "Show sidebar");
assert.deepEqual(calls, [], "hidden is left alone");

// Herdr's brand button made a rail: hidden instead, back at the width it saved.
state["sidebar.width"] = 300;
sidebar = { id: "sidebar", size: { px: 76 } };
tabs.render();
assert.deepEqual(calls, [["layout.resize", { id: "sidebar", px: 300 }], ["layout.hide", { id: "sidebar" }]]);

// An old saved rail with no width to go back to: the layout's default.
calls.length = 0;
delete state["sidebar.width"];
tabs.render();
assert.equal(calls[0][1].px, 268);

sidebar = { id: "sidebar", size: { px: 268 } };
assert.ok(find(tabs.render(), "excalidraw"));
hideExcalidraw = true;
assert.equal(find(tabs.render(), "excalidraw"), null);
gitGraph = true;
calls.length = 0;
find(tabs.render(), "panel-graph").handlers.on_click();
assert.deepEqual(calls, [["layout.select", { stack: "panel-body", child: "graph" }], ["layout.show", { id: "panel" }]]);
assert.equal(find(tabs.render(), "detailed-git-graph"), null);
betterPanels = true;
for (const child of ["git-controls"]) {
  calls.length = 0;
  find(tabs.render(), `panel-${child}`).handlers.on_click();
  assert.deepEqual(calls, [["layout.select", { stack: "panel-body", child }], ["layout.show", { id: "panel" }]]);
}
calls.length = 0;
find(tabs.render(), "better-search").handlers.on_click();
assert.deepEqual(calls, [["mod.open", { name: "better-search" }]]);
assert.equal(find(tabs.render(), "command-palette"), null);
editorMode = true;
calls.length = 0;
find(tabs.render(), "command-palette").handlers.on_click();
assert.deepEqual(calls, [["app.palette", {}]]);
editorMode = false;
assert.equal(find(tabs.render(), "panel-pull-requests"), null);
assert.equal(find(tabs.render(), "panel-linear-issues"), null);
gitControlsOnly = true;
assert.equal(find(tabs.render(), "panel-changes"), null);
assert.equal(find(tabs.render(), "panel-graph"), null);
assert.ok(find(tabs.render(), "panel-git-controls"));
calls.length = 0;
tabs.syncPanel({ id: "repo" }, { hidden: false }, { active: "changes" }, ["files", "git-controls"]);
assert.deepEqual(calls, [["layout.select", { stack: "panel-body", child: "git-controls" }]]);
env.props = () => ({ gitTools: true, issuesPanel: true });
const navigationSource = fs.readFileSync(path.join(__dirname, "../sidebar-nav/main.js"), "utf8")
  .replace(/^import .*;\r?\n/gm, "").replace("export default class", "globalThis.Navigation = class");
vm.runInContext(navigationSource, context);
const navigation = new context.Navigation(); navigation.init();
calls.length = 0;
find(navigation.render(), "nav-git-graph").handlers.on_click();
assert.equal(calls[0][0], "tab.new");
assert.equal(calls[0][1].mod, "git-graph");
assert.equal(calls[0][1].name, "Detailed Git Graph");
state["workspace.panels"] = [];
assert.ok(find(tabs.render(), "panel-files"));
assert.ok(find(tabs.render(), "panel-changes"));
state["workspace.panels"] = ["graph"];
assert.ok(find(tabs.render(), "panel-files"));
assert.ok(find(tabs.render(), "panel-changes"));

// Editor mode: Search button, preview promotion, and clean-tab close (no redundant Terminal button).
env.props = () => ({ hideExcalidraw, gitGraph, betterPanels, gitControlsOnly, editorMode });
editorMode = true;
spaceList = [{ id: "sp1", active: true, folder: "/repo", tabs: [{ id: "t1", name: "main.ts", active: true }, { id: "t2", name: "Terminal", active: false }] }];
paneList = [{ pane: "p1", tab: "t1", mod: "file-editor" }, { pane: "p2", tab: "t2", terminal: "term2" }];
state["file-editor.openTabs"] = { "/repo/main.ts": { root: "/repo", file: "main.ts", tabId: "t1", tabName: "main.ts", preview: true } };
assert.ok(find(tabs.render(), "panel-project-search"));
assert.equal(find(tabs.render(), "drawer-terminal"), null);
calls.length = 0;
find(tabs.render(), "tab-t1").handlers.on_mouse_down({ click_count: 2 }, { stop_propagation() {} });
assert.equal(state["file-editor.openTabs"]["/repo/main.ts"].preview, false, "double-click promotes preview tab");
assert.equal(calls.length, 0, "preview double-click does not open rename prompt");

// Clean editor tab closes immediately without confirmation dialog; dirty editor tab asks first.
calls.length = 0;
overlays.length = 0;
find(tabs.render(), "close-t1").handlers.on_click({}, { stop_propagation() {} });
assert.deepEqual(calls, [["tab.close", { id: "t1" }]]);
assert.equal(overlays.length, 0);

state["file-editor.dirtyFiles"] = ["/repo/main.ts"];
calls.length = 0;
find(tabs.render(), "close-t1").handlers.on_click({}, { stop_propagation() {} });
assert.equal(calls.length, 0);
assert.equal(overlays.length, 1);
delete state["file-editor.dirtyFiles"];

// Orca Code hides top-bar panel pills when panel-rail owns them, and places Insights and API Client beside +.
let hidePanelTools = true;
env.props = () => ({ hideExcalidraw, gitGraph, betterPanels, gitControlsOnly, editorMode, hidePanelTools });
assert.equal(find(tabs.render(), "panel-tools"), null, "hidePanelTools removes top-bar panel pill group");
assert.ok(find(tabs.render(), "better-search"), "Quick Open button stays in tab bar");
calls.length = 0;
find(tabs.render(), "tab-insights").handlers.on_click();
assert.deepEqual(calls, [["tab.new", { name: "Insights", mod: "insights" }]]);
calls.length = 0;
find(tabs.render(), "tab-api-client").handlers.on_click();
assert.deepEqual(calls, [["tab.new", { name: "API Client", mod: "api-client", props: { folder: "/repo" } }]]);

// Far-right PanelRail: Files, Search, Git, Pull Requests, Issues + bottom collapse toggle + badges + keyboard.
let panelState = {
  id: "panel",
  hidden: false,
  children: [{
    id: "panel-body",
    active: "files",
    children: [
      { id: "files" },
      { id: "project-search" },
      { id: "git-controls" },
      { id: "changes" },
      { id: "pull-requests" },
      { id: "linear-issues" },
    ],
  }],
};
let agentsState = { id: "agents", hidden: true };
let agentSummary = { count: 1, blocked: 0 };
let updateReady = false;
env.layout = () => ({ id: "root", children: [sidebar, agentsState, panelState] });
env.props = () => ({ view: "panel-rail", target: "panel" });
env.updates = () => ({ app: { ready: updateReady } });
const findNodeSrc = fs.readFileSync(path.join(__dirname, "../orca-sidebar/views/find-node.js"), "utf8")
  .replace(/^export /gm, "");
const railSrc = fs.readFileSync(path.join(__dirname, "../orca-sidebar/views/panel-rail.js"), "utf8")
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export class PanelRail", "globalThis.PanelRail = class PanelRail");
const cardsSrc = fs.readFileSync(path.join(__dirname, "../orca-sidebar/views/rail-cards.js"), "utf8")
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export class RailCards", "globalThis.RailCards = class RailCards");
const railContext = vm.createContext({
  ...env,
  Popover: { new: (id) => element().id(id) },
  checking: () => true,
  hc: async () => ({ code: 0, stdout: '{"machines":[]}' }),
  home: () => "/Users/m",
  readTextFile: async () => "",
  terminals: () => [],
  RANK: { blocked: 4, done: 3, working: 2, idle: 1 },
  duration: () => "2m",
  icon: () => null,
  stepSpace() {},
  stepAgent() {},
  readAgents: () => ({ all: [], status: new Map(), paneOf: new Map(), bySpace: new Map([["sp1", [{ pane: "p2", status: "blocked", address: "t2", space_name: "herdr-config" }]]]) }),
  tally: () => agentSummary,
  subTree: () => [],
  allSpaceIds: () => ["sp1"],
  kidStatus: () => "idle",
});
vm.runInContext(findNodeSrc, railContext);
vm.runInContext(cardsSrc, railContext);
vm.runInContext(railSrc, railContext);

const focusedHandles = { current: null };
const rail = new railContext.PanelRail();
rail.init({}, {
  spawn() {},
  focus_handle() {
    const h = {
      focus() { focusedHandles.current = h; },
      is_focused() { return focusedHandles.current === h; },
    };
    return h;
  },
});

state["file-editor.dirtyFiles"] = ["/repo/main.ts"];
state["orca-sidebar.space-badges"] = { sp1: { changes: 4, prs: 2, issues: 0 } };
let railTree = rail.render();
assert.ok(find(railTree, "rail-files"));
assert.ok(find(railTree, "rail-project-search"));
assert.ok(find(railTree, "rail-git-controls"));
assert.equal(find(railTree, "rail-changes"), null, "changes omitted when git-controls exists");
assert.ok(find(railTree, "rail-pull-requests"));
assert.ok(find(railTree, "rail-linear-issues"));
assert.ok(find(railTree, "rail-panel-collapse"));

// Live counts render only when > 0.
assert.equal(find(railTree, "rail-badge-files").items[0], "1");
assert.equal(find(railTree, "rail-badge-git-controls").items[0], "4");
assert.equal(find(railTree, "rail-badge-pull-requests").items[0], "2");
assert.equal(find(railTree, "rail-badge-linear-issues"), null);

// Clicking active destination collapses panel; clicking another destination selects and opens it.
calls.length = 0;
find(railTree, "rail-files").handlers.on_click({}, { stop_propagation() {} });
assert.deepEqual(calls, [["layout.hide", { id: "panel" }]]);

panelState.hidden = true;
calls.length = 0;
find(rail.render(), "rail-project-search").handlers.on_click({}, { stop_propagation() {} });
assert.deepEqual(calls, [
  ["layout.select", { stack: "panel-body", child: "project-search" }],
  ["layout.show", { id: "panel" }],
]);
assert.ok(state["file-editor.focusSearch"]?.at > 0);

// Keyboard navigation: ArrowDown moves focus, Enter activates, Escape hides open panel.
panelState.hidden = false;
panelState.children[0].active = "files";
railTree = rail.render();
find(railTree, "rail-files").handlers.on_key_down({ key: "ArrowDown" }, { stop_propagation() {} });
assert.equal(rail.focusHandles["project-search"].is_focused(), true);
calls.length = 0;
find(rail.render(), "rail-pull-requests").handlers.on_key_down({ key: "Enter" }, { stop_propagation() {} });
assert.deepEqual(calls, [["layout.select", { stack: "panel-body", child: "pull-requests" }]]);
calls.length = 0;
find(rail.render(), "rail-pull-requests").handlers.on_key_down({ key: "Escape" }, { stop_propagation() {} });
assert.deepEqual(calls, [["layout.hide", { id: "panel" }]]);

// Only one rail popover is open at a time. The full view opens from inside it.
for (const [id, action, mod] of [
  ["automations", "hc-auto-new", "automations"],
  ["agents-toggle", "hc-agents-open", "orca-sidebar"],
  ["machine-add", "hc-mach-custom", "machine-add"],
]) {
  const popover = () => find(rail.render(), `rail-card-${id}`);
  assert.equal(popover().style.open, false);
  assert.equal(popover().style.anchor, "right_center");
  popover().handlers.on_open_change(true, { notify() {} });
  assert.equal(popover().style.open, true);
  overlays.length = 0;
  find(popover(), action).handlers.on_click({}, { stop_propagation() {} });
  assert.equal(popover().style.open, false);
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].mod, mod);
  assert.equal(overlays[0].kind, "popup");
}
assert.equal(find(rail.render(), "rail-badge-agents-toggle").items[0], "1");

agentSummary = { count: 2, blocked: 1 };
calls.length = 0;
find(rail.render(), "rail-badge-agents-toggle").handlers.on_click({}, { stop_propagation() {} });
assert.deepEqual(calls, [["pane.focus", { pane: "p2" }]]);

calls.length = 0;
find(rail.render(), "rail-mod-settings").handlers.on_click({}, { stop_propagation() {} });
assert.deepEqual(calls, [["mod.open", { name: "better-config" }]]);

assert.equal(find(rail.render(), "rail-dot-settings"), null);
updateReady = true;
assert.ok(find(rail.render(), "rail-dot-settings"));
calls.length = 0;
find(rail.render(), "rail-settings").handlers.on_click({}, { stop_propagation() {} });
assert.deepEqual(calls, [["app.settings", {}]]);

// Bottom collapse button toggles panel container while preserving active stack child.
calls.length = 0;
find(rail.render(), "rail-panel-collapse").handlers.on_click({}, { stop_propagation() {} });
assert.deepEqual(calls, [["layout.toggle", { id: "panel" }]]);

// readCheckout counts modified, untracked, and conflicted porcelain-v2 lines without counting headers.
const checkoutsSrc = fs.readFileSync(path.join(__dirname, "../orca-sidebar/git/checkouts.js"), "utf8")
  .replace(/^import .*;\r?\n/gm, "")
  .replace(/^export /gm, "");
const checkoutCtx = vm.createContext({
  exec: async (_bin, args) => {
    if (args.includes("status")) {
      return {
        code: 0,
        stdout: [
          "# branch.oid abcdef",
          "# branch.head main",
          "# branch.ab +1 -0",
          "1 .M N... 100644 100644 100644 aaa bbb src/a.js",
          "2 R. N... 100644 100644 100644 aaa bbb R100 src/b.js\tsrc/old.js",
          "u UU N... 100644 100644 100644 100644 aaa bbb ccc src/c.js",
          "? src/new.js",
          "",
        ].join("\n"),
      };
    }
    if (args.includes("--show-toplevel")) return { code: 0, stdout: "/repo\n" };
    return { code: 0, stdout: "/repo/.git\n" };
  },
});
vm.runInContext(checkoutsSrc + "\nglobalThis.readCheckout = readCheckout;", checkoutCtx);
checkoutCtx.readCheckout("/repo", null).then((info) => {
  assert.equal(info.branch, "main");
  assert.equal(info.changes, 4);
  console.log("my-tabs and sidebar navigation: ok");
});
