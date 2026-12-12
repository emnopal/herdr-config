// model.js: what Better Search lists for what's typed. No Herdr calls here, so the tests run
// it as it is. main.js passes in the live data (spaces, agents, commands, files) and draws
// the rows this returns.

// A leading character narrows the search to one kind.
export const PREFIXES = { "/": "files", "%": "grep", "@": "agents", ">": "commands", "~": "spaces", "?": "output", "#": "prs", "$": "issues" };
export const KINDS = { agents: "Agents", commands: "Commands", files: "Files", grep: "Text", spaces: "Spaces", tabs: "Tabs", output: "Output", prs: "PRs", issues: "Issues" };
const PREFIX_OF = Object.fromEntries(Object.entries(PREFIXES).map(([p, kind]) => [kind, p]));
// Typed text with no prefix shows every tab that matches, then this many of each other kind.
const EACH = 5;
// A file search shows at most this many rows.
const FILES_SHOWN = 80;
const URGENT = { blocked: 0, done: 1, working: 2, idle: 3 };
const urgency = (status) => URGENT[status] ?? 4;

// How long ago, short: "now", "4m", "2h", "3d".
export function ago(ms, now) {
  if (!ms) return "";
  const m = Math.floor((now - ms) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

// What a blocked agent is asking: the lowest line on its screen that ends in "?", without the
// boxes and bullets drawn around it. null: none.
export function askOf(screen) {
  const lines = (screen ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].replace(/^[\s│┃|╭╰>❯●○◆*\-]+|[\s│┃|╮╯]+$/g, "");
    if (line.length > 3 && line.endsWith("?")) return line.slice(0, 160);
  }
  return null;
}

// Tabs you were in, newest first: `visit` puts one on top; `previous` is the one before `here`
// that still exists.
export function visit(list, id) {
  return id ? [id, ...(list ?? []).filter((x) => x !== id)].slice(0, 30) : list ?? [];
}
export function previous(list, here, exists) {
  return (list ?? []).find((id) => id !== here && exists(id)) ?? null;
}

export function parse(text) {
  const kind = PREFIXES[text[0]];
  return kind ? { kind, q: text.slice(1).trim() } : { kind: null, q: text.trim() };
}

// Splits `path/to/file.ts:42:8` or `file.ts#L42` into `{ query, line, column }`.
export function parseFileQuery(raw) {
  const trimmed = String(raw ?? "").trim();
  const hashMatch = /^(.*?)#L(\d+)(?:-L?\d+)?$/i.exec(trimmed);
  if (hashMatch) {
    return { query: hashMatch[1].trim(), line: Number(hashMatch[2]) || null, column: null };
  }
  const colonMatch = /^(.*?):(\d+)(?::(\d+))?$/.exec(trimmed);
  if (colonMatch) {
    return {
      query: colonMatch[1].trim(),
      line: Number(colonMatch[2]) || null,
      column: colonMatch[3] ? Number(colonMatch[3]) || null : null,
    };
  }
  return { query: trimmed, line: null, column: null };
}

// Fuzzy score of `q` in `text`, with the matched positions; null: no match. Your letters in
// order; word starts and runs rank higher. Herdr's palette ranks the same way.
export function fuzzy(q, text) {
  const t = text.toLowerCase();
  let score = 0;
  let at = 0;
  let run = 0;
  const hits = [];
  for (const ch of q.toLowerCase().replace(/\s+/g, "")) {
    const i = t.indexOf(ch, at);
    if (i < 0) return null;
    const start = i === 0 || /[\s:.\-_/]/.test(t[i - 1]);
    run = i === at && hits.length ? run + 1 : 0;
    score += 1 + (start ? 6 : 0) + run * 3 - Math.min(i - at, 6) * 0.3;
    hits.push(i);
    at = i + 1;
  }
  return { score: score - text.length * 0.02, hits };
}

// Ranks items by `q` against their title (highlighted) or, a little lower, their other words.
function rank(items, q) {
  if (!q) return items;
  return items
    .map((r) => {
      const title = fuzzy(q, r.title);
      const more = fuzzy(q, `${r.title} ${r.words ?? ""}`);
      const best = title ?? (more && { score: more.score - 4, hits: [] });
      return best && { ...r, score: best.score, hits: best.hits };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score);
}

const machineOf = (space) => space.machine ?? null;
const programs = (mine) => mine.map((a) => a.program?.name ?? "agent").join(" · ");

const where = (space) => [space.name, machineOf(space)].filter(Boolean).join(" · ");

// Every open tab in one list: the ones that need you first, then in space and tab order.
export function tabRows({ spaces, agents, teamOf = () => 0, asks = {}, last = null }, q) {
  const tabs = spaces.flatMap((space) =>
    space.tabs.map((tab) => {
      const mine = agents.filter((a) => a.tab === tab.id);
      const asking = mine.find((a) => a.status === "blocked" && asks[a.address]);
      const team = teamOf(mine);
      return {
        kind: "tab",
        id: tab.id,
        title: tab.name,
        words: [space.name, machineOf(space), programs(mine)].filter(Boolean).join(" "),
        sub: asking ? asks[asking.address] : programs(mine) + (team ? `  +${team}` : ""),
        ask: Boolean(asking),
        detail: where(space),
        status: tab.status,
        since: tab.changed_at,
        here: space.active && tab.active,
        last: tab.id === last,
        agent: (asking ?? mine[0])?.address ?? null,
        order: [urgency(tab.status), space.index, tab.index],
      };
    }),
  );
  tabs.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2]);
  return q ? rank(tabs, q) : tabs;
}

// Agents, the ones waiting for you first, each with its state spelled out.
export function agentRows({ agents, spaces = [], asks = {} }, q) {
  const tabs = new Map(spaces.flatMap((s) => s.tabs.map((t) => [t.id, t])));
  const items = [...agents]
    .sort((a, b) => urgency(a.status) - urgency(b.status) || b.pinned - a.pinned || b.seq - a.seq)
    .map((a) => {
      const ask = a.status === "blocked" ? asks[a.address] : null;
      return {
        kind: "agent",
        id: a.address,
        title: a.tab_name || a.title || a.address,
        words: `${a.space_name} ${a.program?.name ?? ""} ${a.app ?? ""} ${a.title ?? ""}`,
        sub: ask || (a.program?.name ?? "agent"),
        ask: Boolean(ask),
        detail: a.space_name,
        status: a.status,
        spell: true,
        since: tabs.get(a.tab)?.changed_at ?? null,
        here: a.focused,
        agent: a.address,
      };
    });
  return rank(items, q);
}

export function spaceRows({ spaces, machines = [] }, q) {
  const order = [...spaces].sort((a, b) => urgency(a.status) - urgency(b.status) || a.index - b.index);
  const items = order.map((s) => ({
    kind: "space",
    id: s.id,
    title: s.name,
    words: [machineOf(s), s.branch, s.folder].filter(Boolean).join(" "),
    detail: [s.branch, machineOf(s)].filter(Boolean).join(" · "),
    status: s.status,
    here: s.active,
  }));
  const fresh = [null, ...machines].map((m) => ({
    kind: "new-space",
    id: `new-space:${m ?? ""}`,
    title: m ? `New space on ${m}` : "New space",
    words: "new space machine",
    machine: m,
  }));
  return [...rank(items, q), ...(q ? rank(fresh, q) : fresh)];
}

const POINTED = new Set([
  "space.move", "tab.move", "space.select", "tab.select", "pane.focus", "terminal.keep",
  "terminal.park", "terminal.kill", "terminal.show", "terminal.peek", "terminal.pin",
  "terminal.right_click", "terminal.scroll", "agent.focus", "layout.set", "layout.toggle",
  "layout.show", "layout.hide", "layout.resize", "layout.select", "overlay.close",
  "tab.settle", "tab.unsettle", "app.theme", "app.settings", "mod.open", "app.feedback",
]);
const SETTINGS = ["look", "machines", "alerts", "updates", "privacy"];

function titleOf(name) {
  const [noun, verb] = name.split(".");
  return `${verb.replace(/_/g, " ")} ${noun}`.replace(/^./, (c) => c.toUpperCase());
}

function bindingOf(name, args) {
  const v = Object.values(args)[0];
  return v === undefined ? name : `${name}:${v}`;
}

export function commandEntries({ commands, layouts = [], themes = [], keys = [], mac = false, modSettings = false }) {
  const known = new Set(commands.map((c) => c.name));
  const list = [];
  const add = (name, args, title, words = "") => known.has(name) && list.push({ name, args, title, words });
  for (const c of commands) {
    if (POINTED.has(c.name) || (mac && c.name.startsWith("window."))) continue;
    if (c.args.some((a) => a.required && a.name !== "name")) continue;
    add(c.name, {}, titleOf(c.name), `${c.name} ${c.about}`);
  }
  for (const l of layouts) add("layout.switch", { name: l }, `Layout: ${l}`, "look switch");
  for (const t of themes) add("app.theme", { name: t }, `Theme: ${t}`, "colors look");
  add("app.settings", {}, "Settings", "preferences options config");
  for (const s of SETTINGS) add("app.settings", { section: s }, `Settings: ${s}`, "preferences options config");
  if (modSettings) add("mod.open", { name: "better-config" }, "Mod settings", "better config preferences options");
  return list.map((e) => {
    const bound = keys.find((k) => k.section === "global" && k.action === bindingOf(e.name, e.args));
    return { kind: "command", id: `${e.name}:${JSON.stringify(e.args)}`, ...e, key: bound?.keys ?? null };
  });
}

export function commandRows(entries, recent, q) {
  const order = (r) => (recent.indexOf(r.id) + 1 || 999);
  if (q) return rank(entries, q).sort((a, b) => b.score - a.score || order(a) - order(b));
  return [...entries].sort((a, b) => order(a) - order(b));
}

// Scores a project relative path against space-separated tokens, returning title & directory hit indices.
export function scoreFilePath(path, title, tokens) {
  const baseStart = path.length - title.length;
  const titleHits = new Set();
  const dirHits = new Set();
  let total = 0;
  const lowerTitle = title.toLowerCase();
  const lowerPath = path.toLowerCase();
  for (const tok of tokens) {
    const baseMatch = fuzzy(tok, title);
    const pathMatch = fuzzy(tok, path);
    if (!baseMatch && !pathMatch) return null;
    if (baseMatch && (!pathMatch || baseMatch.score + 8 >= pathMatch.score)) {
      total += baseMatch.score + 10;
      if (lowerTitle === tok) total += 24;
      else if (lowerTitle.startsWith(tok)) total += 12;
      for (const h of baseMatch.hits) titleHits.add(h);
    } else if (pathMatch) {
      total += pathMatch.score;
      if (lowerPath.endsWith(tok)) total += 10;
      for (const h of pathMatch.hits) {
        if (h >= baseStart) titleHits.add(h - baseStart);
        else if (h < baseStart - 1) dirHits.add(h);
      }
    }
  }
  const depth = (path.match(/\//g) || []).length;
  total -= depth * 0.25;
  return {
    score: total,
    hits: [...titleHits].sort((a, b) => a - b),
    dirHits: [...dirHits].sort((a, b) => a - b),
  };
}

const asciiCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Project files: path-aware multi-token fuzzy search, `:line[:col]` jumping, and recent/open/modified boost.
export function fileRows(files, q, most = FILES_SHOWN, meta = {}) {
  const { query, line, column } = parseFileQuery(q);
  const openSet = meta.openFiles instanceof Set ? meta.openFiles : new Set(meta.openFiles ?? []);
  const recentOrder = new Map((meta.recentFiles ?? []).map((f, idx) => [typeof f === "string" ? f : f.file, idx]));
  const gitMarks = meta.gitMarks ?? {};

  const toRow = (path) => {
    const slash = path.lastIndexOf("/");
    const title = path.slice(slash + 1);
    const dir = slash > 0 ? path.slice(0, slash) : "";
    const isOpen = openSet.has(path);
    const recentIdx = recentOrder.has(path) ? recentOrder.get(path) : null;
    const mark = gitMarks[path] ?? null;
    return {
      kind: "file",
      id: path,
      title,
      words: path,
      sub: dir,
      detail: isOpen ? "open" : recentIdx !== null ? "recent" : "",
      path,
      line,
      column,
      mark,
      isOpen,
      recentIdx,
    };
  };

  // O(N) bucket pass when empty: prioritized open, recent, and modified files first without sorting 20k paths.
  if (!query) {
    const openRows = [], recentRows = [], modifiedRows = [], rootRows = [], nestedRows = [];
    for (const path of files) {
      if (openSet.has(path)) openRows.push(path);
      else if (recentOrder.has(path)) recentRows.push(path);
      else if (gitMarks[path]) modifiedRows.push(path);
      else if (!path.includes("/")) rootRows.push(path);
      else if (openRows.length + recentRows.length + modifiedRows.length + rootRows.length + nestedRows.length < most) nestedRows.push(path);
    }
    recentRows.sort((a, b) => (recentOrder.get(a) ?? 0) - (recentOrder.get(b) ?? 0));
    rootRows.sort(asciiCmp);
    return [...openRows, ...recentRows, ...modifiedRows, ...rootRows, ...nestedRows].slice(0, most).map(toRow);
  }

  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const firstChars = tokens.map((t) => t[0]).filter(Boolean);
  const matchedRows = [];
  for (const path of files) {
    const lower = path.toLowerCase();
    let possible = true;
    for (const ch of firstChars) {
      if (!lower.includes(ch)) { possible = false; break; }
    }
    if (!possible) continue;
    const slash = path.lastIndexOf("/");
    const title = path.slice(slash + 1);
    const matched = scoreFilePath(path, title, tokens);
    if (!matched) continue;
    const isOpen = openSet.has(path);
    const recentIdx = recentOrder.has(path) ? recentOrder.get(path) : null;
    const mark = gitMarks[path] ?? null;
    const boost = (isOpen ? 5 : 0) + (recentIdx !== null ? Math.max(1, 4 - recentIdx * 0.2) : 0) + (mark ? 1.5 : 0);
    matchedRows.push({
      ...toRow(path),
      score: matched.score + boost,
      hits: matched.hits,
      dirHits: matched.dirHits,
    });
  }
  return matchedRows
    .sort((a, b) => b.score - a.score || asciiCmp(a.path, b.path))
    .slice(0, most);
}

// Live ripgrep/grep text matches across the project (`%` prefix).
export function grepRows(matches, q) {
  if (!Array.isArray(matches) || !q) return [];
  const needle = q.toLowerCase();
  return matches.slice(0, FILES_SHOWN).map((m, idx) => {
    const slash = m.path.lastIndexOf("/");
    const base = m.path.slice(slash + 1);
    const dir = slash > 0 ? m.path.slice(0, slash) : "";
    const cleanLine = String(m.text ?? "").trim();
    const hitAt = cleanLine.toLowerCase().indexOf(needle);
    const from = hitAt > 36 ? hitAt - 28 : 0;
    const snippet = (from ? "…" : "") + cleanLine.slice(from, from + 140);
    return {
      kind: "grep",
      id: `grep:${m.path}:${m.line}:${m.column ?? 1}:${idx}`,
      title: `${base}:${m.line}`,
      sub: snippet,
      detail: dir,
      path: m.path,
      line: m.line,
      column: m.column ?? 1,
    };
  });
}

// Lines agents printed that hold `q` (not fuzzy: terminal text is too noisy for it), newest first.
export function outputRows({ agents = [], output = {} }, q) {
  if (q.length < 2) return [];
  const needle = q.toLowerCase();
  const out = [];
  for (const a of agents) {
    const seen = new Set();
    const lines = (output[a.address] ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split("\n");
    for (let i = lines.length - 1; i >= 0 && out.length < FILES_SHOWN * 4; i--) {
      const line = lines[i].replace(/^[\s│┃|⎿└├>❯●○◆*]+/, "").trimEnd();
      const at = line.toLowerCase().indexOf(needle);
      if (at < 0 || seen.has(line)) continue;
      seen.add(line);
      const from = Math.max(0, at - 40);
      const title = (from ? "…" : "") + line.slice(from, from + 140);
      const shift = from ? from - 1 : 0;
      out.push({
        kind: "output",
        id: `${a.address}:${i}`,
        title,
        hits: [...needle].map((_, k) => at - shift + k),
        detail: `${a.tab_name || a.address} · ${a.space_name}`,
        agent: a.address,
        status: a.status,
        n: i - lines.length,
      });
    }
  }
  return out.sort((a, b) => b.n - a.n).slice(0, FILES_SHOWN);
}

function section(kind, rows, total = rows.length, note = null) {
  if (!rows.length && !note) return [];
  return [{ kind: "head", title: KINDS[kind], section: kind, more: total > rows.length ? `${rows.length} of ${total}` : note }, ...rows];
}

export function drill(rows, at, text) {
  for (let i = at; i >= 0; i--) {
    if (rows[i]?.kind !== "head") continue;
    const p = PREFIX_OF[rows[i].section];
    return p ? p + parse(text).q : null;
  }
  return null;
}

// The rows for what's typed.
export function search(data, text) {
  const { kind, q } = parse(text);
  const newTab = { kind: "new-tab", id: "new-tab", title: "New tab", words: "new tab" };
  const fileMeta = data.fileMeta ?? {};
  if (kind === "agents") return agentRows(data, q);
  if (kind === "spaces") return spaceRows(data, q);
  if (kind === "commands") return commandRows(data.commands, data.recent ?? [], q);
  if (kind === "files") return fileRows(data.files ?? [], q, FILES_SHOWN, fileMeta);
  if (kind === "grep") return grepRows(data.grep, q);
  if (kind === "output") return outputRows(data, q);
  if (kind === "prs") return prRows(data.prs);
  if (kind === "issues") return issueRows(data.issues);
  if (!q) return [...tabRows(data, ""), newTab, ...spaceRows({ spaces: [], machines: data.machines }, "")];
  const some = (kindName, all) => section(kindName, all.slice(0, EACH), all.length);
  return [
    ...(data.files ? some("files", fileRows(data.files, q, Infinity, fileMeta)) : section("files", [], 0, "reading…")),
    ...section("tabs", tabRows(data, q)),
    ...some("agents", agentRows(data, q)),
    ...some("spaces", spaceRows(data, q).filter((r) => r.kind === "space")),
    ...some("commands", commandRows(data.commands, data.recent ?? [], q)),
  ];
}

export function githubRepo(remote) {
  const m = /^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|git@([^:/]+):)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec((remote ?? "").trim());
  if (!m) return null;
  const host = (m[1] ?? m[2]).toLowerCase();
  return host === "github.com" || /^github(\.com)?-|^ssh\.github\.com$/.test(host) ? `${m[3]}/${m[4]}` : null;
}

const shortLink = (url) => (url ?? "").replace(/^https?:\/\//, "");

export function prRows(prs) {
  return (Array.isArray(prs) ? prs : []).map((p) => ({
    kind: "pr",
    id: `pr:${p.repository ?? ""}#${p.number}`,
    title: `#${p.number} ${p.title}`,
    sub: [p.author?.login, p.headRefName].filter(Boolean).join(" · "),
    state: p.isDraft ? "draft" : (p.state ?? "").toLowerCase(),
    detail: shortLink(p.url),
    number: p.number,
    repo: p.repository ?? null,
    url: p.url,
  }));
}

export function issueRows(issues) {
  return (Array.isArray(issues) ? issues : []).map((i) => {
    const github = i.source === "github";
    const who = github ? i.assignees?.[0]?.login ?? i.author?.login : i.assignee?.displayName ?? i.assignee?.name;
    return {
      kind: "issue",
      id: `issue:${github ? `github:${i.number}` : i.identifier}`,
      title: github ? `#${i.number} ${i.title}` : `${i.identifier} ${i.title}`,
      sub: who ?? "",
      state: github ? (i.state ?? "").toLowerCase() : i.state?.name ?? "",
      detail: shortLink(i.url),
      identifier: github ? null : i.identifier,
      ref: github ? `github:${i.number}` : `linear:${i.identifier}`,
      url: i.url,
    };
  });
}

export function reveal(root, mod) {
  const path = [];
  const walk = (node) => {
    path.push(node);
    if (node?.content?.mod === mod) return true;
    for (const child of node?.children ?? []) if (walk(child)) return true;
    path.pop();
    return false;
  };
  if (!root || !walk(root)) return null;
  const steps = [];
  path.forEach((node, k) => {
    if (node.type === "stack" && path[k + 1] && node.active !== path[k + 1].id) steps.push(["layout.select", { stack: node.id, child: path[k + 1].id }]);
  });
  for (const node of path) if (node.hidden && node.id) steps.push(["layout.show", { id: node.id }]);
  return steps;
}

export function message(text, file) {
  return file ? `${text}\n\nFile: ${file}` : text;
}
