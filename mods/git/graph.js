// The graph itself: Git Graph's table (graph, description, date, author,
// commit) for the focused pane's repository, or `props.folder` when opened as
// a pane. Labels take double-clicks (checkout) and right-clicks (menus).
import { div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { spaces, panes, focused, run, watchFolder, readTextFile, theme, settings, props, shared, setShared, openOverlay, home, notify, knownAgents, updates, nextCommand } from "herdr";
import { exec } from "./kit.js";
import { layoutLanes } from "./lanes.js";
import { READ, STATUS, UNCOMMITTED, LABEL, logArgs, parseLog, parseStatus, parseBranches, withUncommitted, labelsOf, hitLabel,
  menuFor, menuHeight, fileArgs, joinFiles, diffRows, splitDiffRows, filterCommits, dialogFor } from "./git.js";
import { perform, openDialog, openFileInEditor } from "./act.js";
import { Changes, buildTree, compactTree, flattenTree, statusColor } from "./changes.js";
import { REFS } from "./branches.js";
import { parseGroups, parseAheadBehind, parseStashes, STASH_LIST, operationOf } from "./scm.js";
import { HUNK_DIFF, patchFor } from "./hunks.js";
import { icon } from "./menu.js";
import * as K from "./kit.js";
import { changeItems, follow, windowTop, changeKeys, hintsFor } from "./cursor.js";
import { depthOf, unsearched, findArgs, parseFound, RISKY, riskyKeys, REPO_STATUS, LATEST_TAG, FETCH, REMOTES, fetchable, parseRepoStatus, parseRemotes, webUrl, syncOf } from "./repos.js";

// While a mod holds the keyboard (this panel, "focusable"), no pane or terminal is focused:
// the panel keeps showing the place it showed, in the same space.
let lastPlace = null;
function location(folder, machine = null) {
  if (folder) return { cwd: folder, on: machine };
  const space = spaces().find((s) => s.active), f = focused();
  const all = panes();
  const pane = all.find((p) => p.pane === f?.pane);
  const tab = f?.tab ?? space?.tabs?.find((t) => t.active)?.id;
  const editor = tab && Object.values(shared("file-editor.openTabs") ?? {}).find((entry) => entry?.tabId === tab);
  const terminalCwd = f?.terminal && !pane?.mod ? pane?.cwd || f.cwd : null;
  const cwd = terminalCwd || editor?.root;
  if (!cwd && lastPlace?.space === space?.id && lastPlace?.where.cwd) return lastPlace.where;
  const terminal = all.find((p) => p.tab === tab && p.terminal && p.cwd)
    ?? all.find((p) => p.terminal && p.cwd && space?.tabs?.some((t) => t.id === p.tab));
  const on = terminalCwd && f.pane === null
    ? (f.terminal.includes("/") ? f.terminal.split("/")[0] : null)
    : space?.machine ?? null;
  const where = { cwd: cwd || terminal?.cwd || space?.folder, on };
  lastPlace = { space: space?.id, where };
  return where;
}

const DIFF_TABS = "git-controls.diff-tabs";

function openDiffTab(name, mod, props) {
  const space = spaces().find((s) => s.active);
  if (!space) return;
  const key = JSON.stringify([space.id, mod, props.on, props.folder, props.group ?? props.diffKind, props.diffHash, props.diffFile]);
  const now = Date.now();
  const tabs = space.tabs.filter((tab) => !tab.settled);
  const allTabs = spaces().flatMap((s) => s.tabs).filter((tab) => !tab.settled);
  const paneList = panes();
  const entries = Object.fromEntries(Object.entries(shared(DIFF_TABS) ?? {}).filter(([, entry]) =>
    entry.until > now || allTabs.some((tab) => entry.id ? tab.id === entry.id : tab.name === entry.name)));
  const entry = entries[key];
  if (entry) {
    const tab = tabs.find((tab) => (entry.id ? tab.id === entry.id : tab.name === entry.name)
      && paneList.some((pane) => pane.tab === tab.id && pane.mod === mod));
    if (tab) {
      setShared(DIFF_TABS, { ...entries, [key]: { ...entry, id: tab.id } });
      run("tab.select", { id: tab.id });
      return;
    }
    if (entry.until > now) return;
  }

  const reserved = new Set([...tabs.map((tab) => tab.name), ...Object.values(entries).filter((entry) => entry.until > now).map((entry) => entry.name)]);
  let title = name;
  for (let i = 2; reserved.has(title); i++) title = `${name} · ${i}`;
  setShared(DIFF_TABS, { ...entries, [key]: { name: title, until: now + 1500 } });
  run("tab.new", { name: title, mod, props });
}

const PAGE = 300, ROW = 24, LANE = 12, PAD = 6, DIFF_ROW = 20;
// The draggable divider between the changes (top) and the graph or a file's diff (bottom).
const SPLIT = { min: 0.2, max: 0.8, initial: 0.5 }, DIVIDER = 5;
// Hunk buttons sit at the left of an @@ row, at fixed widths: a virtual list's rows
// can't hold handlers, so the press position says which one was hit.
const HUNK_BUTTON = { x: 8, w: 84, gap: 4 };
// Herdr 0.1.12 zooms a list itself ("Lists in mods follow the zoom"): its row
// heights and the lines painted in its rows are layout units there, where before
// they were screen pixels. Asked once: the version doesn't change while running.
let zoomedLists;
// a > b for versions like v1.2.3.
function newer(a, b) {
  const parts = (v) => String(v).replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
const listsZoom = () => zoomedLists ??= (() => { try { const v = updates()?.app?.version; return Boolean(v) && !newer("0.1.12", v); } catch { return false; } })();
// The graph column's default keeps room for its "Graph" heading (and a lane or two) in narrow repos.
const GRAPH_MIN = 56;
// side: which way a drag widens it. Graph's handle is on its right edge, the others' on their left.
const COLUMNS = { graph: { width: null, min: 24, side: 1 }, date: { width: 62, min: 36, max: 240, side: -1 },
  author: { width: 120, min: 50, max: 400, side: -1 }, hash: { width: 66, min: 40, max: 200, side: -1 } };
const withDefaults = (saved) => ({ ...Object.fromEntries(Object.entries(COLUMNS).map(([k, c]) => [k, c.width])), ...saved });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = (n) => String(n).padStart(2, "0");
const laneColors = (t) => [t.ansi4, t.ansi2, t.ansi5, t.ansi3, t.ansi6, t.ansi1, t.ansi12, t.ansi10, t.ansi13, t.ansi11, t.ansi14, t.ansi9];
const isRefChange = (p) => /\/(HEAD|packed-refs)$|\/refs\//.test(p);
// A merge or rebase starting or ending, and the index (staging from a terminal).
const isOperationChange = (p) => /\/(MERGE_HEAD|rebase-merge|rebase-apply)(\/|$)/.test(p);
const isIndexChange = (p) => /\/index$/.test(p);
const inGitDir = (p) => p.includes("/.git/") || p.endsWith("/.git");

function ago(seconds) {
  const s = Date.now() / 1000 - seconds;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d`;
  const d = new Date(seconds * 1000);
  return d.getFullYear() === new Date().getFullYear() ? `${MONTHS[d.getMonth()]} ${d.getDate()}` : `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function stamp(seconds) {
  const d = new Date(seconds * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

const tilde = (path, on) => (!on && path?.startsWith(home()) ? "~" + path.slice(home().length) : path);
const brief = (c) => ({ hash: c.hash, subject: c.subject, parents: c.parents });
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const scopeOf = ({ all, remotes }) => `${all} ${remotes}`;
// Folders kept as they were last read, and commits' details (a commit never changes).
const SEEN = 24, DETAILS = 200;
const keep = (map, key, value, max) => { map.delete(key); map.set(key, value); if (map.size > max) map.delete(map.keys().next().value); };

// What belongs to one folder: a new folder starts from this, and leaving one keeps it.
// workspace: the repositories under a folder that isn't one (Manygit), their
// statuses, and the one opened from that list (its graph shows until Back).
const folderState = () => ({
  state: "loading", root: null, on: null, cwd: null, error: null,
  workspace: null, statuses: new Map(), opened: null, skipped: false,
  base: [], commits: [], rows: [], lanes: 1, labels: new Map(), index: new Map(), hasMore: false, limit: PAGE, files: [], ctx: null,
  head: null, current: null, branches: [], remoteNames: [], signature: null, scope: null, moreAsked: null,
  selected: null, details: null,
  statusRaw: null, groups: { staged: [], changes: [], conflicts: [] }, upstream: null, ahead: 0, behind: 0, operation: null, stashes: [],
  fileDiff: null,
});

// Everything the table shows for a folder, in one round of git calls: each
// answers from any subfolder, and status names paths from the repository root.
async function readFolder(cwd, on, { all, remotes, limit }) {
  const git = (args) => exec("git", [...READ, ...args], { cwd, on });
  const [top, log, head, current, branches, remoteNames, status] = await Promise.all([
    // One commit past the page says whether there are more, as Git Graph asks.
    exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }), git(logArgs({ all, remotes, limit: limit + 1 })),
    git(["rev-parse", "--verify", "-q", "HEAD"]), git(["symbolic-ref", "-q", "--short", "HEAD"]),
    git(["for-each-ref", "--format=%(refname)", "refs/heads"]), git(["remote"]), git(STATUS)]);
  if (top.code !== 0) return { state: "norepo", cwd, on };
  // A log that fails without a HEAD is a repository with no commits yet.
  if (log.code !== 0 && head.code === 0) throw new Error(log.stderr.trim());
  const base = log.code === 0 ? parseLog(log.stdout) : [];
  // The changes half: upstream and its counts, stashes and a merge or rebase in progress, from the root.
  const root = top.stdout.trim(), at = (args) => exec("git", args, { cwd: root, on });
  const [upstream, counts, stashes, operation] = await Promise.all([
    at([...READ, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]),
    at([...READ, "rev-list", "--left-right", "--count", "HEAD...@{upstream}"]), at(STASH_LIST),
    operationOf(at, async (p) => (await exec("test", ["-d", p], { cwd: root, on }).catch(() => ({ code: 1 }))).code === 0)]);
  const tracked = upstream.code === 0 && counts.code === 0;
  return {
    ...changesOf(status), operation,
    upstream: upstream.code === 0 ? upstream.stdout.trim() : null, ...(tracked ? parseAheadBehind(counts.stdout) : { ahead: 0, behind: 0 }),
    stashes: stashes.code === 0 ? parseStashes(stashes.stdout) : [],
    root, on, cwd, base: base.slice(0, limit), limit, hasMore: base.length > limit,
    head: head.code === 0 ? head.stdout.trim() : null, current: current.code === 0 ? current.stdout.trim() : null,
    branches: branches.stdout.split("\n").filter(Boolean).map((r) => r.replace(/^refs\/heads\//, "")),
    remoteNames: remoteNames.stdout.split("\n").filter(Boolean),
    signature: [log.stdout, head.stdout, current.stdout, branches.stdout, remoteNames.stdout, upstream.stdout, counts.stdout, stashes.stdout, operation].join("\0"),
    scope: scopeOf({ all, remotes }),
  };
}

// One status read, as the uncommitted row's files and the Staged / Changes groups.
function changesOf(status) {
  const raw = status.code === 0 ? status.stdout : "";
  return { statusRaw: raw, files: parseStatus(raw), groups: parseGroups(raw) };
}

// A row's status: one git call (with the newest tag beside it when tags show),
// and `git remote` only when the branch has no upstream.
async function readRepo(path, on, tags, trusted) {
  if (!trusted) {
    const c = await exec("git", RISKY, { cwd: path, on }).catch(() => null);
    // fail closed: only "no match" (exit 1, nothing on stderr) counts as clean
    if (!c || (c.code !== 0 && !(c.code === 1 && !c.stderr?.trim()))) return { untrusted: ["config unreadable"] };
    const keys = c.code === 0 ? riskyKeys(c.stdout) : [];
    if (keys.length) return { untrusted: keys };
  }
  const [r, tag] = await Promise.all([exec("git", REPO_STATUS, { cwd: path, on }), tags ? exec("git", LATEST_TAG, { cwd: path, on }) : null]);
  if (r.code !== 0) return { error: (r.stderr || "git status failed").trim().split("\n").pop() };
  const st = parseRepoStatus(r.stdout);
  if (tag?.code === 0 && tag.stdout.trim()) st.tag = tag.stdout.trim();
  if (!st.upstream) st.hasRemote = Boolean((await exec("git", [...READ, "remote"], { cwd: path, on })).stdout.trim());
  return st;
}

// Runs fn over items, at most `limit` at a time (manygit's 8).
async function pool(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
}
const depthSetting = () => depthOf(shared("git-graph.depth"));
const tagsShown = () => shared("git-graph.tags") === true;


export class Graph {
  init(cx) {
    const p = props();
    this.folder = p?.folder ?? null;
    this.machine = p?.on ?? null;
    this.diffFile = this.folder && typeof p.diffFile === "string" && p.diffFile
      && (p.group === "staged" || p.group === "changes") ? { path: p.diffFile, group: p.group } : null;
    // A scrollbar finds its list by name: each copy (panel, pane) needs its own.
    this.listId = `graph-rows-${Math.random().toString(36).slice(2)}`;
    this.commitFolders = new Set();
    this.diffId = `${this.listId}-diff`;
    this.all = true; this.remotes = true; this.wide = false; this.graphMax = 160; this.scale = null;
    this.graphCollapsed = localStorage.getItem("git-graph.collapsed") === "true";
    this.watchToken = 0; this.seenChange = shared("git-graph.changed");
    this.cols = withDefaults(); this.drag = null;
    this.seen = new Map(); this.commitDetails = new Map();
    // Fetch all: its progress for one Manygit folder, and each repository's last failure.
    this.fetchAll = null; this.fetchErrors = new Map();
    // Manygit's .git watchers, one per repository, kept while it's listed (see watchRepos).
    this.watched = new Set();
    // Found repositories whose config runs programs, read anyway because the person opened them.
    this.trusted = new Set();
    // Herdr's agents per machine, for a row's "New … tab" (as its + menu lists them).
    this.agents = new Map();
    this.handle = cx.focus_handle();
    // The keyboard (crew-kit DESIGN.md "Keyboard"): a region ("changes" or "bottom": the graph, or
    // the open diff), each with a cursor kept by id so it follows the data ({ id, next, index }).
    this.region = null; this.keepRegion = false; this.cur = { changes: {}, graph: {} }; this.top = 0;
    this.scroll = VirtualListScrollHandle.new();
    if (!this.diffFile) cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") this.focusIn();
        else if (cmd === "branches") this.toggleBranches(cx);
        else if (cmd === "repos") this.togglePicker(cx);
        cx.notify();
      }
    });
    this.diffSplit = localStorage.getItem("git.diffMode") === "split";
    this.lastClickedDiffLine = null;
    this.commitFilterOpen = false;
    this.commitFilter = "";
    this.commitFiltering = false;
    this.commitFilterInput = InputState.new({ placeholder: "Filter commits by message, author, ref or SHA…" });
    this.commitFilterInput.on("change", (_e, cx) => { this.commitFilter = this.commitFilterInput.value(); cx.notify(); });
    this.commitFilterInput.on("focus", (_e, cx) => { this.commitFiltering = true; cx.notify(); });
    this.commitFilterInput.on("blur", (_e, cx) => { this.commitFiltering = false; cx.notify(); });
    const split = Number(localStorage.getItem("split"));
    this.split = split >= SPLIT.min && split <= SPLIT.max ? split : SPLIT.initial;
    this.changes = new Changes(this); this.changes.init(cx);
    this.reset();
    this.refresh(cx);
    if (!this.folder) cx.timer.after(1500, (cx) => this.warm(cx));
    // No polling: remote spaces and the Manygit list read again when the space or tab
    // changes (see render), after an action, and on the refresh button.
  }

  key() { return JSON.stringify(location(this.folder, this.machine)); }

  reset() {
    Object.assign(this, folderState());
    this.watchToken++; this.watching = null; this.picking = false; this.branchList = null;
  }

  // The branch list opens as a popover under the header chip.
  toggleBranches(cx, ev = null) {
    const ctx = this.ctx;
    if (!ctx) return;
    const o = this.origin, u = this.unit();
    const at = o
      ? { x: Math.round(o.x + 16 * u), y: Math.round(o.y + 38 * u) }
      : ev?.position
        ? { x: Math.round(ev.position.x - 20 * u), y: Math.round(ev.position.y + 14 * u) }
        : "pointer";
    cx.spawn(async () => {
      const r = await exec("git", [...READ, ...REFS], { cwd: ctx.root, on: ctx.on }).catch(() => null);
      const initialBranches = r?.code === 0 ? parseBranches(r.stdout, ctx.remotes ?? []) : (ctx.branches ?? []).map((name) => ({ name }));
      const totalRows = (ctx.head ? 1 : 0) + initialBranches.length;
      const hasRemote = initialBranches.some((b) => b.remote);
      const height = Math.min(340, Math.max(120, 56 + totalRows * 30 + (hasRemote ? 28 : 0)));
      this.keepRegion = true;
      openOverlay({
        mod: "git",
        kind: "popup",
        at,
        width: 280,
        height,
        props: { role: "branches", ctx, initialBranches },
      });
    });
  }

  // Leaving a folder keeps it as it was; coming back shows that at once, while refresh reads it again.
  enter(context) {
    if (this.context && ["ready", "empty", "norepo", "workspace"].includes(this.state)) {
      keep(this.seen, this.context, Object.fromEntries(Object.keys(folderState()).map((k) => [k, this[k]])), SEEN);
    }
    this.context = context; this.reset(); this.loading = null;
    const kept = this.seen.get(context);
    if (kept && (kept.state === "workspace" || (kept.state === "norepo" ? !kept.warmed : kept.scope === scopeOf(this)))) {
      Object.assign(this, kept);
      this.changes.follow(this.root, this.on);
      // A folder read ahead has its history but no table yet.
      if (this.root && !this.commits.length) this.build();
    }
  }

  // Like manygit: read the folders open in other spaces ahead, one at a time, so switching to one shows it at once.
  warm(cx) {
    if (this.folder || this.warming) return;
    const machineOf = new Map(spaces().flatMap((s) => s.tabs.map((tab) => [tab.id, s.machine ?? null])));
    const todo = new Map();
    for (const p of panes()) {
      if (!p.cwd) continue;
      const where = { cwd: p.cwd, on: machineOf.get(p.tab) ?? null };
      todo.set(JSON.stringify(where), where);
    }
    // Other machines answer slower, and may not answer at all: last.
    const order = [...todo].filter(([key]) => key !== this.context && !this.seen.has(key)).sort(([, a], [, b]) => (a.on ? 1 : 0) - (b.on ? 1 : 0));
    if (!order.length) return;
    this.warming = true;
    cx.spawn(async () => {
      try {
        for (const [key, { cwd, on }] of order) {
          const scope = scopeOf(this);
          const read = await readFolder(cwd, on, { all: this.all, remotes: this.remotes, limit: PAGE }).catch(() => null);
          if (read && key !== this.context && !this.seen.has(key) && scope === scopeOf(this)) {
            // A folder that isn't a repository may hold some: entering it searches (Manygit).
            keep(this.seen, key, { ...folderState(), state: read.state ?? "ready", ...read, warmed: read.state === "norepo" }, SEEN);
          }
        }
      } finally { this.warming = false; }
    });
  }
  // A load belongs to its folder: a new folder starts at once, and a slower
  // load for the old one finds itself stale and drops its result.
  // timer: the 15 s re-read, which doesn't search a folder again that held no repositories.
  refresh(cx, full = true, timer = false) {
    const { cwd, on } = location(this.folder, this.machine), context = this.key();
    if (context !== this.context) { this.enter(context); full = true; }
    if (!cwd) { this.state = "nofolder"; return; }
    // A repository opened from the Manygit list loads in place of the folder.
    const { all, remotes, limit } = this, opened = this.opened;
    const loadKey = JSON.stringify([context, opened]);
    if (this.loading?.key === loadKey) { this.again = this.again === "full" || full ? "full" : "status"; return; }
    // Each load has its own id: opening a repository and coming back can't revive an older one.
    const id = this.loadSeq = (this.loadSeq ?? 0) + 1;
    this.loading = { key: loadKey, id }; this.again = null;
    const stale = () => this.loadSeq !== id || this.key() !== context;
    cx.spawn(async (cx) => {
      try {
        if (full || !this.root) {
          const read = await readFolder(opened ?? cwd, on, { all, remotes, limit });
          if (stale()) return;
          if (read.state === "norepo") {
            if (opened || this.diffFile) { this.state = "error"; this.error = `${tilde(opened ?? cwd, on)} isn't a git repository any more.`; return; }
            await this.scan(cwd, on, stale, cx, timer); return;
          }
          if (!opened) this.workspace = null;
          if (!on) this.watch(read.root, context, cx);
          // A second look that finds nothing new leaves the table as it is.
          const shown = this.state === "ready" || this.state === "empty";
          // An open diff reads again regardless: more edits to a modified file keep its status.
          if (shown && read.signature === this.signature && read.scope === this.scope && read.statusRaw === this.statusRaw) { this.loadFileDiff(cx); return; }
          Object.assign(this, read);
          this.changes.follow(this.root, this.on);
        } else {
          const status = await exec("git", [...READ, ...STATUS], { cwd: this.root, on: this.on });
          if (stale()) return;
          const changes = changesOf(status);
          if (changes.statusRaw === this.statusRaw) { this.loadFileDiff(cx); return; }
          Object.assign(this, changes);
        }
        this.build();
        this.loadFileDiff(cx);
        if (this.selected === UNCOMMITTED && this.details) this.loadDetails(this.commits[0], cx);
      } catch (e) {
        if (!stale()) { this.state = "error"; this.error = String(e?.message ?? e); }
      } finally {
        if (this.loading?.id === id) {
          this.loading = null; cx.notify();
          if (this.again) this.refresh(cx, this.again === "full");
        }
      }
    });
  }

  // Manygit: find the repositories under cwd, then read each one's status.
  async scan(cwd, on, stale, cx, timer) {
    const depth = depthSetting();
    if (timer && this.state === "norepo" && this.cwd === cwd) return;
    if (unsearched(cwd, on ? null : home())) { this.reset(); Object.assign(this, { state: "norepo", cwd, on, skipped: true }); return; }
    const found = await exec("find", findArgs(cwd, depth), { on }).catch(() => ({ stdout: "" }));
    if (stale()) return;
    const repos = parseFound(cwd, found.stdout);
    if (!repos.length) { this.reset(); Object.assign(this, { state: "norepo", cwd, on }); return; }
    // The same list keeps its rows' statuses while they're read again.
    const same = this.workspace?.root === cwd, statuses = same ? this.statuses : new Map();
    if (!same) this.reset();
    this.workspace = { root: cwd, depth, repos }; this.statuses = statuses; this.cwd = cwd; this.on = on; this.state = "workspace";
    if (!on) { this.watching = "workspace"; this.watchRepos(repos, cx); }
    cx.notify();
    await pool(repos, 8, (repo) => this.readStatus(repo.path, on, stale, cx));
  }

  // on: the machine the list was read on, never whatever the panel shows by the time it runs.
  async readStatus(path, on, stale, cx) {
    if (stale()) return;
    const st = await readRepo(path, on, tagsShown(), this.trusted.has(path)).catch((e) => ({ error: String(e?.message ?? e) }));
    if (stale() || !this.workspace) return;
    if (JSON.stringify(st) !== JSON.stringify(this.statuses.get(path))) { this.statuses.set(path, st); cx.notify(); }
  }

  // A commit, checkout or fetch in any listed repository updates its row (local
  // folders). One loop per repository, whoever asks: opening one and coming back
  // keeps them, and the loop of a repository no longer listed ends at its next change.
  watchRepos(repos, cx) {
    for (const { path } of repos) {
      if (this.watched.has(path)) continue;
      this.watched.add(path);
      cx.spawn(async (cx) => {
        try {
          for (;;) {
            const paths = await watchFolder(`${path}/.git`), ws = this.workspace;
            if (!ws || this.on || !ws.repos.some((r) => r.path === path)) break;
            const root = ws.root;
            if (paths.some((p) => isRefChange(p.replace(/\\/g, "/")) || /[/\\]index$/.test(p))) await this.readStatus(path, null, () => this.workspace?.root !== root, cx);
          }
        } catch {} // a worktree's .git is a file: its row updates with the list
        this.watched.delete(path);
      });
    }
  }

  // Manygit's fetch: every repository with a remote, 8 at a time, each row
  // updated as its fetch ends. It goes on in the background if you open a repository.
  fetchEvery(cx) {
    const ws = this.workspace;
    if (!ws || this.fetchAll?.root === ws.root) return;
    const repos = ws.repos.filter((r) => fetchable(this.statuses.get(r.path))), on = this.on;
    const run = this.fetchAll = { root: ws.root, done: 0, total: repos.length, failed: 0 };
    const stale = () => this.workspace?.root !== run.root;
    cx.spawn(async (cx) => {
      await pool(repos, 8, async (r) => {
        const out = await exec("env", FETCH, { cwd: r.path, on }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
        if (out.code === 0) this.fetchErrors.delete(r.path);
        else { run.failed++; this.fetchErrors.set(r.path, (out.stderr || "git fetch failed").trim().split("\n").pop()); }
        run.done++;
        await this.readStatus(r.path, on, stale, cx);
        cx.notify();
      });
      if (this.fetchAll === run) this.fetchAll = null;
      const repositories = (n) => `${n} ${n === 1 ? "repository" : "repositories"}`;
      notify(run.failed ? { title: `Fetched ${run.total - run.failed} of ${repositories(run.total)}`, body: "The failed ones show git's error on their row.", level: "warning" }
        : { title: `Fetched ${repositories(run.total)}`, level: "success", timeout: 3000 });
      cx.notify();
    });
    cx.notify();
  }

  // A row's right-click: its remotes and the machine's agents are read first
  // (one quick git call), then the menu opens at the pointer.
  repoMenu(r, cx) {
    const st = this.statuses.get(r.path), on = this.on, where = on ?? "";
    cx.spawn(async (cx) => {
      const [remotes, agents] = await Promise.all([
        exec("git", REMOTES, { cwd: r.path, on }).then((o) => parseRemotes(o.stdout)).catch(() => []),
        // Herdr's + menu keeps the same list: use it at once rather than wait for the shell.
        this.agents.get(where) ?? shared("new-menu.agents")?.[where] ?? knownAgents({ on }).catch(() => []),
      ]);
      const installed = agents.filter((a) => a.installed);
      this.agents.set(where, agents);
      const web = webUrl((remotes.find((x) => x.name === "origin") ?? remotes[0])?.url ?? "");
      const ctx = { root: r.path, on, current: st?.detached ? null : st?.branch ?? null, head: st?.head ?? null, branches: [], remotes: remotes.map((x) => x.name) };
      const target = { kind: "repo", path: r.path, status: st, agents: installed, web };
      openOverlay({ mod: "git", kind: "popup", at: "pointer", width: 268, height: menuHeight(menuFor(target, ctx)), props: { role: "menu", target, ctx } });
      // Ask again in the background, so a newly installed agent shows next time.
      knownAgents({ on }).then((a) => this.agents.set(where, a)).catch(() => {});
    });
  }

  open(path, cx) {
    this.trusted.add(path); // opening it is the person's go-ahead (see RISKY)
    const { workspace, statuses, cwd, on } = this;
    this.reset(); Object.assign(this, { workspace, statuses, cwd, on, opened: path, state: "loading" });
    this.refresh(cx); cx.notify();
  }

  back(cx) {
    const { workspace, statuses, cwd, on } = this;
    this.reset(); Object.assign(this, { workspace, statuses, cwd, on, state: "workspace" });
    this.refresh(cx); cx.notify();
  }

  build() {
    const commits = withUncommitted(this.base, this.files.length, this.head);
    const { rows, width } = layoutLanes(commits);
    this.commits = commits; this.rows = rows; this.lanes = width;
    this.labels = new Map(commits.map((c) => [c.hash, labelsOf(c, this.remotes)]));
    this.index = new Map(commits.map((c, i) => [c.hash, i]));
    this.ctx = { root: this.root, on: this.on, current: this.current, head: this.head, branches: this.branches, remotes: this.remoteNames,
      upstream: this.upstream, ahead: this.ahead, behind: this.behind };
    this.state = commits.length ? "ready" : "empty"; this.error = null;
    if (this.selected && !this.index.has(this.selected)) { this.selected = null; this.details = null; }
  }

  // Ref moves reload the history; other edits only the uncommitted row, at most every 1.5 s.
  watch(root, context, cx) {
    if (this.watching === root) return;
    this.watching = root;
    const token = this.watchToken;
    const loop = (dir, gitDir) => cx.spawn(async (cx) => {
      try {
        while (token === this.watchToken) {
          // Windows reports backslashes; the ref checks read slashes.
          const paths = (await watchFolder(dir)).map((p) => p.replace(/\\/g, "/"));
          if (token !== this.watchToken) return;
          if (paths.some((p) => (gitDir || inGitDir(p)) && (isRefChange(p) || isOperationChange(p)))) this.refresh(cx, true);
          else if (paths.some((p) => (!gitDir && !inGitDir(p)) || isIndexChange(p))) this.statusSoon(cx);
        }
      } catch { if (token === this.watchToken) this.watching = null; }
    });
    loop(root, false);
    // A linked worktree keeps its refs in the main checkout's .git.
    cx.spawn(async (cx) => {
      const common = (await exec("git", [...READ, "rev-parse", "--git-common-dir"], { cwd: root })).stdout.trim();
      const dir = /^([a-zA-Z]:)?[\\/]/.test(common) ? common : `${root}/${common}`;
      if (token === this.watchToken && this.key() === context && !dir.startsWith(`${root}/`)) loop(dir, true);
    });
  }

  statusSoon(cx) {
    if (this.statusTimer) return;
    this.statusTimer = true;
    cx.timer.after(Math.max(0, 1500 - (Date.now() - (this.lastStatus ?? 0))), (cx) => {
      this.statusTimer = false; this.lastStatus = Date.now(); this.refresh(cx, false);
    });
  }

  loadMore(cx) { this.limit += PAGE; this.refresh(cx); cx.notify(); }
  setScope(all, cx) { if (this.all !== all) { this.all = all; this.limit = PAGE; this.refresh(cx); } cx.notify(); }
  setRemotes(cx) { this.remotes = !this.remotes; this.refresh(cx); cx.notify(); }

  graphWidth() { return this.cols.graph ? this.clampColumn("graph", this.cols.graph) : Math.min(Math.max(GRAPH_MIN, PAD * 2 + this.lanes * LANE), this.graphMax); }
  trailing() { return this.wide ? ["date", "author", "hash"] : ["date"]; }

  clampColumn(key, w) {
    const { min, max = (this.width ?? Infinity) * 0.7 } = COLUMNS[key];
    return Math.round(Math.max(min, Math.min(max, w)));
  }

  startDrag(key, e, cx) {
    cx.stop_propagation();
    if (e.click_count < 2) { this.drag = { key, x: e.position.x, from: key === "graph" ? this.graphWidth() : this.cols[key] }; return; }
    if (this.cols[key] !== COLUMNS[key].width) { this.cols = { ...this.cols, [key]: COLUMNS[key].width }; this.saveColumns(); cx.notify(); }
  }

  moveDrag(e, cx) {
    const d = this.drag;
    if (!d) return;
    if (d.key === "split") {
      const room = Math.max(1, (this.bodyH ?? 600) - DIVIDER);
      const split = Math.max(SPLIT.min, Math.min(SPLIT.max, d.from + (e.position.y - d.y) / this.unit() / room));
      if (split !== this.split) { this.split = split; d.moved = true; cx.notify(); }
      return;
    }
    const w = this.clampColumn(d.key, d.from + COLUMNS[d.key].side * (e.position.x - d.x) / this.unit());
    if (w !== this.cols[d.key]) { this.cols = { ...this.cols, [d.key]: w }; d.moved = true; cx.notify(); }
  }

  endDrag(cx) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.moved) { if (d.key === "split") localStorage.setItem("split", String(this.split)); else this.saveColumns(); }
    cx.notify();
  }

  saveColumns() { this.seenCols = JSON.stringify(this.cols); setShared("git-graph.columns", this.cols); }
  // Where the description column ends: labels past it are clipped, so not clickable.
  labelLimit() {
    if (!this.width) return Infinity;
    return this.width - 2 - 10 - this.trailing().reduce((n, k) => n + this.cols[k] + LABEL.GAP, 0);
  }
  // Pointer positions come in window units; layout sizes are these units times the zoom.
  unit() { return this.scale ?? settings().zoom ?? 1; }

  // A row is a whole number of screen pixels (21.6 at zoom 0.9 leaves hairline gaps between rows): rowPx is that,
  // rowH the same in the units an element's h() takes (the zoom scales it back).
  rowPx() { return Math.max(1, Math.round(ROW * (settings().zoom ?? 1))); }
  rowH() { return this.rowPx() / (settings().zoom ?? 1); }
  // The list's row height: units where Herdr zooms lists (rowH, still a whole number
  // of pixels once zoomed), screen pixels before.
  listRow() { return listsZoom() ? this.rowH() : this.rowPx(); }
  // What the lines' coordinates are multiplied by: nothing where Herdr zooms them itself.
  pathScale() { return listsZoom() ? 1 : this.unit(); }

  // A left press, then on release the list names the row: together, a click on a label.
  clicked(key, cx) {
    const press = this.press; this.press = null;
    if (key === "more") return this.loadMore(cx);
    const commit = this.commits[this.index.get(key)];
    if (!commit) return;
    if (press?.count >= 2) {
      const hit = hitLabel(this.labels.get(key), press.x, this.graphWidth(), this.labelLimit());
      if (hit) this.checkout(hit.part, cx);
      return;
    }
    this.pick(commit, cx);
  }

  checkout(part, cx) {
    const ctx = this.ctx;
    if (part.kind === "branch" && part.name !== ctx.current) cx.spawn(async () => { await perform({ type: "checkout", name: part.name }, {}, ctx); });
    else if (part.kind === "remote") {
      const branch = part.name.slice(part.name.indexOf("/") + 1);
      if (ctx.branches.includes(branch)) { if (branch !== ctx.current) cx.spawn(async () => { await perform({ type: "checkout", name: branch }, {}, ctx); }); }
      else openDialog({ type: "checkoutRemote", name: part.name, remote: part.name.slice(0, part.name.indexOf("/")), branch }, ctx);
    }
  }

  contextMenu(key, e, cx) {
    const commit = this.commits[this.index.get(key)];
    if (!commit || !this.ctx) return;
    if (e.bounds?.height) this.scale = e.bounds.height / this.rowH();
    const x = (e.local_position?.x ?? 0) / this.unit();
    const hit = commit.uncommitted ? null : hitLabel(this.labels.get(key), x, this.graphWidth(), this.labelLimit());
    const target = commit.uncommitted ? { kind: "uncommitted", commit: brief(commit), staged: this.files.some((f) => f.staged) }
      : hit && hit.part.kind !== "head" ? { kind: hit.part.kind, name: hit.part.name, commit: brief(commit) }
      : { kind: "commit", commit: brief(commit) };
    this.region = "bottom"; this.cur.graph = { id: key, index: this.index.get(key) };
    this.menu(target, "pointer");
  }

  // A row's menu; `at` is where (the pointer, or for a key the cursor's half of the panel).
  // Its popup closing sends "focus" back: the keyboard stays in this region.
  menu(target, at) {
    this.keepRegion = true;
    openOverlay({ mod: "git", kind: "popup", at, width: 268, height: menuHeight(menuFor(target, this.ctx)), props: { role: "menu", target, ctx: this.ctx } });
  }

  // m on a commit: the menu its right-click opens on the row (not on a label).
  commitMenu(commit) {
    if (!this.ctx) return;
    this.menu(commit.uncommitted ? { kind: "uncommitted", commit: brief(commit), staged: this.files.some((f) => f.staged) } : { kind: "commit", commit: brief(commit) }, this.menuAt("bottom"));
  }

  pick(commit, cx) {
    this.region = "bottom"; this.cur.graph = { id: commit.hash, index: this.index.get(commit.hash) };
    if (this.selected === commit.hash) { this.selected = null; this.details = null; cx.notify(); return; }
    this.show(commit, cx);
    this.handle.focus();
    cx.notify();
  }

  // The details pane takes the list's bottom: the picked row scrolls back into what's left.
  show(commit, cx) { this.commitFolders.clear(); this.selected = commit.hash; this.details = null; this.scroll.scroll_to_item(this.index.get(commit.hash)); this.loadDetails(commit, cx); }

  loadDetails(commit, cx) {
    const hash = commit.hash, git = (args) => exec("git", [...READ, ...args], { cwd: this.root, on: this.on });
    const key = `${this.on}\0${this.root}\0${hash}`, known = !commit.uncommitted && this.commitDetails.get(key);
    if (known) { this.details = known; return; }
    cx.spawn(async (cx) => {
      try {
        let details;
        if (commit.uncommitted) {
          const numstat = this.head ? await git(["diff", "--no-renames", "--no-ext-diff", "--numstat", "-z", "HEAD"]) : { stdout: "" };
          const stats = joinFiles(this.files.map((f) => `${f.status}\0${f.path}\0`).join(""), numstat.stdout);
          details = { files: stats.slice(0, 500), more: Math.max(0, stats.length - 500) };
        } else {
          const args = fileArgs(commit);
          const [body, status, numstat] = await Promise.all([git(["show", "-s", "--format=%an%x1f%ae%x1f%cn%x1f%ct%x1f%B", hash]), git(args.status), git(args.numstat)]);
          if (body.code !== 0) throw new Error(body.stderr.trim());
          const [author, email, committer, committed, message] = body.stdout.split("\x1f");
          const files = joinFiles(status.stdout, numstat.stdout);
          details = { author, email, committer, committed: Number(committed), message: (message ?? "").trim(), files: files.slice(0, 500), more: Math.max(0, files.length - 500) };
          keep(this.commitDetails, key, details, DETAILS);
        }
        if (this.selected === hash) this.details = details;
      } catch (e) { if (this.selected === hash) this.details = { error: String(e?.message ?? e) }; }
      cx.notify();
    });
  }

  openDiff(commit, file) {
    openDiffTab(`${file.path.split("/").pop()} (diff)`, "git-graph", {
      folder: this.root,
      on: this.on,
      diffFile: file.path,
      diffKind: commit.uncommitted ? "worktree" : "commit",
      diffHash: commit.uncommitted ? null : commit.hash,
    });
  }

  // Staged compares the index to HEAD. Changes compares the worktree to the index.
  openFile(file, group) {
    if (!this.root) return;
    const name = file.path.replace(/\/$/, "").split("/").pop();
    openDiffTab(`${name} (${group === "staged" ? "staged" : "diff"})`, "git", {
      folder: this.root, on: this.on, diffFile: file.path, group,
    });
  }

  // Reads the open file's diff again (after any refresh). Hunk buttons only for a
  // modified text file: its status in the group as it is now.
  loadFileDiff(cx) {
    const d = this.diffFile;
    if (!d || !this.root) return;
    const full = Boolean(this.fullFile);
    const { root, on } = this, seq = this.fileDiffSeq = (this.fileDiffSeq ?? 0) + 1;
    const { staged, changes, conflicts } = this.groups;
    const file = (d.group === "staged" ? staged : [...conflicts, ...changes]).find((f) => f.path === d.path);
    cx.spawn(async (cx) => {
      let text = null, rows;
      try {
        if (file?.untracked) {
          const content = await readTextFile(`${root}/${file.path}`, { on }).catch(() => null);
          rows = content === null || content.includes("\0") ? [{ kind: "", text: "Binary or unreadable file" }]
            : diffRows(`@@ -0,0 +1 @@\n${(full ? content : content.slice(0, 400000)).replace(/\n$/, "").split("\n").map((l) => `+${l}`).join("\n")}`, full);
        } else {
          const args = HUNK_DIFF[d.group === "staged" ? "staged" : "unstaged"];
          // shortcut: files longer than a million lines can still have gaps in full-file mode.
          const diff = full ? args.map((arg) => arg === "-U3" ? "-U1000000" : arg) : args;
          const r = await exec("git", [...diff, d.path], { cwd: root, on });
          if (r.code !== 0) throw new Error(r.stderr.trim());
          text = r.stdout;
          rows = diffRows(text, full) ?? [{ kind: "", text: !file ? (d.group === "staged" ? "Nothing staged in this file now." : "No changes left in this file.") : text.includes("Binary files") ? "Binary file changed" : "No text changes" }];
        }
      } catch (e) { rows = [{ kind: "", text: `Can't show this diff: ${e?.message ?? e}` }]; }
      if (seq !== this.fileDiffSeq) return;
      let hunk = -1;
      for (const r of rows) if (r.kind === "@") r.hunk = ++hunk;
      const splitRows = splitDiffRows(rows) ?? [];
      const firstHunkHeader = rows.find((r) => r.kind === "@")?.text ?? "";
      const hunkMatch = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(firstHunkHeader);
      const firstChanged = rows.find((r) => r.kind === "+")?.number
        ?? splitRows.find((r) => r.kind === "pair" && (r.right || r.left))?.line
        ?? (hunkMatch ? Number(hunkMatch[1]) : 1);
      this.fileDiff = { text, rows, splitRows, firstLine: firstChanged,
        hunks: !full && file?.status === "M" && !file.untracked && text !== null && hunk >= 0,
        width: rows.reduce((width, r) => Math.max(width, r.text.length * 6.6 + 60 + (r.kind === "@" ? 2 * (HUNK_BUTTON.w + HUNK_BUTTON.gap) : 0)), 300) };
      cx.notify();
    });
  }

  hunkButtons() { return this.diffFile?.group === "staged" ? ["Unstage hunk"] : ["Stage hunk", "Discard hunk"]; }

  // A click on an @@ row hits a hunk action pill; double-clicking any diff line opens File Editor at that line.
  hunkClicked(key, cx) {
    const press = this.diffPress; this.diffPress = null;
    const fd = this.fileDiff, d = this.diffFile;
    if (!fd || !d) return;
    const activeRows = this.diffSplit ? fd.splitRows : fd.rows;
    const row = activeRows?.[Number(key)];
    if (!row) return;
    const rowLine = row.kind === "pair"
      ? (row.line ?? row.right?.number ?? row.left?.number ?? null)
      : (row.newLine ?? row.oldLine ?? row.newStart ?? row.number ?? null);
    if (rowLine) this.lastClickedDiffLine = rowLine;
    if (press?.count >= 2 && row.kind !== "@") {
      openFileInEditor({ root: this.root, on: this.on, path: d.path, line: rowLine ?? fd.firstLine ?? 1 });
      return;
    }
    if (!fd.hunks || row.kind !== "@" || !press || !this.ctx) return;
    const slot = Math.floor((press.x - HUNK_BUTTON.x) / (HUNK_BUTTON.w + HUNK_BUTTON.gap));
    const label = this.hunkButtons()[slot];
    if (!label || press.x - HUNK_BUTTON.x - slot * (HUNK_BUTTON.w + HUNK_BUTTON.gap) > HUNK_BUTTON.w) return;
    const type = { "Stage hunk": "stageHunk", "Unstage hunk": "unstageHunk", "Discard hunk": "discardHunk" }[label];
    let patch;
    try { patch = patchFor(fd.text, row.hunk); } catch { return; }
    this.changes.act({ type, path: d.path, patch }, cx);
  }

  // ---- the keyboard (crew-kit DESIGN.md "Keyboard")

  // "focus" (⌘G, ⌘⌥ arrows, a popup over the panel closing): the panel takes the keyboard.
  // From outside it lands on the changes (the graph when the tree is clean); back from a
  // popup it opened itself, it stays where it was.
  focusIn() {
    if (!this.keepRegion) this.region = null;
    this.keepRegion = false;
    this.handle.focus();
  }

  // The panel’s keyboard moves between changes and history.
  regions() {
    if (this.state !== "ready" && this.state !== "empty") return [];
    return ["changes", ...(this.state === "ready" ? ["graph"] : [])];
  }

  kbRegion() {
    const [top, bottom] = this.regions();
    if (!top) return null;
    if (this.region === "bottom" && bottom) return bottom;
    if (this.region === "changes") return top;
    const { staged, changes, conflicts } = this.groups;
    return bottom && !staged.length && !changes.length && !conflicts.length ? bottom : top;
  }

  // Where a menu opened by key goes: over the cursor's half, at the panel's spot in the window
  // (known once the pointer has crossed the panel), else at the pointer.
  menuAt(region) {
    const o = this.origin, u = this.unit();
    if (!o) return "pointer";
    return { x: o.x + 16 * u, y: o.y + (region === "changes" ? 42 + 44 : 42 + this.topHeight() + DIVIDER + 60) * u };
  }

  toggleCommitFilter(cx, forceOpen = null) {
    const next = forceOpen !== null ? forceOpen : !this.commitFilterOpen;
    this.commitFilterOpen = next;
    if (!next) {
      this.commitFilter = "";
      this.commitFilterInput.set_value("");
    } else {
      this.commitFilterInput.focus();
      cx?.timer?.after?.(20, () => this.commitFilterInput?.focus());
    }
    cx.notify();
  }

  onKey(e, cx) {
    const done = () => { cx.stop_propagation(); cx.notify(); };
    if (this.branchList) { if (e.key === "escape") { this.branchList.close(cx); cx.stop_propagation(); } return; }
    if (this.changes.typing || this.changes.filtering || this.commitFiltering) {
      if (e.key === "escape") {
        if (this.changes.filtering) this.changes.toggleFilter(cx, false);
        if (this.commitFiltering) this.toggleCommitFilter(cx, false);
        this.region = this.commitFiltering ? "bottom" : "changes";
        this.handle.focus();
        done();
      }
      return;
    }
    const m = e.modifiers ?? {};
    if (m.platform || m.control || m.alt) return; // chords stay Herdr's
    if (e.key === "escape") {
      // Esc closes the dropdown, the commit details, goes back to the Manygit list, then to the terminal.
      if (this.picking) this.picking = false;
      else if (this.selected) { this.selected = null; this.details = null; } else if (this.opened) this.back(cx);
      else { this.region = null; this.keepRegion = false; K.backToTerminal(); }
      return done();
    }
    const regions = this.regions(), region = this.kbRegion();
    if (!region) return;
    if (e.key === "tab" || e.key === "1" || e.key === "2") {
      const to = e.key === "1" ? regions[0] : e.key === "2" ? regions[1] : regions[(regions.indexOf(region) + 1) % regions.length];
      if (to) this.region = to === "changes" ? "changes" : "bottom";
      return done();
    }
    this.region = region === "changes" ? "changes" : "bottom";
    if (region === "changes") this.changesKey(e, cx);
    else this.graphKey(e, cx);
  }

  // The changes: ↑↓ move, ⏎ the file's diff (a header folds), Space / ← → fold, s u d as the
  // row's hover buttons (discard asks first, as it does), c the message, m the git menu.
  changesKey(e, cx) {
    const c = this.changes, items = c.items();
    const index = follow(items.map((x) => x.id), this.cur.changes), item = items[index];
    const fold = (group, want) => { c.collapsed[group] = want ?? !c.collapsed[group]; this.cur.changes = { id: `h:${group}`, index }; };
    const foldDir = (dir, want) => {
      if (want === true) c.collapsedFolders.add(dir.key);
      else if (want === false) c.collapsedFolders.delete(dir.key);
      else if (c.collapsedFolders.has(dir.key)) c.collapsedFolders.delete(dir.key);
      else c.collapsedFolders.add(dir.key);
      this.cur.changes = { id: `d:${dir.key}`, index };
      cx.notify();
    };
    const keys = Object.fromEntries(changeKeys(item).map(({ key, action }) => [key, () => {
      if (action.type === "resolve") { this.keepRegion = true; c.markResolved(action.file, cx); return; }
      if (dialogFor(action, this.ctx)) this.keepRegion = true;
      c.act(action, cx);
    }]));
    keys.c = () => c.input.focus();
    keys.m = () => { this.keepRegion = true; c.openMenu(this.menuAt("changes")); };
    keys["/"] = () => c.toggleFilter(cx, true);
    if (item?.file && item.file.status !== "D") keys.o = () => c.editInEditor(item.file);
    K.navKey(e, cx, {
      count: items.length, index,
      set: (i) => { if (i === index) return; const x = items[i]; this.cur.changes = { id: x.id, next: items[i + 1]?.id, index: i }; },
      enter: item && (() => (item.file ? this.openFile(item.file, item.group) : item.dir ? foldDir(item.dir) : fold(item.group))),
      space: item && (() => (item.dir ? foldDir(item.dir) : fold(item.group))),
      left: item && (() => (item.dir ? foldDir(item.dir, true) : fold(item.group, true))),
      right: item && (() => (item.dir ? foldDir(item.dir, false) : fold(item.group, false))),
      keys,
    });
  }

  // The graph: ↑↓ move (the details follow while open), ⏎ the commit's details (or more commits), m its menu.
  graphKey(e, cx) {
    const ids = [...this.commits.map((x) => x.hash), ...(this.hasMore ? ["more"] : [])];
    const index = follow(ids, this.cur.graph), commit = this.commits[index];
    K.navKey(e, cx, {
      count: ids.length, index,
      set: (i) => {
        this.cur.graph = { id: ids[i], index: i }; this.scroll.scroll_to_item(i);
        const to = this.commits[i];
        if (to && this.selected && this.selected !== to.hash) this.show(to, cx);
      },
      enter: () => (commit ? this.pick(commit, cx) : index >= 0 && this.loadMore(cx)),
      keys: { ...(commit ? { m: () => this.commitMenu(commit) } : {}), "/": () => this.toggleCommitFilter(cx, true) },
    });
  }

  // ---- the divider

  startSplit(e, cx) {
    cx.stop_propagation();
    if (e.click_count >= 2) { this.split = SPLIT.initial; localStorage.setItem("split", String(this.split)); cx.notify(); return; }
    this.drag = { key: "split", y: e.position.y, from: this.split };
  }

  topHeight() { return Math.round(this.split * Math.max(0, (this.bodyH ?? 600) - DIVIDER)); }

  // ---- drawing

  graphCell(row, commit, colors, t, width) {
    const x = (lane) => PAD + lane * LANE + LANE / 2, y = (v) => v * this.rowH(), paths = new Map();
    // Elements are scaled by the zoom; before Herdr 0.1.12 a list's paint_path wasn't, so the lines scale to match the dots.
    const z = this.pathScale(), px = (lane) => x(lane) * z, py = (v) => y(v) * z;
    // One stroked path per color: a row is a handful of paints, however many lanes cross it.
    for (const [a, ya, b, yb, c, dashed] of row.segments) {
      const color = dashed ? t.dim : colors[c % colors.length], key = `${color}${dashed ? "-" : ""}`;
      let p = paths.get(key)?.p ?? (dashed ? PathBuilder.stroke(1.5 * z).dash_array([3 * z, 3 * z]) : PathBuilder.stroke(1.5 * z));
      p = p.move_to(px(a), py(ya));
      if (a === b) p = p.line_to(px(b), py(yb));
      else { const mid = (py(ya) + py(yb)) / 2; p = p.cubic_bezier_to(px(b), py(yb), px(a), mid, px(b), mid); }
      paths.set(key, { p, color });
    }
    const color = commit.uncommitted ? t.dim : colors[row.lane % colors.length];
    const dot = div().absolute().left(x(row.lane) - 4).top(this.rowH() / 2 - 4).size(8).rounded(4);
    return div().relative().flex_none().w(width).h(this.rowH()).overflow_hidden()
      .children([...paths.values()].map(({ p, color }) => window.paint_path(p.build(), color).absolute().top(0).left(0).size_full()))
      // HEAD is a ring, as in Git Graph; uncommitted changes a gray one.
      .child(commit.head || commit.uncommitted ? dot.bg(t.chrome).border(2).border_color(color) : dot.bg(color));
  }

  // What's checked out reads by a tinted fill and the lane's color as ink, not a solid pill: text on a
  // solid lane color (t.background as ink) vanishes once the window is see-through.
  label(label, color, t, mono) {
    const current = label.kind === "branch" && label.head;
    const edge = label.kind === "tag" ? t.ansi3 : label.kind === "head" ? t.accent : color;
    // A label wider than the column shrinks (its last part ellipsized) instead of being cut mid-border.
    // Only the last part gives way, so the parts before it stay where hitLabel expects them.
    const last = label.parts.length - 1;
    return h_flex().flex_shrink(1).min_w(0).max_w(label.width).h(18).rounded(5).border_1().border_color(edge).overflow_hidden()
      .when(current || label.kind === "head", (e) => e.bg(edge + "2e"))
      .children(label.parts.map((part, i) => {
        const fg = current || part.kind === "head" ? edge : part.kind === "tag" ? t.ansi3 : i > 0 ? t.muted : t.foreground;
        const glyph = part.kind === "branch" ? (part.head ? "check" : "branch") : part.kind === "tag" ? "tag" : "cloud";
        return h_flex().h_full().px(LABEL.PAD).gap(3).items_center().overflow_hidden()
          .when(i < last, (e) => e.w(part.width).flex_none()).when(i === last, (e) => e.flex_1().min_w(0))
          .when(i > 0, (e) => e.border_l(1).border_color(edge).bg(edge + "1f"))
          .when(Boolean(part.icon), (e) => e.child(svg(icon(glyph)).size(10).flex_none().text_color(fg)))
          .child(div().min_w(0).truncate().font_family(mono).text_size(LABEL.FONT).when(current, (e) => e.font_semibold()).text_color(fg).child(part.text));
      }));
  }

  row(i, t, colors, mono, width) {
    const commit = this.commits[i], row = this.rows[i], color = colors[row.lane % colors.length];
    // Merge commits are muted, as Git Graph does by default.
    const fg = commit.uncommitted ? t.muted : commit.parents.length > 1 ? t.dim : t.foreground, cursor = this.cursorAt(i);
    return h_flex().id(`c-${commit.hash}`).relative().w_full().h(this.rowH()).flex_none().pr(10).gap(LABEL.GAP).items_center().overflow_hidden()
      .when(commit.head, (e) => e.bg(color + "14")).when(this.selected === commit.hash || cursor, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .child(this.graphCell(row, commit, colors, t, width))
      // Labels and description clip together, so many labels never push the fixed columns out.
      .child(h_flex().flex_1().min_w(0).h_full().gap(LABEL.GAP).items_center().overflow_hidden()
        .children(this.labels.get(commit.hash).map((l) => this.label(l, color, t, mono)))
        .child(div().flex_1().min_w(0).truncate().text_color(fg).when(commit.head, (e) => e.font_semibold()).child(commit.subject)))
      .child(div().w(this.cols.date).flex_none().text_right().truncate().text_color(t.dim).child(commit.uncommitted ? "*" : ago(commit.time)))
      .when(this.wide, (e) => e
        .child(div().w(this.cols.author).flex_none().truncate().text_color(t.muted).child(commit.uncommitted ? "*" : commit.author))
        .child(div().w(this.cols.hash).flex_none().font_family(mono).text_size(11).text_color(t.dim).child(commit.uncommitted ? "*" : commit.hash.slice(0, 8))))
      .when(cursor, (e) => e.child(this.cursorRing(t)));
  }

  // The graph's cursor: over the row, so the lanes keep their full height.
  cursorAt(i) { return this.kbView?.region === "graph" && i === this.cur.graph.index; }
  cursorRing(t) { return div().absolute().inset_0().rounded(4).border_1().border_color(t.accent); }

  // A label in the header that opens something (the branch picker, the repository list): a Crew tag you can press.
  chip(id, glyph, text, tip, on, action, t) {
    return h_flex().id(id).min_w(0).flex_shrink(1).px(6).py(2).gap(4).items_center().rounded(4).border_1()
      .border_color(on ? t.accent : t.border).text_color(on ? t.foreground : t.muted).cursor_pointer()
      .hover((s) => s.border_color(on ? t.accent : t.input).text_color(t.foreground))
      // The branch chip opens a popup over itself: a tooltip there would sit on top of it.
      .when(id !== "graph-branch", (e) => e.tooltip(tip)).accessibility_label(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action)
      .child(svg(icon(glyph)).size(11).flex_none()).child(div().min_w(0).truncate().text_size(K.SIZE.micro).child(text));
  }

  // Crew's header: glyph · title · branch · count ............ sync · actions.
  header(t) {
    const ready = this.state === "ready" || this.state === "empty", ws = this.workspace;
    const where = this.current ?? (this.head ? `detached at ${this.head.slice(0, 8)}` : null);
    // Opened from the Manygit list: "‹ Manygit" goes back to it, the repository's name
    // drops the same rows down over the graph to switch to another.
    const repo = ws && this.opened ? ws.repos.find((r) => r.path === this.opened) : null;
    const settingsShown = this.state === "workspace" || (this.state === "norepo" && !this.skipped);
    // The count tag gives way first when the panel is narrow (the groups below count too).
    const n = this.state === "workspace" ? count(ws.repos.length, "repo") : ready && this.files.length && (this.width ?? 368) >= 340 ? count(this.files.length, "change") : null;
    const run = this.state === "workspace" && this.fetchAll?.root === ws.root ? this.fetchAll : null;
    return h_flex().h(42).flex_none().px(16).gap(8).items_center().border_b(1).border_color(t.border)
      .when(!repo, (e) => e.child(svg(icon("graph")).size(14).flex_none().text_color(t.muted))
        .child(div().flex_none().font_semibold().child("Git")))
      .when(Boolean(repo), (e) => e
        .child(h_flex().id("graph-back").h(26).ml(-6).pl(4).pr(6).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("Back to the repository list").accessibility_label("Back to the repository list")
          .on_click((_e, cx) => this.back(cx))
          .child(svg(icon("back")).size(14).flex_none().text_color(t.muted)).child(div().font_semibold().child("Git")))
        .child(this.chip("graph-repository", "folder", repo.name, "Switch repository", false, (ev, cx) => this.togglePicker(cx, ev), t)))
      .when(ready && Boolean(where), (e) => e.child(this.chip("graph-branch", this.current ? "branch" : "commit", where, "Switch branch", Boolean(this.branchList),
        (ev, cx) => this.toggleBranches(cx, ev), t)))
      .when(Boolean(n), (e) => e.child(K.tag(t, n)))
      .child(div().flex_1().min_w(0))
      // Fetch moved into the sync button's menu.
      .when(ready && Boolean(this.ctx), (e) => e.child(this.changes.syncButton(t)))
      .when(ready && Boolean(this.ctx), (e) => e.child(K.iconButton(t, "git-detailed-graph", "mods/git-graph/icons/expand.svg",
        () => this.openDetailedGraph(), { tip: "Detailed Git Graph", size: 13 })))
      .when(ready && Boolean(this.ctx), (e) => e.child(K.iconButton(t, "git-view-mode-header", this.changes.treeView ? "files" : "folder",
        (_e, cx) => this.changes.toggleViewMode(cx), { tip: this.changes.treeView ? "View as list" : "View as tree", size: 13 })))
      .when(Boolean(run), (e) => e.child(K.liveStatus(t, `${run.done}/${run.total}`, t.working)))
      .when(this.state === "workspace" && !run, (e) => e.child(K.iconButton(t, "graph-fetch-all", icon("fetch"), (_e, cx) => this.fetchEvery(cx), { tip: "Fetch all repositories" })))
      .when(this.state !== "nofolder", (e) => e.child(K.iconButton(t, "graph-refresh", icon("refresh"), (_e, cx) => this.refresh(cx), { tip: "Refresh" })))
      .when(settingsShown, (e) => e.child(K.iconButton(t, "graph-settings", icon("settings"), () => this.openSettings(), { tip: "Manygit settings" })));
  }

  openDetailedGraph() {
    const space = spaces().find((s) => s.active);
    const existing = space?.tabs?.find((t) => t.name === "Detailed Git Graph");
    if (existing) return run("tab.select", { id: existing.id });
    run("tab.new", {
      name: "Detailed Git Graph",
      mod: "git-graph",
      props: { folder: this.root || focused()?.cwd || space?.folder, on: this.on ?? space?.machine },
    });
  }

  openSettings() {
    openOverlay({ mod: "git", kind: "popup", at: "pointer", width: 240, height: 96, props: { role: "settings" } });
  }

  // Manygit's repository pane: grouped by folder, each row its branch, uncommitted
  // changes and how it stands against its upstream. A click opens its graph.
  repoRows(t) {
    const repos = this.workspace.repos, grouped = repos.some((r) => r.group);
    const rows = [];
    let height = 8;
    repos.forEach((r, i) => {
      if (grouped && r.group !== repos[i - 1]?.group) {
        rows.push(K.section(t, `graph-group-${i}`, r.group ? `${r.group}/` : "./").flex_none());
        height += 28;
      }
      rows.push(this.repoRow(r, i, grouped, t));
      height += 32;
    });
    return { rows, height };
  }

  workspaceList(t) {
    return v_flex().id(`${this.listId}-repos`).flex_1().min_h(0).p(8).text_size(K.SIZE.body).overflow_y_scrollbar().children(this.repoRows(t).rows);
  }

  // The dropdown under the header while a repository is open: at most 260px, scrolling.
  picker(t) {
    const { rows, height } = this.repoRows(t);
    return v_flex().id(`${this.listId}-picker`).h(Math.min(height, 260)).flex_none().p(4).overflow_y_scrollbar()
      .bg(t.surface).border_b(1).border_color(t.border).text_size(K.SIZE.body).children(rows);
  }

  // Opens the repository list as a popover under the repository chip.
  togglePicker(cx, ev = null) {
    const ws = this.workspace;
    if (!ws) return;
    const o = this.origin, u = this.unit();
    const at = ev?.position
      ? { x: Math.round(ev.position.x - 20 * u), y: Math.round(ev.position.y + 14 * u) }
      : o
        ? { x: Math.round(o.x + 16 * u), y: Math.round(o.y + 38 * u) }
        : "pointer";
    const repos = ws.repos ?? [];
    const statuses = [...(this.statuses?.entries() ?? [])];
    const grouped = repos.some((r) => r.group);
    const height = Math.min(340, Math.max(120, 56 + repos.length * 32 + (grouped ? 28 : 0)));
    this.keepRegion = true;
    openOverlay({
      mod: "git",
      kind: "popup",
      at,
      width: 300,
      height,
      props: { role: "repos", repos, statuses, opened: this.opened, root: ws.root },
    });
  }

  // The name with its status right after it, the branch on the right (as PR #2's
  // picker). Under a folder heading the row steps in, to read as inside it.
  repoRow(r, i, indent, t) {
    const st = this.statuses.get(r.path), fetchError = this.fetchErrors.get(r.path), sync = syncOf(st, fetchError), here = r.path === this.opened;
    // ↑ and ↓ as Herdr's Spaces list draws them (ansi2, ansi1); in sync shows nothing.
    const counts = ["ahead", "behind", "diverged"].includes(sync.kind) && !fetchError;
    const color = { loading: t.dim, untrusted: t.working, error: t.blocked, unpushed: t.ansi1, gone: t.ansi1, local: t.dim }[sync.kind];
    const label = counts || sync.kind === "ok" ? null : fetchError ? sync.text : { unpushed: "not pushed", error: "error" }[sync.kind] ?? sync.text;
    // A failure (reading it, or its last fetch) shows git's words where the branch goes.
    const problem = st?.error ?? fetchError;
    const branch = st && !problem ? (st.detached ? "detached" : st.branch) : null, tag = !problem && tagsShown() && st?.tag;
    // A Crew row: 16px gutter (a spinner while its status loads), the name, its state, the branch on the right.
    return h_flex().id(`graph-repo-${i}`).h(32).flex_none().pl(indent ? 16 : 8).pr(8).gap(8).items_center().rounded(8).cursor_pointer()
      .when(here, (e) => e.bg(t.selected)).hover((s) => s.bg(here ? t.selected : t.hover))
      .accessibility_label(here ? `${r.name}, open` : `Open ${r.name}`)
      .when(Boolean(st?.untrusted), (e) => e.tooltip(`Not read: its .git/config runs programs (${st.untrusted.join(", ")}). Click to open and read it.`))
      .on_click((_e, cx) => { if (here) { this.picking = false; cx.notify(); } else this.open(r.path, cx); })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); if (st && !st.error && !st.untrusted) this.repoMenu(r, cx); })
      .child(K.gutter(t, sync.kind === "loading" ? "working" : svg(icon("folder")).size(12).text_color(here ? t.accent : t.dim), t.dim))
      .child(div().min_w(0).truncate().text_size(K.SIZE.body).font_medium().text_color(here ? t.accent : t.foreground).child(r.name))
      .child(h_flex().flex_none().gap(4).items_center().text_size(K.SIZE.meta)
        .when(st?.dirty > 0, (e) => e.child(h_flex().mr(2).gap(4).items_center().text_color(t.blocked)
          .child(div().size(6).rounded(3).bg(t.blocked)).child(String(st.dirty))))
        .when(counts && st.ahead > 0, (e) => e.child(div().text_color(t.ansi2).child(`\u2191${st.ahead}`)))
        .when(counts && st.behind > 0, (e) => e.child(div().text_color(t.ansi1).child(`\u2193${st.behind}`)))
        .when(Boolean(label), (e) => e.child(div().text_color(color).child(label))))
      .child(div().flex_1())
      // The newest tag, just before the branch (Show tags).
      .when(Boolean(tag), (e) => e.child(h_flex().flex_none().max_w(120).gap(4).items_center().text_color(t.dim)
        .child(svg(icon("tag")).size(11).flex_none()).child(div().min_w(0).truncate().text_size(11).child(tag))))
      .when(Boolean(branch), (e) => e.child(h_flex().flex_none().max_w(200).gap(4).items_center().text_color(t.muted)
        .child(svg(icon("branch")).size(12).flex_none()).child(div().min_w(0).truncate().text_size(11).child(branch))))
      .when(Boolean(problem), (e) => e.child(div().flex_none().max_w(200).truncate().text_size(K.SIZE.meta).text_color(t.blocked).child(problem)));
  }


  // All | Current and Remotes, over the history.
  toggleGraphCollapsed(cx) {
    this.graphCollapsed = !this.graphCollapsed;
    try { localStorage.setItem("git-graph.collapsed", String(this.graphCollapsed)); } catch {}
    if (this.graphCollapsed && this.kbView?.region === "graph") {
      this.kbView = { region: "changes" };
    }
    cx.notify();
  }

  toolbar(t, collapsed = false) {
    const segment = (id, text, tip, on, action) => div().id(id).h(22).px(8).flex().items_center().rounded(4).cursor_pointer()
      .bg(on ? t.raised : t.background).text_color(on ? t.foreground : t.muted).when(on, (e) => e.border_1().border_color(t.border))
      .hover((s) => s.text_color(t.foreground)).tooltip(tip).accessibility_label(tip).on_click(action).child(text);
    const showFilter = !collapsed && (this.commitFilterOpen || Boolean(this.commitFilter.trim()));
    return v_flex().flex_none()
      .child(h_flex().h(36).flex_none().pl(16).pr(8).gap(8).items_center().when(!collapsed, (e) => e.border_b(1).border_color(t.border))
        .when(collapsed, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.toggleGraphCollapsed(cx)))
        .child(div().w(16).flex_none().flex().justify_center().text_color(t.muted).child(svg(icon("graph")).size(12)))
        .when(collapsed, (e) => e.child(div().text_size(K.SIZE.body).font_medium().text_color(t.muted).child("Graph")))
        .when(!collapsed, (e) => e
          .child(h_flex().p(2).gap(2).rounded(6).bg(t.background).border_1().border_color(t.border)
            .child(segment("graph-all", "All", "Every branch", this.all, (_e, cx) => this.setScope(true, cx)))
            .child(segment("graph-current", "Current", "The current branch only", !this.all, (_e, cx) => this.setScope(false, cx))))
          .child(h_flex().id("graph-remotes").min_w(0).h(26).px(8).gap(8).items_center().rounded(6).cursor_pointer().text_color(t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(this.remotes ? "Hide remote branches" : "Show remote branches")
            .accessibility_label("Show remote branches").on_click((_e, cx) => this.setRemotes(cx))
            .child(div().size(14).rounded(4).border_1().border_color(this.remotes ? t.accent : t.input).when(this.remotes, (e) => e.bg(t.accent)).flex().items_center().justify_center()
              .flex_none().when(this.remotes, (e) => e.child(svg(icon("check")).size(10).text_color(t.accent_foreground))))
            .child(div().min_w(0).truncate().child("Remotes"))))
        .child(div().flex_1())
        .when(!collapsed, (e) => e.child(K.iconButton(t, "graph-filter-toggle", "mods/file-editor/search.svg", (_e, cx) => this.toggleCommitFilter(cx),
          { tip: "Filter commits (/)", on: showFilter, size: 12 }).size(22)))
        .child(K.iconButton(t, "graph-collapse", collapsed ? "chevron-right" : "chevron-down", (_e, cx) => this.toggleGraphCollapsed(cx),
          { tip: collapsed ? "Expand graph" : "Collapse graph", size: 12 }).size(22)))
      .when(showFilter, (el) => el.child(
        h_flex().h(32).flex_none().px(8).gap(6).items_center().border_b(1).border_color(t.border).bg(t.surface)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_key_down((e, cx) => {
            if (e.key === "escape") {
              cx.stop_propagation();
              this.toggleCommitFilter(cx, false);
              this.handle.focus();
            }
          })
          .child(svg("mods/file-editor/search.svg").size(11).flex_none().text_color(t.dim))
          .child(Input.new(this.commitFilterInput).flex_1().h(24).px(6).rounded(4).border_1().border_color(this.commitFiltering || this.commitFilter.trim() ? t.accent : t.border).bg(t.background).text_size(K.SIZE.body).text_color(t.foreground))
          .child(K.iconButton(t, "graph-filter-clear", "mods/file-editor/close.svg", (_e, cx) => this.toggleCommitFilter(cx, false), { tip: "Clear commit filter", size: 10 }).size(20))
      ));
  }

  columns(t, width) {
    const head = (text, w) => div().when(w !== undefined, (e) => e.w(w).flex_none()).truncate().child(text);
    const titles = { date: "Date", author: "Author", hash: "Commit" };
    // Handles stand in for the rows' gaps, 1px wider each side.
    const handle = (key) => div().id(`graph-col-${key}`).w(LABEL.GAP + 2).mx(-1).h_full().flex_none().flex().justify_center().cursor_col_resize()
      .on_mouse_down("left", (e, cx) => this.startDrag(key, e, cx))
      .child(div().w(1).h_full().when(this.drag?.key === key, (e) => e.bg(t.accent)))
      .hover((s) => s.bg(t.border));
    return h_flex().h(24).flex_none().pr(10).items_center().border_b(1).border_color(t.border).text_size(11).text_color(t.dim)
      .child(head("Graph", width).pl(PAD)).child(handle("graph")).child(div().flex_1().min_w(0).child("Description"))
      .children(this.trailing().flatMap((k) => [handle(k), head(titles[k], this.cols[k]).when(k === "date", (e) => e.text_right())]));
  }

  list(t, mono) {
    const colors = laneColors(t), width = this.graphWidth();
    const filterQ = this.commitFilter.trim();
    const shownCommits = filterQ ? filterCommits(this.commits, filterQ) : this.commits;
    if (filterQ && shownCommits.length === 0) {
      return v_flex().flex_1().min_h(0).items_center().justify_center().gap(8).p(16)
        .child(div().text_size(K.SIZE.body).text_color(t.muted).child(`No loaded commits match "${filterQ}"`))
        .when(this.hasMore, (el) => el.child(K.button(t, "graph-filter-more", this.loading ? "Loading…" : `Load ${PAGE} more commits`,
          (_e, cx) => this.loadMore(cx), { small: true })));
    }
    const count = shownCommits.length + (this.hasMore ? 1 : 0);
    return div().flex_1().min_h(0).relative()
      .on_mouse_down("left", (e) => { this.press = { x: (e.local_position?.x ?? 0) / this.unit(), count: e.click_count }; })
      .child(v_virtual_list(this.listId, count, this.listRow(), (i) => shownCommits[i]?.hash ?? "more",
        (range, cx) => {
          if (!filterQ && range.end > shownCommits.length && this.hasMore && !this.loading && this.moreAsked !== this.limit) {
            this.moreAsked = this.limit;
            cx.spawn(async (cx) => this.loadMore(cx));
          }
          return Array.from({ length: range.end - range.start }, (_x, k) => range.start + k).map((i) => {
            if (i < shownCommits.length) {
              const origIdx = this.index.get(shownCommits[i].hash) ?? i;
              return this.row(origIdx, t, colors, mono, width);
            }
            return div().id("graph-more").relative().h(this.rowH()).flex_none().px(16).flex().items_center().text_color(t.accent).hover((s) => s.bg(t.hover))
              .when(this.cursorAt(i), (e) => e.bg(t.selected).child(this.cursorRing(t)))
              .child(this.loading ? "Loading more commits…" : `Load ${PAGE} more commits`);
          });
        })
        .on_item_click((key, cx) => this.clicked(key, cx))
        .on_item_secondary_click((key, e, cx) => this.contextMenu(key, e, cx))
        .track_scroll(this.scroll).size_full())
      .child(Scrollbar.vertical(this.listId).viewport_from_layout().absolute().inset_0());
  }

  detailsPane(t, mono) {
    const commit = this.commits[this.index.get(this.selected)], d = this.details;
    if (!commit) return div();
    const top = h_flex().h(36).flex_none().pl(16).pr(8).gap(8).items_center().border_b(1).border_color(t.border);
    const close = K.iconButton(t, "graph-details-close", "x", (_e, cx) => { this.selected = null; this.details = null; cx.notify(); }, { tip: "Close (Esc)", size: 12 }).size(22);
    const title = h_flex().gap(8).items_center().child(svg(icon(commit.uncommitted ? "diff" : "commit")).size(12).flex_none())
      .when(Boolean(commit.uncommitted), (e) => e.child("Uncommitted changes"))
      .when(!commit.uncommitted, (e) => e.child("Commit").child(div().font_family(mono).text_size(K.SIZE.meta).text_color(t.dim).child(commit.hash.slice(0, 8))));
    const body = v_flex().id("graph-details").flex_1().min_h(0).overflow_y_scrollbar().px(16).py(12).gap(4);
    const pane = (content) => v_flex().flex_none().h(this.detailsHeight()).border_t(1).border_color(t.border)
      .child(top.child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.muted).child(title)).child(close))
      .child(content);
    if (d?.error) return pane(body.child(div().text_color(t.blocked).child(d.error)));
    const meta = (k, v, color) => h_flex().gap(8).child(div().w(64).flex_none().text_color(t.dim).child(k)).child(div().min_w(0).truncate().text_color(color ?? t.muted).child(v));
    // The history already has the header: it shows at once, and what git adds lands below it.
    const head = commit.uncommitted ? body : body
      .child(div().pb(4).text_size(K.SIZE.title).font_semibold().child(commit.subject))
      .child(meta("Parents", commit.parents.map((p) => p.slice(0, 8)).join(", ") || "none").font_family(mono))
      .child(meta("Author", commit.author))
      .child(meta("Date", `${stamp(commit.time)} · ${ago(commit.time)}`));
    if (!d) return pane(head.child(div().pt(8).text_size(K.SIZE.meta).text_color(t.dim).child(commit.uncommitted ? "Loading…" : "Loading files…")));
    const tree = buildTree(d.files);
    compactTree(tree);
    const files = flattenTree(tree, commit.hash, this.commitFolders);
    const add = d.files.reduce((n, f) => n + f.add, 0), del = d.files.reduce((n, f) => n + f.del, 0);
    const lines = commit.uncommitted ? "" : d.message.split("\n").slice(1).join("\n").trim();
    return pane(head
      .when(Boolean(d.committer && d.committer !== d.author), (el) => el.child(meta("Committer", d.committer)))
      // Trailers (Co-Authored-By:, Signed-off-by:) are bookkeeping: dimmer and smaller than the message.
      .when(Boolean(lines), (el) => el.child(v_flex().pt(8).children(lines.split("\n").map((line) => /^[A-Za-z-]+: /.test(line)
        ? div().text_size(K.SIZE.meta).text_color(t.dim).child(line) : div().text_color(t.muted).child(line || " ")))))
      .child(h_flex().pt(8).pb(4).gap(8).items_center().text_size(K.SIZE.meta)
        .child(div().text_color(t.muted).child(count(d.files.length + d.more, "file")))
        .when(add > 0, (e) => e.child(div().text_color(t.ansi2).child(`+${add}`)))
        .when(del > 0, (e) => e.child(div().text_color(t.ansi1).child(`−${del}`))))
      .children(files.map((row, i) => {
        const indent = Math.min(row.depth * 14, 84);
        const line = h_flex().id(`gf-${i}`).h(28).mx(-8).flex_none().pl(8 + indent).pr(8).gap(8)
          .items_center().rounded(8).cursor_pointer().hover((s) => s.bg(t.hover));
        if (row.type === "dir") {
          return line.accessibility_label(`${row.collapsed ? "Expand" : "Collapse"} ${row.path}`)
            .on_click((_e, cx) => {
              if (row.collapsed) this.commitFolders.delete(row.key);
              else this.commitFolders.add(row.key);
              cx.notify();
            })
            .child(svg(K.ICON(row.collapsed ? "chevron-right" : "chevron-down")).size(12).flex_none().text_color(t.dim))
            .child(svg(icon("folder")).size(13).flex_none().text_color(t.muted))
            .child(div().min_w(0).truncate().child(row.name));
        }
        const f = row.file;
        return line.accessibility_label(`Open the diff of ${f.path} in a tab`)
          .on_click(() => this.openDiff(commit, f))
          .child(div().w(16).flex_none().text_center().text_size(K.SIZE.meta).font_semibold().text_color(statusColor(t, f.status)).child(f.status))
          .child(div().flex_1().min_w(0).truncate().font_medium().child(row.name))
          .when(f.add > 0, (e) => e.child(div().flex_none().text_size(K.SIZE.micro).text_color(t.ansi2).child(`+${f.add}`)))
          .when(f.del > 0, (e) => e.child(div().flex_none().text_size(K.SIZE.micro).text_color(t.ansi1).child(`−${f.del}`)))
          .when(f.status !== "D", (e) => e.child(K.iconButton(t, `gf-edit-${i}`, "mods/file-editor/file.svg", (ev) => {
            ev.stop_propagation();
            openFileInEditor({ root: this.root, on: this.on, path: f.path });
          }, { tip: "Open working file in editor", size: 12 }).size(22)));
      }))
      .when(d.more > 0, (e) => e.child(div().pl(24).text_size(K.SIZE.meta).text_color(t.dim).child(`and ${d.more} more`))));
  }

  // The details under the history: 320 as Git Graph draws it, less when the bottom half is short.
  detailsHeight() {
    const bottom = (this.bodyH ?? 600) - DIVIDER - this.topHeight();
    return Math.round(Math.max(120, Math.min(320, bottom - 34 - 24 - 48)));
  }

  // The workspace diff (Unified or Side-by-Side Split), with hunk buttons on each @@ row and Open in Editor.
  filePane(t, mono) {
    const d = this.diffFile, fd = this.fileDiff, id = `${this.diffId}-file`;
    const activeRows = this.diffSplit ? fd?.splitRows : fd?.rows;
    const labels = fd?.hunks ? this.hunkButtons() : [];
    const button = (label) => div().w(HUNK_BUTTON.w).h(16).flex_none().flex().items_center().justify_center().rounded(4).border_1()
      .border_color(label.startsWith("Discard") ? t.blocked + "66" : t.input).bg(label.startsWith("Discard") ? t.blocked + "22" : t.background)
      .text_size(K.SIZE.micro).font_medium().text_color(label.startsWith("Discard") ? t.blocked : t.foreground).child(label);
    const hunkHeader = (r) => labels.length
      ? h_flex().w_full().h(DIFF_ROW).flex_none().pl(HUNK_BUTTON.x).gap(HUNK_BUTTON.gap).items_center().bg(t.raised)
        .children(labels.map(button)).child(div().flex_1().min_w(0).pl(8).truncate().text_color(t.dim).child(r.text))
      : this.diffRow(r, t);
    const splitHalf = (cell) => !cell
      ? div().flex_1().min_w(0).h(DIFF_ROW).bg(t.surface)
      : h_flex().flex_1().min_w(0).h(DIFF_ROW).gap(8).pr(8)
        .when(cell.kind === "+", (e) => e.bg(t.ansi2 + "18"))
        .when(cell.kind === "-", (e) => e.bg(t.ansi1 + "18"))
        .child(div().w(34).flex_none().text_right().text_color(t.dim).child(cell.number === undefined ? "" : String(cell.number)))
        .child(div().flex_1().min_w(0).truncate().child(cell.text));
    const renderRow = (r) => {
      if (r.kind === "@") return hunkHeader(r);
      if (this.diffSplit && r.kind === "pair") {
        return h_flex().w_full().h(DIFF_ROW).flex_none().items_center()
          .child(splitHalf(r.left).border_r(1).border_color(t.border))
          .child(splitHalf(r.right));
      }
      return this.diffRow(r, t);
    };
    const slash = d.path.lastIndexOf("/");
    const setMode = (mode, cx) => {
      const wantSplit = mode === "split";
      if (wantSplit === this.diffSplit) return;
      this.diffSplit = wantSplit;
      try { localStorage.setItem("git.diffMode", wantSplit ? "split" : "unified"); } catch {}
      cx.notify();
    };
    return v_flex().flex_1().min_h(0)
      .child(h_flex().h(38).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(K.tag(t, d.group === "staged" ? "Staged" : "Changes"))
        .child(div().flex_none().max_w_full().truncate().font_family(mono).font_medium().text_color(t.foreground).child(d.path.slice(slash + 1)))
        .child(div().flex_1().min_w(0).truncate().font_family(mono).text_color(t.dim).child(slash >= 0 ? d.path.slice(0, slash) : ""))
        .child(div().flex_none().text_size(K.SIZE.micro).text_color(t.dim).child("Double-click line to edit"))
        .child(h_flex().p(2).gap(2).rounded(6).bg(t.background).border_1().border_color(t.border)
          .child(K.chip(t, "git-diff-unified", "Unified", { on: !this.diffSplit, tip: "Single-column unified diff", onClick: (_e, cx) => setMode("unified", cx) }))
          .child(K.chip(t, "git-diff-split", "Split", { on: this.diffSplit, tip: "Side-by-side split diff", onClick: (_e, cx) => setMode("split", cx) })))
        .child(K.button(t, "git-full-file", this.fullFile ? "Diff only" : "Full file", (_e, cx) => {
          this.fullFile = !this.fullFile;
          this.fileDiff = null;
          this.loadFileDiff(cx);
          cx.notify();
        }, { small: true, tip: this.fullFile ? "Show diff hunks and hunk actions" : "Show the whole file with changes highlighted" }))
        .child(K.button(t, "git-open-editor", "Open file", () => {
          openFileInEditor({ root: this.root, on: this.on, path: d.path, line: this.lastClickedDiffLine ?? fd?.firstLine ?? 1 });
        }, { small: true, tip: "Open this file in File Editor at the active hunk line" })))
      .child(div().flex_1().min_h(0).relative().font_family(mono).text_size(11)
        .when(!activeRows, (e) => e.child(div().p(12).text_color(t.dim).child("Loading diff…")))
        .when(Boolean(activeRows), (e) => e.child(div().id(`${id}-x`).size_full().when(!this.diffSplit, (x) => x.overflow_x_scrollbar())
            .child(div().w_full().when(!this.diffSplit, (x) => x.min_w(fd.width)).h_full()
              .on_mouse_down("left", (ev) => { this.diffPress = { x: (ev.local_position?.x ?? 0) / this.unit(), count: ev.click_count }; })
              .child(v_virtual_list(id, activeRows.length, DIFF_ROW, (i) => `${this.diffSplit ? "s" : "u"}-${i}`, (range) => activeRows.slice(range.start, range.end).map(renderRow))
                .on_item_click((key, cx) => this.hunkClicked(key.replace(/^[su]-/, ""), cx)).size_full())))
          .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0())));
  }

  // The changes and history share a draggable divider.
  body(t, mono) {
    const ready = this.state === "ready";
    const collapsed = Boolean(this.graphCollapsed);
    return v_flex().id(`${this.listId}-body`).flex_1().min_h(0).text_size(K.SIZE.body)
      .on_size_change((size, cx) => { const h = size.height / this.unit(); if (h !== this.bodyH) { this.bodyH = h; cx.notify(); } })
      .child(
        div().min_h(0)
          .when(!collapsed, (e) => e.h(this.topHeight()).flex_none())
          .when(collapsed, (e) => e.flex_1())
          .child(this.changes.render(t, { cursor: this.kbView?.region === "changes" ? this.cur.changes.id : null, top: this.top }))
      )
      .when(!collapsed, (e) => e.child(
        div().id("git-divider").h(DIVIDER).flex_none().cursor_row_resize().flex().flex_col().justify_center()
          .on_mouse_down("left", (e, cx) => this.startSplit(e, cx))
          .child(div().h(1).w_full().bg(this.drag?.key === "split" ? t.accent : t.border))
          .hover((s) => s.bg(t.hover))
      ))
      .child(v_flex().min_h(0)
        .when(!collapsed, (e) => e.flex_1())
        .when(collapsed, (e) => e.flex_none().border_t(1).border_color(t.border))
        .when(collapsed, (e) => e.child(this.toolbar(t, true)))
        .when(!collapsed && ready, (e) => e.child(this.toolbar(t, false)).child(this.columns(t, this.graphWidth())).child(this.list(t, mono))
          .when(Boolean(this.selected), (el) => el.child(this.detailsPane(t, mono))))
        .when(!collapsed && !ready, (e) => e.child(this.empty(t))));
  }

  diffRow({ kind, number, text }, t) {
    if (kind === "@") return div().w_full().px(12).h(DIFF_ROW).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(DIFF_ROW).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(34).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  // Crew's quiet empty state: a glyph, one sentence, one hint.
  empty(t) {
    const s = this.state, where = tilde(this.cwd, this.on) ?? "This folder";
    const [title, body] = s === "nofolder" ? ["No folder", "Focus a terminal to see its repository"]
      : s === "norepo" && this.skipped ? ["Not a git repository", `${where} is too big to search. Focus a terminal inside a repository`]
      : s === "norepo" ? ["Not a git repository", `${where} holds none within ${count(depthSetting(), "level")}. Focus a terminal inside one, or search deeper in settings`]
      : s === "empty" ? ["No commits yet", "The first commit shows up here"]
      : s === "error" ? ["Can't read the history", this.error]
      : ["Loading history…", ""];
    const glyph = s === "loading" ? K.spinner(t.dim, 16) : s === "error" ? svg(K.ICON("x")).size(20).text_color(t.blocked) : svg(icon("graph")).size(28).text_color(t.dim);
    return K.empty(t, { glyph, title, hint: body }).min_h(0).text_center();
  }

  render(cx) {
    if (this.diffFile) {
      const changed = shared("git-graph.changed"), tab = focused()?.tab;
      if (changed !== this.seenChange || (this.machine && tab && tab !== this.seenWhere && this.seenWhere !== undefined)) this.refresh(cx);
      this.seenChange = changed; this.seenWhere = tab;
      const t = theme(), mono = settings().font_family ?? "JetBrains Mono";
      const ready = this.state === "ready" || this.state === "empty";
      return K.panel(t, this.diffId).child(ready ? this.filePane(t, mono) : this.empty(t));
    }
    if (K.panelFocusAsked(this, "git")) cx.timer.after(0, (cx) => { this.focusIn(); cx.notify(); }); // tabs-crew's ⌘G; focus() can't run during render
    if (this.key() !== this.context) this.refresh(cx);
    const changed = shared("git-graph.changed");
    const savedCols = shared("git-graph.columns"), seen = JSON.stringify(savedCols ?? null);
    if (!this.drag && seen !== this.seenCols) { this.seenCols = seen; this.cols = withDefaults(savedCols); }
    const fetched = shared("git-graph.fetched");
    if (fetched?.at !== this.seenFetched) { this.seenFetched = fetched?.at; if (fetched?.root) this.fetchErrors.delete(fetched.root); }
    // After an action (here, or from a Manygit row's menu) the graph or the list reads again.
    if (changed !== this.seenChange) { this.seenChange = changed; if (this.root || this.state === "workspace") this.refresh(cx); }
    // New settings: a depth searches again, tags read every row again.
    const setting = `${depthSetting()} ${tagsShown()}`;
    if (setting !== this.seenSetting) { const first = this.seenSetting === undefined; this.seenSetting = setting; if (!first && !this.opened) this.refresh(cx); }
    // Instead of polling: another space or tab reads a remote repository or the Manygit list again, and reads ahead.
    const f = focused(), where = `${f?.space} ${f?.tab}`;
    if (where !== this.seenWhere) {
      const first = this.seenWhere === undefined; this.seenWhere = where;
      if (!first) { if (this.on || this.state === "workspace") this.refresh(cx); this.warm(cx); }
    }
    // The sync menu's "Fetch all", for the Manygit list this copy shows.
    const fetchAll = shared("git-graph.fetchAll");
    if (fetchAll?.at !== this.seenFetchAll) {
      const first = this.seenFetchAll === undefined; this.seenFetchAll = fetchAll?.at;
      if (!first && fetchAll?.root && this.workspace?.root === fetchAll.root) this.fetchEvery(cx);
    }
    // Switch repository via repo-picker popup.
    const wantRepo = shared("git-graph.openRepo");
    if (wantRepo?.at !== this.seenOpenRepo) {
      const first = this.seenOpenRepo === undefined; this.seenOpenRepo = wantRepo?.at;
      if (!first && wantRepo?.path && this.opened !== wantRepo.path) this.open(wantRepo.path, cx);
    }
    const wantDiff = shared("git-controls.openDiff");
    if (wantDiff?.at !== this.seenOpenDiff) {
      const first = this.seenOpenDiff === undefined; this.seenOpenDiff = wantDiff?.at;
      if (!first && wantDiff?.path && wantDiff?.root === this.root) {
        this.openFile({ path: wantDiff.path }, wantDiff.group || "changes");
      }
    }
    const t = theme(), mono = settings().font_family ?? "JetBrains Mono", repo = this.state === "ready" || this.state === "empty";
    const kb = this.keyboard();
    return K.panel(t, "git", { keyboard: kb.on }).track_focus(this.handle)
      .on_mouse_move((e, cx) => {
        // The panel's spot in the window, for menus opened by key.
        if (e.local_position) this.origin = { x: e.position.x - e.local_position.x, y: e.position.y - e.local_position.y };
        this.moveDrag(e, cx);
      })
      .on_mouse_up("left", (_e, cx) => this.endDrag(cx))
      .on_hover((hovered, cx) => { if (!hovered) this.endDrag(cx); })
      .on_key_down((e, cx) => this.onKey(e, cx))
      .on_size_change((size, cx) => {
        const width = size.width / this.unit(), wide = width >= 600, graphMax = Math.max(60, Math.round(width * 0.4));
        this.width = width;
        if (wide !== this.wide || graphMax !== this.graphMax) { this.wide = wide; this.graphMax = graphMax; cx.notify(); }
      })
      .child(this.header(t))
      .when(this.state === "workspace", (e) => e.child(this.workspaceList(t)))
      .when(Boolean(this.branchList && repo), (e) => e.child(div().flex_none().px(8).pt(4).pb(8).border_b(1).border_color(t.border).child(this.branchList.render())))
      .when(repo, (e) => e.child(this.body(t, mono)))
      .when(!repo && this.state !== "workspace", (e) => e.child(this.empty(t)));
  }

  // What the keyboard shows this frame: whether the panel has it, its region, the cursors
  // (found again by id, so they follow the data), the changes list's scroll, the key hints.
  keyboard() {
    K.trackTerminal();
    const typing = this.changes.typing, on = this.handle.is_focused() || typing;
    const region = on && !typing ? this.kbRegion() : null, repo = this.state === "ready" || this.state === "empty";
    const items = repo ? this.changes.items() : [];
    if (repo) {
      const i = follow(items.map((x) => x.id), this.cur.changes);
      this.cur.changes = i < 0 ? {} : { id: items[i].id, next: items[i + 1]?.id, index: i };
    }
    if (this.state === "ready") {
      const ids = [...this.commits.map((x) => x.hash), ...(this.hasMore ? ["more"] : [])], i = follow(ids, this.cur.graph);
      this.cur.graph = i < 0 ? {} : { id: ids[i], index: i };
    }
    // The changes list keeps its cursor in view (rows are 28px under 12px of padding).
    const rows = this.changesH ? Math.floor((this.changesH - 12) / 28) : Infinity;
    this.top = on && repo ? windowTop(this.top, this.cur.changes.index ?? 0, rows) : 0;
    this.kbView = { on, region };
    if (!on) return this.kbView;
    const [, bottom] = this.regions();
    const inner = Boolean(this.picking || this.selected || this.opened);
    const other = region === "changes" ? bottom : region ? "changes" : null;
    return { ...this.kbView, hints: hintsFor({ typing, region, item: region === "changes" ? items[this.cur.changes.index] : undefined, other, inner }) };
  }
}
