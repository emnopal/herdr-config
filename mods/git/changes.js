// The panel's top half, VS Code's Source Control: the multiline commit box (with Amend, Stash
// pill, and changed-file filter) and the Staged Changes / Changes groups, plus the header's sync
// button and its menu.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { notify, openOverlay, readTextFile } from "herdr";
import { exec } from "./kit.js";
import { READ, menuHeight, hasConflictMarkers } from "./git.js";
import { syncPlan, commitValues, parseAheadBehind, filterChangedFiles } from "./scm.js";
import { perform, openDialog, openFileInEditor } from "./act.js";
import { icon } from "./menu.js";
import * as K from "./kit.js";
import { MAX_ROWS, discardOf } from "./cursor.js";

const STASHES = 10;
const STATUS_WORD = { M: "modified", A: "added", D: "deleted", U: "untracked", R: "renamed", "!": "conflicted" };
export const statusColor = (t, s) => ({ A: t.ansi2, U: t.ansi2, D: t.ansi1, "!": t.ansi1 })[s] ?? t.ansi3;
const item = (label, glyph, action) => ({ label, icon: glyph, action });

export function buildTree(files) {
  const root = { name: "", path: "", isDir: true, children: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let curr = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      const dirPath = parts.slice(0, i + 1).join("/");
      if (!curr.children.has(part)) {
        curr.children.set(part, { name: part, path: dirPath, isDir: true, children: new Map(), files: [] });
      }
      curr = curr.children.get(part);
      curr.files.push(f);
    }
    const fileName = parts[parts.length - 1];
    curr.children.set(fileName, { name: fileName, path: f.path, isDir: false, file: f });
  }
  return root;
}

export function compactTree(node) {
  for (const [key, child] of node.children) {
    if (child.isDir) {
      compactTree(child);
      if (child.children.size === 1) {
        const only = child.children.values().next().value;
        if (only.isDir) {
          node.children.delete(key);
          only.name = `${child.name}/${only.name}`;
          node.children.set(only.name, only);
        }
      }
    }
  }
}

export function flattenTree(node, group, collapsedFolders, depth = 0) {
  const rows = [];
  const entries = [...node.children.values()].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const entry of entries) {
    if (entry.isDir) {
      const folderKey = `${group}:${entry.path}`;
      const isCollapsed = collapsedFolders.has(folderKey);
      rows.push({ type: "dir", depth, name: entry.name, path: entry.path, files: entry.files, collapsed: isCollapsed, key: folderKey });
      if (!isCollapsed) rows.push(...flattenTree(entry, group, collapsedFolders, depth + 1));
    } else {
      rows.push({ type: "file", depth, name: entry.name, path: entry.path, file: entry.file });
    }
  }
  return rows;
}

export class Changes {
  constructor(graph) { this.g = graph; }

  init(cx) {
    this.message = ""; this.typing = false; this.hover = null; this.collapsed = { staged: false, changes: false };
    this.amend = false; this.amendPrefilled = null;
    this.filterOpen = false; this.filterText = ""; this.filtering = false;
    this.treeView = localStorage.getItem("git.viewMode") !== "list";
    this.collapsedFolders = new Set();
    this.input = TextareaState.new({ placeholder: "Commit message (⌘⏎ commit, ⏎ new line)" });
    this.input.set_auto_grow(1, 5);
    this.input.on("change", (_e, cx) => { this.message = this.input.value(); cx.notify(); });
    this.input.on("submit", (e, cx) => { if (e?.secondary) this.commit(cx); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.filterInput = InputState.new({ placeholder: "Filter changed files…" });
    this.filterInput.on("change", (_e, cx) => { this.filterText = this.filterInput.value(); cx.notify(); });
    this.filterInput.on("focus", (_e, cx) => { this.filtering = true; cx.notify(); });
    this.filterInput.on("blur", (_e, cx) => { this.filtering = false; cx.notify(); });
  }

  toggleViewMode(cx) {
    this.treeView = !this.treeView;
    localStorage.setItem("git.viewMode", this.treeView ? "tree" : "list");
    cx.notify();
  }

  toggleFilter(cx, forceOpen = null) {
    const next = forceOpen !== null ? forceOpen : !this.filterOpen;
    this.filterOpen = next;
    if (!next) {
      this.filterText = "";
      this.filterInput.set_value("");
    } else {
      this.filterInput.focus();
      cx.timer?.after?.(20, () => this.filterInput?.focus());
    }
    cx.notify();
  }

  toggleAmend(cx) {
    if (!this.g.head) return;
    if (this.amend) {
      this.amend = false;
      if (this.amendPrefilled !== null && this.message.trim() === this.amendPrefilled.trim()) {
        this.message = "";
        this.input.set_value("");
      }
      this.amendPrefilled = null;
      cx.notify();
      return;
    }
    this.amend = true;
    cx.notify();
    if (!this.message.trim() && this.g.ctx) {
      const ctx = this.g.ctx;
      cx.spawn(async (asyncCx) => {
        const r = await exec("git", [...READ, "log", "-1", "--format=%B", "HEAD"], { cwd: ctx.root, on: ctx.on }).catch(() => null);
        const msg = r?.code === 0 ? r.stdout.trim() : "";
        if (this.amend && !this.message.trim() && msg) {
          this.message = msg;
          this.amendPrefilled = msg;
          this.input.set_value(msg);
          this.input.focus();
          asyncCx.notify();
        }
      });
    }
  }

  // The commit message belongs to the repository it was typed in: showing another repository clears it.
  follow(root, on) {
    const key = root && `${on ?? ""}\0${root}`;
    if (!key || key === this.repo) return;
    this.repo = key;
    this.message = "";
    this.amend = false;
    this.amendPrefilled = null;
    this.filterText = "";
    this.input.set_value("");
    this.filterInput?.set_value("");
  }

  filteredGroups() {
    const { staged, changes, conflicts } = this.g.groups;
    const q = this.filterText;
    return {
      staged: filterChangedFiles(staged, q),
      changes: filterChangedFiles([...conflicts, ...changes], q),
      totalStaged: staged.length,
      totalChanges: conflicts.length + changes.length,
    };
  }

  // All items as the keyboard/view walks them (headers, files, and directories if treeView).
  items() {
    const { staged, changes } = this.filteredGroups();
    const out = [];
    const addGroup = (key, files) => {
      if (!files.length) return;
      out.push({ id: `h:${key}`, group: key, files });
      if (this.collapsed[key]) return;
      if (this.treeView) {
        const tree = buildTree(files);
        compactTree(tree);
        const flattened = flattenTree(tree, key, this.collapsedFolders);
        for (const entry of flattened.slice(0, MAX_ROWS)) {
          if (entry.type === "dir") out.push({ id: `d:${entry.key}`, group: key, dir: entry });
          else out.push({ id: `f:${key}:${entry.file.path}`, group: key, file: entry.file });
        }
      } else {
        for (const file of files.slice(0, MAX_ROWS)) {
          out.push({ id: `f:${key}:${file.path}`, group: key, file });
        }
      }
    };
    addGroup("staged", staged);
    addGroup("changes", changes);
    return out;
  }

  // The files in the order they're drawn: what ↑/↓ steps through while a diff is open.
  order() {
    if (this.treeView) {
      return this.items().filter((x) => x.file).map((x) => ({ file: x.file, group: x.group }));
    }
    const { staged, changes } = this.filteredGroups();
    return [...staged.map((file) => ({ file, group: "staged" })), ...changes.map((file) => ({ file, group: "changes" }))];
  }

  markResolved(file, cx) {
    const ctx = this.g.ctx;
    if (!ctx) return;
    cx.spawn(async () => {
      const text = await readTextFile(`${ctx.root}/${file.path}`, { on: ctx.on }).catch(() => null);
      openDialog({ type: "markResolved", path: file.path, markers: text === null ? undefined : hasConflictMarkers(text) }, ctx);
    });
  }

  act(action, cx) {
    const ctx = this.g.ctx;
    if (!ctx || openDialog(action, ctx)) return;
    cx.spawn(async (cx) => { await perform(action, {}, ctx); cx.notify(); });
  }

  editInEditor(file) {
    if (!this.g.root || file.status === "D") return;
    openFileInEditor({ root: this.g.root, on: this.g.on, path: file.path });
  }

  openFileContextMenu(file, group) {
    const ctx = this.g.ctx;
    if (!ctx) return;
    const sections = [
      [
        item("Open diff", "diff", { type: "openFileDiff", path: file.path, group }),
        file.status !== "D" && item("Open file in editor", "mods/file-editor/file.svg", { type: "editFile", path: file.path }),
      ],
      [
        group === "staged" && item("Unstage file", "minus", { type: "unstage", paths: [file.path] }),
        group === "changes" && file.status !== "!" && item("Stage file", "plus", { type: "stage", paths: [file.path] }),
        group === "changes" && file.status !== "!" && item(file.untracked ? "Delete untracked file…" : "Discard changes…", "discard", discardOf([file])),
      ],
      [
        item("Copy relative path", "copy", { type: "copy", text: file.path }),
        item("Copy full path", "copy", { type: "copy", text: `${ctx.root}/${file.path}` }),
      ],
    ].map((s) => s.filter(Boolean)).filter((s) => s.length);
    const items = sections.flatMap((s, idx) => (idx ? [{ separator: true }, ...s] : s));
    openOverlay({ mod: "git", kind: "popup", at: "pointer", width: 240, height: menuHeight(items), props: { role: "menu", items, ctx } });
  }

  commitValuesNow() {
    return commitValues(this.g.groups, this.message, { amend: this.amend, hasHead: Boolean(this.g.head) });
  }

  commit(cx) {
    const g = this.g, values = this.commitValuesNow();
    if (!values || this.committing || !g.ctx) return;
    this.committing = true;
    const ctx = g.ctx;
    cx.spawn(async (cx) => {
      const result = await perform({ type: "commit" }, values, ctx);
      this.committing = false;
      if (result.ok) {
        this.amend = false;
        this.amendPrefilled = null;
        this.input.set_value("");
        this.message = "";
      }
      cx.notify();
    });
    cx.notify();
  }

  plan() {
    const g = this.g;
    return syncPlan({ branch: g.current, head: g.head, upstream: g.upstream, ahead: g.ahead, behind: g.behind, remotes: g.remoteNames });
  }

  sync(cx) {
    const g = this.g, ctx = g.ctx, plan = this.plan();
    if (!ctx || this.syncing) return;
    if (plan.kind === "publish") return this.act({ type: "publish", name: ctx.current }, cx);
    if (plan.kind === "diverged") return this.act({ type: "pullRebase", upstream: g.upstream }, cx);
    if (!g.upstream || !ctx.current || !ctx.head) return;
    this.syncing = true;
    cx.spawn(async (cx) => {
      const result = await perform({ type: "sync" }, {}, ctx, { toast: false });
      if (!result.ok && !result.stale) {
        const r = await exec("git", [...READ, "rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd: ctx.root, on: ctx.on }).catch(() => null);
        const { ahead, behind } = parseAheadBehind(r?.code === 0 ? r.stdout : "");
        if (ahead > 0 && behind > 0) openDialog({ type: "pullRebase", upstream: g.upstream }, { ...ctx, ahead, behind });
        else notify({ title: "Couldn't sync", body: result.message, level: "error" });
      } else if (result.stale) notify({ title: "Couldn't sync", body: result.message, level: "error" });
      this.syncing = false;
      cx.notify();
    });
    cx.notify();
  }

  stashMenuItems() {
    const g = this.g, dirty = g.groups.staged.length + g.groups.changes.length + g.groups.conflicts.length > 0;
    const sections = [
      [dirty && item("Stash uncommitted changes…", "stash", { type: "stash" })],
      g.stashes.slice(0, STASHES).flatMap((s) => {
        const what = `${s.ref}${s.message ? `: ${s.message}` : ""}`, a = { ref: s.ref, hash: s.hash, message: s.message };
        return [
          item(`Pop ${what}`, "check", { type: "stashPop", ...a }),
          item(`Apply ${what}`, "stash", { type: "stashApply", ...a }),
          item(`Drop ${what}`, "trash", { type: "stashDrop", ...a }),
        ];
      }),
    ].map((s) => s.filter(Boolean)).filter((s) => s.length);
    return sections.flatMap((s, i) => (i ? [{ separator: true }, ...s] : s));
  }

  openStashMenu(at = "pointer") {
    const ctx = this.g.ctx, items = ctx && this.stashMenuItems();
    if (!items?.length) return;
    openOverlay({ mod: "git", kind: "popup", at, width: 310, height: menuHeight(items), props: { role: "menu", items, ctx } });
  }

  menuItems() {
    const g = this.g, ctx = g.ctx, remote = ctx.remotes.length > 0;
    const dirty = g.groups.staged.length + g.groups.changes.length + g.groups.conflicts.length > 0;
    const sections = [
      [remote && item("Fetch", "refresh", { type: "fetch" }),
        g.upstream && ctx.current && item("Pull…", "fetch", { type: "pull", upstream: g.upstream }),
        remote && ctx.current && item("Push…", "push", { type: "push", name: ctx.current })],
      [dirty && item("Stash…", "stash", { type: "stash" })],
      g.stashes.slice(0, STASHES).flatMap((s) => {
        const what = `${s.ref}${s.message ? `: ${s.message}` : ""}`, a = { ref: s.ref, hash: s.hash, message: s.message };
        return [item(`Apply ${what}`, "stash", { type: "stashApply", ...a }), item(`Pop ${what}`, "check", { type: "stashPop", ...a }),
          item(`Drop ${what}`, "trash", { type: "stashDrop", ...a })];
      }),
      [g.workspace && g.opened && item("Fetch all (Manygit)", "fetch", { type: "fetchAll", root: g.workspace.root })],
    ].map((s) => s.filter(Boolean)).filter((s) => s.length);
    return sections.flatMap((s, i) => (i ? [{ separator: true }, ...s] : s));
  }

  openMenu(at = "pointer") {
    const ctx = this.g.ctx, items = ctx && this.menuItems();
    if (!items?.length) return;
    openOverlay({ mod: "git", kind: "popup", at, width: 300, height: menuHeight(items), props: { role: "menu", items, ctx } });
  }

  textButton(id, text, tip, color, t, action) {
    return h_flex().id(id).h(26).px(6).flex_none().items_center().rounded(6).text_size(K.SIZE.meta).font_medium().cursor_pointer()
      .text_color(color).hover((s) => s.bg(t.hover)).tooltip(tip).accessibility_label(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { cx.stop_propagation(); action(e, cx); })
      .child(text);
  }

  syncButton(t) {
    const g = this.g, op = g.operation;
    if (op) {
      return h_flex().flex_none().gap(4).items_center()
        .child(div().pr(4).text_size(K.SIZE.meta).text_color(t.blocked).child(op === "rebase" ? "Rebasing…" : "Merging…"))
        .when(g.groups.conflicts.length === 0, (e) => e
          .child(this.textButton("git-continue", "Continue", `Continue the ${op}`, t.accent, t, (_e, cx) => this.act({ type: "continueOperation", op }, cx))))
        .child(this.textButton("git-abort", "Abort", `Abort the ${op}`, t.blocked, t, (_e, cx) => this.act({ type: "abortOperation", op }, cx)));
    }
    const plan = this.plan(), usable = plan.kind !== "none" || Boolean(g.upstream && g.current && g.head);
    const tip = plan.kind === "publish" ? "Publish this branch" : plan.kind === "diverged" ? "Diverged: pull with rebase or merge"
      : usable ? "Sync: pull, then push" : g.current ? "No upstream to sync with" : "Nothing to sync";
    const button = h_flex().id("git-sync").h(26).px(8).gap(4).flex_none().items_center().rounded(6).text_size(K.SIZE.meta).font_medium()
      .text_color(usable ? t.muted : t.dim).when(usable, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .tooltip(tip).accessibility_label(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(); })
      .on_click((_e, cx) => { if (usable) this.sync(cx); })
      .child(svg(icon(plan.kind === "publish" ? "push" : "sync")).size(14).flex_none().when(Boolean(this.syncing), (e) => e.spin(900)))
      .when(plan.kind === "publish", (e) => e.child("Publish"))
      .when(plan.kind !== "publish" && g.ahead > 0, (e) => e.child(div().text_color(t.ansi2).child(`↑${g.ahead}`)))
      .when(plan.kind !== "publish" && g.behind > 0, (e) => e.child(div().text_color(t.ansi1).child(`↓${g.behind}`)));
    return h_flex().flex_none().items_center().child(button)
      .child(K.iconButton(t, "git-sync-menu", "chevron-down", () => this.openMenu(), { tip: "More git actions", size: 12 }).w(20));
  }

  rowButton(id, glyph, tip, t, action) {
    return K.iconButton(t, id, icon(glyph), (e, cx) => { cx.stop_propagation(); action(e, cx); }, { tip, size: 13 }).size(22);
  }

  // Multiline commit box + action bar (Amend toggle, Stash pill, Filter toggle, and primary Commit/Amend button).
  commitBox(t) {
    const g = this.g;
    const values = this.commitValuesNow(), ready = Boolean(values) && !this.committing;
    const hasHead = Boolean(g.head);
    const stashCount = g.stashes?.length ?? 0;
    const dirty = g.groups.staged.length + g.groups.changes.length + g.groups.conflicts.length > 0;
    const showFilter = this.filterOpen || Boolean(this.filterText.trim());
    const buttonLabel = this.committing
      ? (this.amend ? "Amending…" : "Committing…")
      : this.amend
        ? (values?.all ? "Amend all" : "Amend")
        : (values?.all ? "Commit all" : "Commit");
    const tip = this.amend
      ? (values?.all ? "Stage all changes and amend last commit (⌘⏎)" : "Amend last commit (⌘⏎)")
      : values?.all
        ? "Stage everything and commit (⌘⏎)"
        : values
          ? "Commit the staged changes (⌘⏎)"
          : this.message.trim()
            ? "Nothing to commit"
            : "Write a message to commit (⏎ adds body line, ⌘⏎ commits)";

    return v_flex().flex_none().px(8).pt(8).pb(4).gap(6)
      .child(div().id("git-commit-message").w_full().min_h(32).px(10).py(5).flex().items_center().rounded(8).border_1()
        .border_color(this.typing ? t.accent : t.input).bg(t.background).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => { if (e.keystroke === "cmd-enter" || e.keystroke === "ctrl-enter") { this.commit(cx); cx.stop_propagation(); } })
        .child(Textarea.new(this.input).w_full().text_size(K.SIZE.body).text_color(t.foreground)))
      .child(h_flex().gap(6).items_center()
        .child(h_flex().id("git-amend").h(24).px(7).gap(4).flex_none().items_center().rounded(5).border_1()
          .border_color(this.amend ? t.accent : t.border)
          .bg(this.amend ? t.selected : t.chrome)
          .text_size(K.SIZE.meta)
          .text_color(!hasHead ? t.dim : this.amend ? t.foreground : t.muted)
          .when(hasHead, (e) => e.cursor_pointer().hover((s) => s.bg(this.amend ? t.selected : t.hover).text_color(t.foreground)).on_click((_e, cx) => this.toggleAmend(cx)))
          .when(!hasHead, (e) => e.opacity(0.5))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .tooltip(hasHead ? "Amend the last commit (prefills its message)" : "No commits to amend yet")
          .accessibility_label("Amend last commit")
          .child(svg(icon("commit")).size(11).flex_none().text_color(this.amend ? t.accent : t.dim))
          .child("Amend"))
        .when(stashCount > 0 || dirty, (el) =>
          el.child(h_flex().id("git-stash-pill").h(24).px(7).gap(4).flex_none().items_center().rounded(5).border_1()
            .border_color(stashCount > 0 ? t.accent + "66" : t.border)
            .bg(stashCount > 0 ? t.selected : t.chrome)
            .text_size(K.SIZE.meta)
            .text_color(stashCount > 0 ? t.foreground : t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              if (stashCount > 0) this.openStashMenu("pointer");
              else this.act({ type: "stash" }, cx);
            })
            .tooltip(stashCount > 0 ? `${stashCount} saved stash${stashCount === 1 ? "" : "es"} (click to pop, apply, drop or stash)` : "Stash uncommitted changes")
            .accessibility_label("Git stashes")
            .child(svg(icon("stash")).size(11).flex_none().text_color(stashCount > 0 ? t.accent : t.dim))
            .child(stashCount > 0 ? `Stash (${stashCount})` : "Stash"))
        )
        .child(h_flex().id("git-filter-toggle").w(24).h(24).flex_none().items_center().justify_center().rounded(5).border_1()
          .border_color(showFilter ? t.accent : t.border)
          .bg(showFilter ? t.selected : t.chrome)
          .text_color(showFilter ? t.foreground : t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(showFilter ? t.selected : t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => this.toggleFilter(cx))
          .tooltip("Filter changed files (/)")
          .accessibility_label("Filter changed files")
          .child(svg("mods/file-editor/search.svg").size(11)))
        .child(div().flex_1())
        .child(h_flex().id("git-commit").h(26).px(11).flex_none().items_center().justify_center().rounded(6).border_1()
          .text_size(K.SIZE.body).font_medium()
          .when(ready, (e) => e.bg(t.solid).border_color(t.solid).text_color(t.solid_foreground).cursor_pointer()
            .hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.commit(cx)))
          .when(!ready, (e) => e.border_color(t.border).text_color(this.committing ? t.muted : t.dim))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .tooltip(tip)
          .accessibility_label(buttonLabel)
          .child(buttonLabel)))
      .when(showFilter, (el) =>
        el.child(h_flex().h(26).px(8).gap(6).items_center().rounded(6).border_1()
          .border_color(this.filtering || this.filterText.trim() ? t.accent : t.border)
          .bg(t.background)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_key_down((e, cx) => {
            if (e.key === "escape") {
              cx.stop_propagation();
              this.toggleFilter(cx, false);
              this.g.handle?.focus();
            }
          })
          .child(svg("mods/file-editor/search.svg").size(11).flex_none().text_color(t.dim))
          .child(Input.new(this.filterInput).flex_1().h_full().text_size(K.SIZE.body).text_color(t.foreground))
          .child(h_flex().id("git-filter-clear").w(18).h(18).flex_none().items_center().justify_center().rounded(4).cursor_pointer()
            .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip("Clear filter").accessibility_label("Clear filter")
            .on_click((_e, cx) => { cx.stop_propagation(); this.toggleFilter(cx, false); })
            .child(svg("mods/file-editor/close.svg").size(10))))
      );
  }

  groupHeader(key, title, files, totalCount, t, cursor = false) {
    const hovered = this.hover === `h-${key}`, collapsed = this.collapsed[key];
    const changes = files.filter((f) => f.status !== "!");
    const countLabel = totalCount !== files.length ? `${files.length}/${totalCount}` : String(files.length);
    return h_flex().id(`git-group-${key}`).h(28).flex_none().px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .text_size(K.SIZE.meta).text_color(hovered || cursor ? t.foreground : t.muted)
      .when(cursor, (e) => e.px(7).border_1().border_color(t.accent).bg(t.selected))
      .accessibility_label(`${collapsed ? "Show" : "Hide"} ${title.toLowerCase()}`)
      .on_hover((h, cx) => this.hovered(`h-${key}`, h, cx))
      .on_click((_e, cx) => { this.collapsed[key] = !collapsed; cx.notify(); })
      .child(div().w(16).flex_none().flex().justify_center().child(svg(icon(key === "staged" ? "check" : "diff")).size(12)))
      .child(div().flex_1().min_w(0).truncate().child(title))
      .when(hovered && key === "staged", (e) => e.child(this.rowButton("git-unstage-all", "minus", "Unstage all", t,
        (_e, cx) => this.act({ type: "unstage", paths: files.map((f) => f.path) }, cx))))
      .when(hovered && key === "changes" && changes.length > 0, (e) => e
        .child(this.rowButton("git-discard-all", "discard", "Discard all changes", t, (_e, cx) => this.act(discardOf(changes), cx)))
        .child(this.rowButton("git-stage-all", "plus", "Stage all changes", t, (_e, cx) => this.act({ type: "stage", paths: changes.map((f) => f.path) }, cx))))
      .child(div().flex_none().text_color(cursor ? t.muted : t.dim).child(countLabel))
      .child(svg(K.ICON(collapsed ? "chevron-right" : "chevron-down")).size(12).flex_none().text_color(t.dim));
  }

  hovered(key, on, cx) {
    if (on) this.hover = key; else if (this.hover === key) this.hover = null; else return;
    cx.notify();
  }

  fileRow(file, group, i, t, cursor = false) {
    const g = this.g, key = `${group}-${i}`, hovered = this.hover === key;
    const dir = file.path.endsWith("/"), path = dir ? file.path.slice(0, -1) : file.path;
    const slash = path.lastIndexOf("/"), name = path.slice(slash + 1) + (dir ? "/" : ""), folder = slash >= 0 ? path.slice(0, slash) : "";
    return h_flex().id(`git-file-${key}`).h(28).flex_none().px(8).gap(8).items_center().rounded(8).cursor_pointer()
      .when(cursor, (e) => e.bg(t.selected)).hover((s) => s.bg(cursor ? t.selected : t.hover))
      .when(cursor, (e) => e.px(7).border_1().border_color(t.accent))
      .accessibility_label(`${file.path} (${STATUS_WORD[file.status] ?? file.status})`)
      .on_hover((h, cx) => this.hovered(key, h, cx))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openFileContextMenu(file, group); })
      .on_click(() => g.openFile(file, group))
      .child(div().w(16).flex_none().text_center().text_size(K.SIZE.meta).font_semibold().text_color(statusColor(t, file.status)).child(file.status))
      .child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .child(div().flex_none().max_w_full().truncate().text_size(K.SIZE.body).font_medium().text_color(file.status === "D" ? t.muted : t.foreground).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(K.SIZE.meta).text_color(cursor ? t.muted : t.dim).child(folder)))
      .when(hovered && file.status !== "D" && !dir, (e) => e.child(this.rowButton(`git-edit-${key}`, "mods/file-editor/file.svg", "Open file in editor (o)", t,
        () => this.editInEditor(file))))
      .when(hovered && group === "staged", (e) => e.child(this.rowButton(`git-unstage-${key}`, "minus", "Unstage", t,
        (_e, cx) => this.act({ type: "unstage", paths: [file.path] }, cx))))
      .when(hovered && group === "changes" && file.status !== "!", (e) => e
        .child(this.rowButton(`git-discard-${key}`, "discard", file.untracked ? "Delete" : "Discard changes", t, (_e, cx) => this.act(discardOf([file]), cx)))
        .child(this.rowButton(`git-stage-${key}`, "plus", "Stage", t, (_e, cx) => this.act({ type: "stage", paths: [file.path] }, cx))))
      .when(hovered && file.status === "!", (e) => e.child(this.rowButton(`git-resolve-${key}`, "plus", "Mark as resolved", t,
        (_e, cx) => this.markResolved(file, cx))));
  }

  dirRow(dir, group, t, cursor = false) {
    const hovered = this.hover === `d-${dir.key}`;
    const changes = dir.files.filter((f) => f.status !== "!");
    const indent = Math.min(dir.depth * 14, 84);
    return h_flex().id(`git-dir-${dir.key}`).h(28).flex_none().pl(8 + indent).pr(8).gap(6).items_center().rounded(6).cursor_pointer()
      .when(cursor, (e) => e.px(7 + indent).border_1().border_color(t.accent).bg(t.selected))
      .hover((s) => s.bg(cursor ? t.selected : t.hover))
      .accessibility_label(`${dir.name} folder (${dir.files.length} files)`)
      .on_hover((h, cx) => this.hovered(`d-${dir.key}`, h, cx))
      .on_click((_e, cx) => {
        if (this.collapsedFolders.has(dir.key)) this.collapsedFolders.delete(dir.key);
        else this.collapsedFolders.add(dir.key);
        cx.notify();
      })
      .child(svg(K.ICON(dir.collapsed ? "chevron-right" : "chevron-down")).size(12).flex_none().text_color(t.dim))
      .child(svg(icon("folder")).size(13).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(K.SIZE.body).font_medium().text_color(t.foreground).child(dir.name))
      .when(hovered && group === "staged", (e) => e.child(this.rowButton(`git-unstage-dir-${dir.key}`, "minus", "Unstage folder", t,
        (_e, cx) => this.act({ type: "unstage", paths: dir.files.map((f) => f.path) }, cx))))
      .when(hovered && group === "changes" && changes.length > 0, (e) => e
        .child(this.rowButton(`git-discard-dir-${dir.key}`, "discard", "Discard folder changes", t, (_e, cx) => this.act(discardOf(changes), cx)))
        .child(this.rowButton(`git-stage-dir-${dir.key}`, "plus", "Stage folder", t, (_e, cx) => this.act({ type: "stage", paths: changes.map((f) => f.path) }, cx))))
      .child(div().flex_none().text_size(K.SIZE.meta).text_color(cursor ? t.muted : t.dim).child(String(dir.files.length)));
  }

  fileRowTree(entry, group, i, t, cursor = false) {
    const file = entry.file;
    const g = this.g, key = `${group}-tree-${i}`, hovered = this.hover === key;
    const indent = Math.min(entry.depth * 14, 84);
    const dir = file.path.endsWith("/");
    return h_flex().id(`git-file-${key}`).h(28).flex_none().pl(8 + indent).pr(8).gap(6).items_center().rounded(8).cursor_pointer()
      .when(cursor, (e) => e.bg(t.selected)).hover((s) => s.bg(cursor ? t.selected : t.hover))
      .when(cursor, (e) => e.px(7 + indent).border_1().border_color(t.accent))
      .accessibility_label(`${file.path} (${STATUS_WORD[file.status] ?? file.status})`)
      .on_hover((h, cx) => this.hovered(key, h, cx))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openFileContextMenu(file, group); })
      .on_click(() => g.openFile(file, group))
      .child(div().w(16).flex_none().text_center().text_size(K.SIZE.meta).font_semibold().text_color(statusColor(t, file.status)).child(file.status))
      .child(div().flex_1().min_w(0).truncate().text_size(K.SIZE.body).font_medium().text_color(file.status === "D" ? t.muted : t.foreground).child(entry.name))
      .when(hovered && file.status !== "D" && !dir, (e) => e.child(this.rowButton(`git-edit-${key}`, "mods/file-editor/file.svg", "Open file in editor (o)", t,
        () => this.editInEditor(file))))
      .when(hovered && group === "staged", (e) => e.child(this.rowButton(`git-unstage-${key}`, "minus", "Unstage", t,
        (_e, cx) => this.act({ type: "unstage", paths: [file.path] }, cx))))
      .when(hovered && group === "changes" && file.status !== "!", (e) => e
        .child(this.rowButton(`git-discard-${key}`, "discard", file.untracked ? "Delete" : "Discard changes", t, (_e, cx) => this.act(discardOf([file]), cx)))
        .child(this.rowButton(`git-stage-${key}`, "plus", "Stage", t, (_e, cx) => this.act({ type: "stage", paths: [file.path] }, cx))))
      .when(hovered && file.status === "!", (e) => e.child(this.rowButton(`git-resolve-${key}`, "plus", "Mark as resolved", t,
        (_e, cx) => this.markResolved(file, cx))));
  }

  group(key, title, files, totalCount, t, cursor) {
    if (!files.length) return [];
    if (this.collapsed[key]) return [{ nav: true, el: this.groupHeader(key, title, files, totalCount, t, cursor === `h:${key}`) }];

    let items;
    if (this.treeView) {
      const tree = buildTree(files);
      compactTree(tree);
      const flattened = flattenTree(tree, key, this.collapsedFolders);
      items = flattened.slice(0, MAX_ROWS).map((entry, i) => {
        if (entry.type === "dir") return { nav: true, el: this.dirRow(entry, key, t, cursor === `d:${entry.key}`) };
        return { nav: true, el: this.fileRowTree(entry, key, i, t, cursor === `f:${key}:${entry.file.path}`) };
      });
    } else {
      items = files.slice(0, MAX_ROWS).map((f, i) => ({ nav: true, el: this.fileRow(f, key, i, t, cursor === `f:${key}:${f.path}`) }));
    }

    const more = files.length > MAX_ROWS
      ? [{ el: div().h(24).flex_none().pl(32).flex().items_center().text_size(K.SIZE.meta).text_color(t.dim).child(`and ${files.length - MAX_ROWS} more`) }] : [];
    return [{ nav: true, el: this.groupHeader(key, title, files, totalCount, t, cursor === `h:${key}`) }, ...items, ...more];
  }

  render(t, { cursor = null, top = 0 } = {}) {
    const g = this.g;
    const { staged, changes, totalStaged, totalChanges } = this.filteredGroups();
    const repoClean = totalStaged === 0 && totalChanges === 0;
    const filteredEmpty = !repoClean && !staged.length && !changes.length;
    let skip = top;
    const rows = [];
    for (const r of [...this.group("staged", "Staged changes", staged, totalStaged, t, cursor), ...this.group("changes", "Changes", changes, totalChanges, t, cursor)]) {
      if (skip > 0) { skip--; continue; }
      rows.push(r.el);
    }
    return v_flex().size_full().min_h(0)
      .child(this.commitBox(t))
      .when(repoClean, (e) => e.child(K.empty(t, { glyph: svg(K.ICON("circle-check")).size(20).text_color(t.dim), title: "No changes", hint: "Edits in this repository show up here" }).min_h(0)))
      .when(filteredEmpty, (e) => e.child(K.empty(t, { glyph: svg("mods/file-editor/search.svg").size(18).text_color(t.dim), title: "No matching changed files", hint: `Nothing in Changes matches "${this.filterText.trim()}"` }).min_h(0)))
      .when(!repoClean && !filteredEmpty, (e) => e.child(v_flex().id(top ? `${g.listId}-changes-${top}` : `${g.listId}-changes`).flex_1().min_h(0).px(8).pt(4).pb(8).overflow_y_scrollbar()
        .on_size_change((size, cx) => { const h = size.height / g.unit(); if (h !== g.changesH) { g.changesH = h; cx.notify(); } })
        .children(rows)));
  }
}
