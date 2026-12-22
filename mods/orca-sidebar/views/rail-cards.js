// AI-Usage-style anchored hover cards for the bottom-right rail utilities:
// Automations, Agents, and Machines. Shares the 356px popover shell, typography,
// dividers, and high-contrast status pills of mods/usage-limits.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, exec, hc, home, readTextFile, spaces, terminals, checking, window } from "herdr";
import { readAgents, tally, subTree, allSpaceIds } from "./space-agents.js";
import { RANK, kidStatus, duration, icon } from "./agents.js";

const CARD_W = 356;
const PRESETS = [
  ["Hourly", "0 * * * *"],
  ["Every morning", "0 9 * * *"],
  ["Weekdays 9:00", "0 9 * * 1-5"],
  ["Mondays 9:00", "0 9 * * 1"],
  ["Fridays 17:00", "0 17 * * 5"],
];

const humanCron = (cron) => PRESETS.find(([, c]) => c === cron)?.[0] ?? cron;

function untilText(iso) {
  if (!iso) return "";
  const s = (Date.parse(iso) - Date.now()) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))}m`;
  const d = new Date(iso);
  const hm = d.toTimeString().slice(0, 5);
  if (s < 86400 && d.getDate() === new Date().getDate()) return `today ${hm}`;
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${hm}`;
}

function parseSshHosts(text) {
  const hosts = [];
  let cur = null;
  for (const raw of (text ?? "").split("\n")) {
    const m = raw.trim().match(/^([^\s#=]+)\s*=?\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === "host" || key === "match") {
      const names = key === "host"
        ? val.split(/\s+/).filter((h) => h && !/[*?!]/.test(h) && !hosts.some((x) => x.alias === h))
        : [];
      cur = names.length ? { alias: names[0], hostname: null, user: null } : null;
      if (cur) hosts.push(cur);
    } else if (cur && key === "hostname") cur.hostname = val;
    else if (cur && key === "user") cur.user = val;
  }
  return hosts;
}

function cardShell(id, t) {
  return v_flex()
    .id(id)
    .w(CARD_W)
    .p(14)
    .gap(10)
    .rounded(10)
    .border(1)
    .border_color(t.border)
    .bg(t.popover)
    .shadow_lg()
    .text_size(12.5)
    .text_color(t.foreground);
}

function cardHeader(t, title, badgeText, badgeColor, actionEl = null) {
  return h_flex()
    .pb(8)
    .border_b(1)
    .border_color(t.border)
    .gap(7)
    .items_center()
    .child(div().font_semibold().text_size(13).text_color(t.foreground).child(title))
    .when(Boolean(badgeText), (el) =>
      el.child(
        div()
          .flex_none()
          .px(6)
          .py(1)
          .rounded(4)
          .bg(t.raised)
          .border_1()
          .border_color(badgeColor ?? t.border)
          .text_size(10)
          .font_medium()
          .text_color(badgeColor ?? t.muted)
          .child(badgeText),
      ),
    )
    .child(div().flex_1())
    .when(Boolean(actionEl), (el) => el.child(actionEl));
}

function actionPill(id, label, t, onClick, primary = false) {
  return h_flex()
    .id(id)
    .h(23)
    .px(8)
    .items_center()
    .justify_center()
    .rounded(6)
    .cursor_pointer()
    .role("button")
    .accessibility_label(label)
    .text_size(11.5)
    .font_medium()
    .bg(primary ? t.accent : t.raised)
    .text_color(primary ? t.accent_foreground : t.foreground)
    .border_1()
    .border_color(primary ? t.accent : t.dim)
    .hover((s) => s.bg(primary ? t.accent : t.hover))
    .active((s) => s.bg(t.selected))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onClick(cx);
    })
    .child(label);
}

function agentTone(status, t) {
  if (status === "blocked") return { word: "Needs you", color: t.ansi1 ?? t.blocked };
  if (status === "done") return { word: "Done", color: t.ansi3 ?? t.done };
  if (status === "working") return { word: "Working", color: t.accent };
  return { word: "Idle", color: t.dim };
}

export class RailCards {
  constructor() {
    this.auto = { loading: false, at: 0, bin: null, list: null, runs: [], error: null };
    this.mach = { loading: false, at: 0, added: null, hosts: null, busy: {}, error: null };
  }

  async locateAutomationsBin() {
    if (this.auto.bin) return this.auto.bin;
    const name = window().platform === "windows" ? "herdr-automations.exe" : "herdr-automations";
    for (const candidate of [name, `${home()}/.local/bin/${name}`, `${home()}/go/bin/${name}`]) {
      try {
        if ((await exec(candidate, ["version"])).code === 0) return this.auto.bin = candidate;
      } catch {}
    }
    throw new Error("Install herdr-automations on PATH or in ~/.local/bin.");
  }

  refreshAutomations(cx, force = false) {
    if (checking?.() || this.auto.loading) return;
    if (!force && this.auto.at && Date.now() - this.auto.at < 10000) return;
    this.auto.loading = true;
    cx.spawn(async (cx) => {
      try {
        const bin = await this.locateAutomationsBin();
        const [lsRes, histRes] = await Promise.all([
          exec(bin, ["ls", "--json"]),
          exec(bin, ["history", "--json"]),
        ]);
        if (lsRes.code !== 0) throw new Error((lsRes.stderr || lsRes.stdout || "Automations CLI unavailable").trim());
        this.auto.list = JSON.parse(lsRes.stdout);
        this.auto.runs = histRes.code === 0 ? JSON.parse(histRes.stdout) : [];
        this.auto.error = null;
        this.auto.at = Date.now();
      } catch (e) {
        this.auto.error = String(e?.message ?? e);
      } finally {
        this.auto.loading = false;
        cx.notify();
      }
    });
  }

  runAutomation(name, cx) {
    cx.spawn(async (cx) => {
      try {
        const bin = await this.locateAutomationsBin();
        await exec(bin, ["run", name, "--bg"]);
      } catch {}
      this.refreshAutomations(cx, true);
    });
  }

  refreshMachines(cx, force = false) {
    if (checking?.() || this.mach.loading) return;
    if (!force && this.mach.at && Date.now() - this.mach.at < 10000) return;
    this.mach.loading = true;
    cx.spawn(async (cx) => {
      try {
        const [lsRes, sshRaw] = await Promise.all([
          hc(["machine", "ls", "--json"]).catch(() => null),
          readTextFile(`${home()}/.ssh/config`).catch(() => null),
        ]);
        this.mach.added = lsRes?.code === 0
          ? (JSON.parse(lsRes.stdout).machines ?? []).filter((m) => !m.temporary)
          : [];
        this.mach.hosts = parseSshHosts(sshRaw);
        this.mach.error = null;
        this.mach.at = Date.now();
      } catch (e) {
        this.mach.error = String(e?.message ?? e);
      } finally {
        this.mach.loading = false;
        cx.notify();
      }
    });
  }

  addSshHost(alias, onNeedDialog, cx) {
    if (this.mach.busy[alias]) return;
    this.mach.busy[alias] = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "add", alias]).catch(() => null);
        if (!r || r.code !== 0) onNeedDialog();
      } finally {
        delete this.mach.busy[alias];
        this.refreshMachines(cx, true);
      }
    });
  }

  renderAgents(onOpenFull) {
    const t = theme();
    const view = readAgents();
    const { count, blocked } = tally(view, allSpaceIds());
    const spaceMap = new Map(spaces().map((s) => [s.id, s]));
    const rows = [];
    for (const [spaceId, list] of view.bySpace.entries()) {
      const sp = spaceMap.get(spaceId);
      for (const a of list) rows.push({ a, spaceName: sp?.name || a.space_name || "Workspace" });
    }
    rows.sort((x, y) => (RANK[y.a.status] ?? 0) - (RANK[x.a.status] ?? 0) || (y.a.seq ?? 0) - (x.a.seq ?? 0));

    const badgeText = blocked > 0 ? `${blocked} need${blocked === 1 ? "s" : ""} you` : count > 0 ? `${count} active` : "Idle";
    const badgeColor = blocked > 0 ? (t.ansi1 ?? t.blocked) : count > 0 ? t.accent : null;
    const card = cardShell("hc-agents-body", t).child(
      cardHeader(t, "Agents", badgeText, badgeColor, actionPill("hc-agents-open", "Full list", t, () => onOpenFull())),
    );

    if (!rows.length) {
      return card.child(
        div()
          .py(4)
          .text_size(12)
          .text_color(t.muted)
          .child("No active agents. Start Claude, Codex, or Agy in a terminal tab to see live status here."),
      );
    }

    const nowMs = Date.now();
    return card
      .child(
        v_flex()
          .gap(4)
          .children(
            rows.slice(0, 8).map(({ a, spaceName }) => {
              const tone = agentTone(a.status, t);
              const pic = icon(a.program, 14, t.foreground);
              const detail = a.tab_name && !/^\d+$/.test(a.tab_name) ? a.tab_name : a.program?.name || "";
              const subs = subTree(view.all, a.address);
              return h_flex()
                .id(`hc-ag-${a.address}`)
                .px(8)
                .py(6)
                .gap(8)
                .rounded(7)
                .items_center()
                .cursor_pointer()
                .bg(a.focused ? t.selected : t.surface)
                .border_1()
                .border_color(a.status === "blocked" ? tone.color : t.border)
                .hover((s) => s.bg(t.hover))
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  run("pane.focus", { pane: a.pane });
                })
                .when(Boolean(pic), (el) => el.child(pic))
                .child(
                  v_flex()
                    .flex_1()
                    .min_w(0)
                    .gap(1)
                    .child(div().truncate().font_medium().text_color(t.foreground).child(spaceName))
                    .when(Boolean(detail || subs.length), (el) =>
                      el.child(
                        div()
                          .truncate()
                          .text_size(11)
                          .text_color(t.dim)
                          .child([detail, subs.length ? `${subs.length} sub-agent${subs.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")),
                      ),
                    ),
                )
                .when(Boolean(a.since), (el) =>
                  el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(nowMs - a.since))),
                )
                .child(
                  div()
                    .flex_none()
                    .px(6)
                    .py(1)
                    .rounded(4)
                    .border_1()
                    .border_color(tone.color)
                    .text_size(10)
                    .font_medium()
                    .text_color(tone.color)
                    .child(tone.word),
                );
            }),
          ),
      )
      .child(
        div()
          .pt(6)
          .border_t(1)
          .border_color(t.border)
          .text_size(11)
          .text_color(t.dim)
          .child("Click an agent to focus its terminal pane"),
      );
  }

  renderAutomations(onOpenFull) {
    const t = theme();
    const { list, runs, error, loading } = this.auto;
    const paused = Boolean(list?.paused);
    const stopped = Boolean(list && !list.scheduler);
    const statusWord = !list ? (loading ? "Loading" : null) : stopped ? "Stopped" : paused ? "Paused" : "Active";
    const statusColor = stopped ? (t.ansi1 ?? t.blocked) : paused ? (t.ansi3 ?? t.done) : list ? t.accent : null;

    const card = cardShell("hc-automations-body", t).child(
      cardHeader(t, "Automations", statusWord, statusColor, actionPill("hc-auto-new", "+ New", t, () => onOpenFull(), true)),
    );

    if (error) {
      return card
        .child(div().text_size(12).text_color(t.ansi1 ?? t.blocked).child(error))
        .child(h_flex().justify_end().child(actionPill("hc-auto-open-err", "Open manager", t, () => onOpenFull())));
    }
    if (!list) {
      return card.child(div().py(4).text_size(12).text_color(t.dim).child("Loading scheduled automations…"));
    }

    const items = list.automations ?? [];
    const unread = (runs ?? []).filter((r) => !r.seen && (r.status === "done" || r.status === "failed")).slice(0, 3);
    if (!items.length && !unread.length) {
      return card.child(
        div()
          .py(4)
          .text_size(12)
          .text_color(t.muted)
          .child("No scheduled automations yet. Click + New to schedule a recurring agent prompt."),
      );
    }

    const liveTerms = terminals();
    return card
      .when(unread.length > 0, (el) =>
        el.child(
          v_flex()
            .gap(4)
            .child(div().text_size(11).font_medium().text_color(t.dim).child(`Recent runs (${unread.length} unread)`))
            .children(
              unread.map((r) => {
                const failed = r.status === "failed";
                const col = failed ? (t.ansi1 ?? t.blocked) : t.accent;
                return h_flex()
                  .id(`hc-auto-run-${r.run_id}`)
                  .px(8)
                  .py(5)
                  .gap(7)
                  .rounded(6)
                  .items_center()
                  .bg(t.surface)
                  .border_1()
                  .border_color(t.border)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click(() => onOpenFull())
                  .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.automation))
                  .child(div().text_size(10.5).font_medium().text_color(col).child(r.status));
              }),
            ),
        ),
      )
      .when(items.length > 0, (el) =>
        el.child(
          v_flex()
            .gap(5)
            .children(
              items.slice(0, 5).map((a) => {
                const running = liveTerms.find((tm) => tm.labels?.automation === a.name && tm.state === "live");
                const sub = running
                  ? `Running (${running.status ?? "active"})`
                  : a.disabled
                    ? "Paused"
                    : [humanCron(a.cron), paused ? "held" : untilText(a.next)].filter(Boolean).join(" · ");
                return h_flex()
                  .id(`hc-auto-item-${a.name}`)
                  .px(8)
                  .py(6)
                  .gap(8)
                  .rounded(7)
                  .items_center()
                  .bg(t.surface)
                  .border_1()
                  .border_color(t.border)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click(() => onOpenFull())
                  .child(
                    v_flex()
                      .flex_1()
                      .min_w(0)
                      .gap(1)
                      .child(div().truncate().font_medium().text_color(t.foreground).child(a.name))
                      .child(div().truncate().text_size(11).text_color(t.dim).child(sub)),
                  )
                  .child(actionPill(`hc-auto-trigger-${a.name}`, "Run", t, (cx) => this.runAutomation(a.name, cx)));
              }),
            ),
        ),
      )
      .child(
        div()
          .pt(6)
          .border_t(1)
          .border_color(t.border)
          .text_size(11)
          .text_color(t.dim)
          .child("Click a schedule or + New to edit prompts and history"),
      );
  }

  renderMachines(onOpenFull) {
    const t = theme();
    const { added, hosts, busy, error } = this.mach;
    const remoteCount = (added ?? []).length;
    const connectedCount = 1 + (added ?? []).filter((m) => m.state === "connected").length;

    const card = cardShell("hc-machines-body", t).child(
      cardHeader(t, "Machines", `${connectedCount} online`, t.accent, actionPill("hc-mach-custom", "Custom SSH…", t, () => onOpenFull(), true)),
    );

    if (error) {
      return card
        .child(div().text_size(12).text_color(t.ansi1 ?? t.blocked).child(error))
        .child(h_flex().justify_end().child(actionPill("hc-mach-retry", "Retry", t, (cx) => this.refreshMachines(cx, true))));
    }

    const addedTargets = new Set((added ?? []).flatMap((m) => [m.name, m.target].filter(Boolean)));
    const availableHosts = (hosts ?? []).filter((h) => !addedTargets.has(h.alias));

    return card
      .child(
        v_flex()
          .gap(4)
          .child(
            h_flex()
              .px(8)
              .py(6)
              .gap(8)
              .rounded(7)
              .items_center()
              .bg(t.surface)
              .border_1()
              .border_color(t.border)
              .child(svg("mods/orca-sidebar/icons/monitor.svg").size(14).text_color(t.muted))
              .child(div().flex_1().font_medium().text_color(t.foreground).child("This computer"))
              .child(div().text_size(11).text_color(t.accent).child("Local")),
          )
          .children(
            (added ?? []).slice(0, 5).map((m) => {
              const online = m.state === "connected";
              return h_flex()
                .id(`hc-mach-added-${m.name}`)
                .px(8)
                .py(6)
                .gap(8)
                .rounded(7)
                .items_center()
                .bg(t.surface)
                .border_1()
                .border_color(t.border)
                .child(svg("mods/orca-sidebar/icons/server.svg").size(14).text_color(t.muted))
                .child(
                  v_flex()
                    .flex_1()
                    .min_w(0)
                    .child(div().truncate().font_medium().text_color(t.foreground).child(m.name))
                    .when(Boolean(m.target && m.target !== m.name), (el) =>
                      el.child(div().truncate().text_size(11).text_color(t.dim).child(m.target)),
                    ),
                )
                .child(div().text_size(11).text_color(online ? t.accent : (t.ansi3 ?? t.done)).child(online ? "Connected" : (m.state || "Offline")));
            }),
          ),
      )
      .when(hosts === null, (el) =>
        el.child(div().text_size(11.5).text_color(t.dim).child("Reading ~/.ssh/config…")),
      )
      .when(hosts !== null && availableHosts.length > 0, (el) =>
        el.child(
          v_flex()
            .pt(6)
            .border_t(1)
            .border_color(t.border)
            .gap(4)
            .child(div().text_size(11).font_medium().text_color(t.dim).child("From ~/.ssh/config"))
            .children(
              availableHosts.slice(0, 5).map((h) => {
                const sub = [h.user, h.hostname].filter(Boolean).join("@");
                const adding = Boolean(busy[h.alias]);
                return h_flex()
                  .id(`hc-mach-host-${h.alias}`)
                  .px(8)
                  .py(5)
                  .gap(8)
                  .rounded(7)
                  .items_center()
                  .hover((s) => s.bg(t.hover))
                  .child(svg("mods/orca-sidebar/icons/server.svg").size(14).text_color(t.dim))
                  .child(
                    v_flex()
                      .flex_1()
                      .min_w(0)
                      .child(div().truncate().text_color(t.foreground).child(h.alias))
                      .when(Boolean(sub), (s) => s.child(div().truncate().text_size(11).text_color(t.dim).child(sub))),
                  )
                  .child(
                    actionPill(
                      `hc-mach-add-${h.alias}`,
                      adding ? "Connecting…" : "Add",
                      t,
                      (cx) => this.addSshHost(h.alias, onOpenFull, cx),
                    ),
                  );
              }),
            ),
        ),
      )
      .when(hosts !== null && availableHosts.length === 0 && remoteCount === 0, (el) =>
        el.child(
          div()
            .pt(6)
            .border_t(1)
            .border_color(t.border)
            .text_size(11.5)
            .text_color(t.dim)
            .child("No SSH hosts found in ~/.ssh/config. Click Custom SSH… to connect user@host."),
        ),
      );
  }
}
