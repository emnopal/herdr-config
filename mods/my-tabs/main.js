import { View, div, svg, image } from "gpui-kit";
import { Button, h_flex } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, shared, setShared, layout, settings, exec, focused, nextCommand, props } from "herdr";

const writeShared = (k, v) => { if (typeof setShared === "function") setShared(k, v); };

const EXT_ICONS = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "react",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "react_ts",
  json: "json", jsonc: "json", md: "markdown", mdx: "mdx", markdown: "markdown",
  py: "python", rs: "rust", go: "go", rb: "ruby", php: "php", java: "java",
  kt: "kotlin", swift: "swift", c: "c", h: "h", cpp: "cpp", cc: "cpp", hpp: "hpp",
  cs: "csharp", css: "css", scss: "sass", sass: "sass", less: "less", html: "html",
  htm: "html", xml: "xml", svg: "svg", yml: "yaml", yaml: "yaml", toml: "toml",
  sh: "console", bash: "console", zsh: "console", fish: "console", ps1: "powershell",
  sql: "database", lua: "lua", zig: "zig", vue: "vue", svelte: "svelte",
  csv: "table", tsv: "table", xlsx: "table", xlsm: "table", pdf: "pdf",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image",
  lock: "lock", log: "log", zip: "zip", gz: "zip", tar: "zip",
};

function editorIconFor(fileName) {
  const base = String(fileName ?? "").split("/").pop()?.toLowerCase() ?? "";
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "mods/file-editor/icons/docker.svg";
  if (base === "makefile" || base === "gnumakefile") return "mods/file-editor/icons/makefile.svg";
  if (base === "go.mod" || base === "go.sum") return "mods/file-editor/icons/go-mod.svg";
  if (base === ".gitignore" || base === ".gitattributes") return "mods/file-editor/icons/git.svg";
  const dot = base.lastIndexOf(".");
  const ext = dot >= 0 ? base.slice(dot + 1) : "";
  return `mods/file-editor/icons/${EXT_ICONS[ext] ?? "document"}.svg`;
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function findEditorEntry(tabId, tabName) {
  const map = shared("file-editor.openTabs") ?? {};
  for (const [key, entry] of Object.entries(map)) {
    if (entry?.tabId === tabId) return [key, entry];
  }
  for (const [key, entry] of Object.entries(map)) {
    if (!entry?.tabId && entry?.tabName === tabName) return [key, entry];
  }
  return [null, null];
}

// Whether a space is a linked git worktree (as the menu mod tells), from its first terminal's folder.
async function isWorktree(s) {
  const tabs = new Set(s.tabs.map((c) => c.id));
  const cwd = panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on: s.machine });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on: s.machine });
  return top.code === 0 && common.code === 0 && common.stdout.trim() !== `${top.stdout.trim()}/.git`;
}

// Closing the last tab of a worktree space removes the worktree instead (the dialog checks first).
// Clean editor and diff tabs close immediately on Cmd+W; dirty editor tabs confirm before discarding edits.
function closeTab(id, cx, ask = false) {
  const tab = id || focused()?.tab, s = spaces().find((x) => x.tabs.some((c) => c.id === tab));
  const tabObj = s?.tabs.find((c) => c.id === tab);
  const tabPanes = panes().filter((p) => p.tab === tab);
  const hasTerminal = tabPanes.some((p) => Boolean(p.terminal) && !p.mod);
  const [fileKey] = findEditorEntry(tab, tabObj?.name);
  const dirtySet = new Set(shared("file-editor.dirtyFiles") ?? []);
  if (fileKey && dirtySet.has(fileKey)) {
    return openOverlay({ mod: "confirm", kind: "dialog", width: 410, height: 170, props: {
      title: `Close “${tabObj?.name ?? "file"}” without saving?`,
      detail: "Unsaved edits in this file will be discarded.",
      command: { name: "tab.close", args: { id: tab } },
    } });
  }
  if (s && s.tabs.length > 1 && !hasTerminal && tabPanes.length > 0) {
    return run("tab.close", { id: tab });
  }
  if (s && s.tabs.length > 1 && ask) {
    const name = tabObj?.name;
    return openOverlay({ mod: "confirm", kind: "dialog", width: 400, height: 170, props: {
      title: `Close tab “${name}”?`,
      detail: "Its terminals end, including any agents running in it.",
      command: { name: "tab.close", args: { id: tab } },
    } });
  }
  if (!s || s.tabs.length > 1) return run("tab.close", { id: tab });
  cx.spawn(async () => {
    const linked = await isWorktree(s).catch(() => false);
    if (linked) openOverlay({ mod: "my-worktree", kind: "dialog", width: 460, height: 350, props: { space: s.id, action: "remove" } });
    else run("tab.close", { id: tab });
  });
}

// The last pane of a tab closes the tab, so it goes through closeTab's worktree check.
function closePane(id, cx, ask = false) {
  const pane = id || focused()?.pane, p = panes().find((x) => x.pane === pane);
  if (!p || panes().filter((x) => x.tab === p.tab).length > 1) return run("pane.close", pane ? { pane } : {});
  closeTab(p.tab, cx, ask);
}

// Collapsing hides the whole sidebar; this button lives in the tab bar so it stays visible.
function railToHidden(sidebar) {
  if (!sidebar || sidebar.hidden || (sidebar.size?.px ?? Infinity) >= 160) return;
  const width = shared("sidebar.width");
  run("layout.resize", { id: "sidebar", px: width >= 160 ? width : 268 });
  run("layout.hide", { id: "sidebar" });
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.hoveredTab = null;
    this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "close-tab" || c.startsWith("close-tab:")) closeTab(c.slice("close-tab:".length), cx, c === "close-tab");
        else if (c === "close-pane" || c.startsWith("close-pane:")) closePane(c.slice("close-pane:".length), cx, c === "close-pane");
        else if (c === "quick-open") this.openQuickFiles();
        else if (c.startsWith("panel:")) this.activatePanel(c.slice("panel:".length), true);
        else if (c === "split-right") this.splitActiveRight();
      }
    });
  }

  openQuickFiles() {
    writeShared("better-search.mode", { prefix: "/", at: Date.now() });
    run("mod.open", { name: "better-search" });
  }

  openInsights() {
    const active = spaces().find((s) => s.active);
    const tabIds = new Set(active?.tabs?.map((t) => t.id) ?? []);
    const open = panes().find((p) => p.mod === "insights" && tabIds.has(p.tab));
    if (open) {
      const zoomed = panes().find((p) => p.tab === open.tab && p.zoomed);
      if (zoomed && zoomed.pane !== open.pane) run("pane.zoom", { pane: zoomed.pane });
      return run("pane.focus", { pane: open.pane });
    }
    const existing = active?.tabs?.find((t) => t.name === "Insights");
    if (existing) return run("tab.select", { id: existing.id });
    run("tab.new", { name: "Insights", mod: "insights" });
  }

  openApiClient() {
    const space = spaces().find((s) => s.active);
    const tabIds = new Set(space?.tabs?.map((t) => t.id) ?? []);
    const open = panes().find((p) => p.mod === "api-client" && tabIds.has(p.tab));
    if (open) return run("pane.focus", { pane: open.pane });
    const existing = space?.tabs?.find((t) => t.name === "API Client");
    if (existing) return run("tab.select", { id: existing.id });
    run("tab.new", { name: "API Client", mod: "api-client", props: { folder: focused()?.cwd || space?.folder, on: space?.machine } });
  }

  splitActiveRight() {
    const f = focused(), space = spaces().find((s) => s.active);
    const activeTab = space?.tabs?.find((t) => t.active);
    const paneObj = f?.pane ? panes().find((p) => p.pane === f.pane) : panes().find((p) => p.tab === activeTab?.id);
    if (paneObj?.mod === "file-editor") {
      const [, entry] = findEditorEntry(paneObj.tab, activeTab?.name);
      if (entry?.file) {
        return run("pane.split", { direction: "right", pane: paneObj.pane, mod: "file-editor", props: { folder: entry.root, file: entry.file } });
      }
    }
    run("pane.split", { direction: "right", ...(paneObj?.pane ? { pane: paneObj.pane } : {}) });
  }

  activatePanel(id, fromKey = false) {
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    if (!panel || !body?.children?.some((c) => c.id === id)) return;
    const on = !panel.hidden && body?.active === id;
    if (on && (!fromKey || id !== "project-search")) {
      run("layout.hide", { id: "panel" });
      return;
    }
    run("layout.select", { stack: "panel-body", child: id });
    if (panel.hidden) run("layout.show", { id: "panel" });
    if (id === "project-search") writeShared("file-editor.focusSearch", { at: Date.now() });
    else if (id === "files" && fromKey) writeShared("file-editor.focusExplorer", { at: Date.now() });
    else if (id === "git-controls" && fromKey) writeShared("crew.panel-focus", { mod: "git", at: Date.now() });
  }

  // The side panel is remembered per space: switching shows that space's choice, and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    const disabled = (id) => props()?.gitControlsOnly && (id === "changes" || id === "graph");
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const fallback = props()?.editorMode ? "files" : null;
        const stored = space.id in this.panels ? this.panels[space.id] : fallback;
        const target = disabled(stored) ? "git-controls" : stored;
        const want = enabled.includes(target) ? target : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (disabled(now) && enabled.includes("git-controls")) {
      this.pending = { want: "git-controls", until: Date.now() + 1000 };
      run("layout.select", { stack: "panel-body", child: "git-controls" });
      return;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const dirtySet = new Set(shared("file-editor.dirtyFiles") ?? []);
    const openTabs = shared("file-editor.openTabs") ?? {};
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const tabPanes = panes().filter(p => p.tab === c.id);
      const editorPane = tabPanes.find(p => p.mod === "file-editor");
      const diffPane = tabPanes.find(p => p.mod === "git" || p.mod === "git-graph" || p.mod === "better-changes");
      const [fileKey, entry] = editorPane ? findEditorEntry(c.id, c.name) : [null, null];
      const isPreview = Boolean(editorPane && entry?.preview && tabPanes.length === 1);
      const isDirty = Boolean(fileKey && dirtySet.has(fileKey));
      const program = tabPanes.find(p => p.program?.agent)?.program ?? tabPanes.find(p => !p.mod)?.program ?? tabPanes[0]?.program;
      const name = /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name;
      const hovered = this.hoveredTab === c.id;
      const tabIcon = editorPane
        ? image(editorIconFor(entry?.file || name)).size(14).flex_none()
        : diffPane
          ? svg("mods/git/icons/diff.svg").size(13).flex_none().text_color(t.muted)
          : program?.icon
            ? (program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))
            : null;
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().cursor_pointer().text_size(12.8)
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_hover((on, cx) => { this.hoveredTab = on ? c.id : (this.hoveredTab === c.id ? null : this.hoveredTab); cx.notify(); })
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.pressed = i;
          if (e.click_count === 2) {
            if (isPreview && fileKey) writeShared("file-editor.openTabs", { ...openTabs, [fileKey]: { ...entry, preview: false } });
            else run("tab.rename", { id: c.id });
          }
        })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "my-menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(tabIcon), el => el.child(tabIcon))
        .child(div().max_w(170).truncate().when(isPreview, d => d.italic().text_color(c.active ? t.muted : t.dim)).child(c.zoomed ? `${name} Z` : name))
        .when(isDirty, el => el.child(div().id(`dirty-${c.id}`).size(7).flex_none().rounded(4).bg(t.accent).tooltip("Unsaved changes")))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active || hovered, el => el.child(div().id(`close-${c.id}`).p(2).rounded(4).cursor_pointer().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); closeTab(c.id, cx); }).child(svg("mods/pane/close.svg").size(11))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    railToHidden(sidebar);
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const editorMode = Boolean(props()?.editorMode);
    const enabled = [
      "files",
      "project-search",
      ...(props()?.gitControlsOnly ? [] : ["changes", ...(props()?.gitGraph ? ["graph"] : [])]),
      ...(props()?.betterPanels ? ["pull-requests", "linear-issues", "git-controls"] : []),
    ].filter(id => body?.children?.some(c => c.id === id));
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon, tip) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .cursor_pointer().tooltip(tip || (on ? `Hide ${label}` : `Show ${label}`)).accessibility_label(label)
        .hover(s => s.bg(on ? t.selected : t.hover)).on_mouse_down("left", stop)
        .on_click(() => this.activatePanel(id, false))
        .child(svg(icon).size(14).text_color(on ? t.accent : t.muted)).child(label);
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      .when(Boolean(sidebar), el => el.child(button("sidebar-toggle", svg("mods/workspace-chrome/sidebar.svg").size(15), () => run("layout.toggle", { id: "sidebar" }))
        .tooltip(sidebar.hidden ? "Show sidebar" : "Hide sidebar").accessibility_label("Toggle left sidebar")))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "my-new-menu", kind: "popup", width: 250, height: 543 })).tooltip("New tab (⌘T)").accessibility_label("New tab"))
      .when(editorMode || Boolean(props()?.workspaceTools), el => el
        .child(button("tab-insights", svg("mods/insights/insights.svg").size(14), () => this.openInsights())
          .tooltip("Insights").accessibility_label("Insights"))
        .child(button("tab-api-client", svg("mods/sidebar-nav/api.svg").size(14), () => this.openApiClient())
          .tooltip("API Client").accessibility_label("API Client")))
      .when(!props()?.hidePanelTools, el => el.child(h_flex().id("panel-tools").h(30).p(2).gap(2).flex_none().items_center().rounded(7)
        .border(1).border_color(t.border)
        .when(enabled.includes("files"), p => p.child(panelButton("files", "Files", "mods/files/file.svg", editorMode ? "Explorer (⌘⇧E)" : null)))
        .when(enabled.includes("project-search"), p => p.child(panelButton("project-search", "Search", "mods/file-editor/search.svg", "Search in project (⌘⇧F)")))
        .when(enabled.includes("changes"), p => p.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
        .when(enabled.includes("graph"), p => p.child(panelButton("graph", "Git Graph", "mods/sidebar-git-graph/icons/graph.svg")))
        .when(enabled.includes("git-controls"), p => p.child(panelButton("git-controls", editorMode ? "Git" : "Git Controls", "mods/git/icons/graph.svg", editorMode ? "Git Controls (⌃⇧G)" : null)))))
      .when(Boolean(props()?.betterPanels), el => el.child(button("better-search", svg("mods/my-tabs/search.svg").size(14), () => editorMode ? this.openQuickFiles() : run("mod.open", { name: "better-search" }))
        .tooltip(editorMode ? "Quick Open files (⌘P) · Everything (⌘⌥P)" : "Search tabs, agents, files and commands (⌘⌥P)").accessibility_label("Quick Open")))
      .when(editorMode, el => el.child(Button.new("command-palette")
        .size(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
        .tooltip("Command palette").accessibility_label("Command palette")
        .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .active(s => s.bg(t.selected)).focus(s => s.border_1().border_color(t.accent))
        .on_mouse_down("left", stop).on_click(() => run("app.palette"))
        .child(svg("mods/my-tabs/command.svg").size(14))))
      .when(!props()?.hideExcalidraw, el => el.child(h_flex().id("excalidraw").h(26).px(8).gap(5).flex_none().items_center().rounded(6).text_size(12).text_color(t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Open a drawing (⌘⇧E)").on_mouse_down("left", stop)
        .on_click(() => run("mod.open", { name: "excalidraw" }))
        .child(svg("mods/excalidraw/icons/freedraw.svg").size(14)).child("Excalidraw")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/my-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/my-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/my-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
