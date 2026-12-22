// Usage limits: every Claude Code, Codex, and Antigravity limit window in the status bar,
// and a click-to-open panel with detailed pace meters and bar display settings.
//
// Data comes from small helpers that run the CLIs themselves (helpers/*);
// this mod never reads a token. Everything below main.js is pure and tested.
import { View, div, image, svg } from "gpui-kit";
import { Button, Checkbox, Popover, h_flex, v_flex } from "gpui-base";
import { exec, focused, theme, props, shared, setShared, appHome, checking } from "herdr";
import { PROVIDERS } from "./providers/index.js";
import { barModel, cardModel } from "./lib/view.js";
import { effectivePrefs, isOnBar, isShown, toggleOnBar, toggleProvider, toggleShowRemaining, toggleWindow } from "./lib/prefs.js";
import { parseSession, sessionOnBar, sessionView } from "./lib/session.js";
import { nextState } from "./lib/state.js";

const MOD = "usage-limits";
const KEY_STATE = "usage-limits.state";
const KEY_PREFS = "usage-limits.prefs";
const KEY_REFRESH = "usage-limits.refresh";
const FETCH_EVERY = 5 * 60;
const MISSING_EVERY = 60 * 60;
const REFRESH_COOLDOWN = 30;
const SESSION_EVERY = 10 * 1000;
const AGENTS = { "claude-code": "claude", codex: "codex", antigravity: "antigravity" };
const PANEL_W = 328;
const PANEL_BAR_W = 76;
const PCT_W = { used: 42, remaining: 68 };
const SESSION_BAR_W = 64;
const LEFT_W = 50;

const now = () => Math.floor(Date.now() / 1000);
const states = () => shared(KEY_STATE) ?? {};
const isPlaceholder = (text) => text === "--" || text === "";

function levelColor(level, t) {
  if (level === "hot") return t.ansi1 ?? t.blocked;
  if (level === "warn") return t.ansi3 ?? t.done;
  return t.accent;
}

const textColor = (level, text, t) =>
  level === "ok" ? (isPlaceholder(text) ? t.dim : t.foreground) : levelColor(level, t);

const limitColor = (level, text, t) =>
  isPlaceholder(text) ? t.dim : level === "ok" ? t.foreground : levelColor(level, t);

// High-contrast (>= 4.98:1 border on oled-dark) meter track so 0% windows and
// elapsed-time pace ticks always sit inside a visible gauge rather than empty space.
function usageBar(width, fill, tick, color, t) {
  const innerW = Math.max(0, width - 2);
  const fillW = fill > 0 ? Math.max(2, Math.round(innerW * fill)) : 0;
  return div()
    .relative()
    .w(width)
    .h(7)
    .rounded(3.5)
    .bg(t.surface)
    .border_1()
    .border_color(t.dim)
    .flex_none()
    .when(fillW > 0, (b) =>
      b.child(div().absolute().left(0).top(0).h(5).rounded(2.5).w(fillW).bg(color)),
    )
    .when(tick != null, (b) =>
      b.child(
        div()
          .absolute()
          .top(-2)
          .left(Math.min(innerW - 1, Math.max(0, Math.round(innerW * tick))))
          .w(2)
          .h(9)
          .rounded(1)
          .bg(t.foreground),
      ),
    );
}

export default class UsageLimits extends View {
  init(_props, cx) {
    this.panel = "limits";
    this.open = false;
    this.terminal = null;
    this.session = null;
    this.sessionAt = 0;
    this.sessionBusy = false;
    this.lastFetch = {};
    this.busy = {};
    this.seenRefresh = shared(KEY_REFRESH) ?? 0;
    if (checking()) return;
    this.tick(cx, true);
    cx.timer.every(60 * 1000, (cx) => this.tick(cx, false));
  }

  tick(cx, force) {
    const st = states();
    for (const p of PROVIDERS) {
      const every = st[p.id]?.installed === false ? MISSING_EVERY : FETCH_EVERY;
      if (force || now() - (this.lastFetch[p.id] ?? 0) >= every) this.fetch(p, cx);
    }
    this.readSession(cx);
    cx.notify();
  }

  fetch(p, cx) {
    if (this.busy[p.id]) return;
    this.busy[p.id] = true;
    this.lastFetch[p.id] = now();
    cx.spawn(async (cx) => {
      let next;
      const prev = states()[p.id] ?? { report: null, lastGood: null, installed: null };
      try {
        const r = await exec("node", [`${appHome()}/mods/${MOD}/helpers/collect.cjs`, p.id], { timeout: 25000 });
        next = r.code === 127 ? nextState(prev, null, false) : nextState(prev, p.parse(r.stdout, now()), true);
      } catch (e) {
        next = {
          ...prev,
          report: {
            status: "error",
            message: String(e?.message ?? e),
            plan: null,
            observedAt: now(),
            source: p.helper,
            windows: [],
          },
        };
      }
      this.busy[p.id] = false;
      setShared(KEY_STATE, { ...states(), [p.id]: next });
      cx.notify();
    });
  }

  readSession(cx) {
    if (this.sessionBusy) return;
    const terminal = this.terminal;
    this.sessionAt = Date.now();
    if (!terminal) {
      this.session = null;
      return;
    }
    this.sessionBusy = true;
    cx.spawn(async (cx) => {
      let next = null;
      try {
        const info = JSON.parse((await exec("hc", ["get", terminal])).stdout);
        const app = AGENTS[info.status?.app];
        const pid = info.foreground?.pid;
        if (app && pid) {
          const r = await exec("node", [`${appHome()}/mods/${MOD}/helpers/session.cjs`, app, String(pid)], { timeout: 8000 });
          const data = r.code === 0 ? parseSession(r.stdout, app) : null;
          if (data) next = { data, title: (info.cwd ?? "").split(/[\\/]/).pop() };
        }
      } catch {
        next = null;
      } finally {
        this.sessionBusy = false;
      }
      if (terminal !== this.terminal) {
        this.readSession(cx);
        return;
      }
      this.session = next;
      cx.notify();
    });
  }

  cooling() {
    return now() - Math.floor((shared(KEY_REFRESH) ?? 0) / 1000) < REFRESH_COOLDOWN;
  }

  refresh(cx) {
    if (!this.cooling()) setShared(KEY_REFRESH, Date.now());
    cx.notify();
  }

  prefs() {
    return effectivePrefs(shared(KEY_PREFS), props());
  }

  setOpen(open, cx) {
    this.open = open;
    if (!open) this.panel = "limits";
    if (open && Date.now() - this.sessionAt >= SESSION_EVERY) this.readSession(cx);
    cx.notify();
  }

  show(panel, cx) {
    this.panel = panel;
    cx.notify();
  }

  // ---------- status bar ----------

  renderBar() {
    const t = theme();
    const st = states();
    const prefs = this.prefs();
    const model = barModel(st, prefs, now());
    const numbers = sessionOnBar(this.session?.data, prefs);
    const left = props()?.align === "left";
    const root = h_flex()
      .id("root")
      .size_full()
      .px(12)
      .gap(10)
      .items_center()
      .overflow_hidden()
      .when(left, (e) => e.justify_start())
      .when(!left, (e) => e.justify_end())
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(11.8)
      .text_color(t.muted);

    const content = Button.new("ul-content")
      .flex()
      .h(22)
      .px(6)
      .gap(14)
      .rounded(5)
      .items_center()
      .flex_none()
      .cursor_pointer()
      .accessibility_label("AI usage quotas")
      .focus((s) => s.border_1().border_color(t.accent))
      .hover((s) => s.bg(t.raised))
      .active((s) => s.bg(t.hover))
      .child(div().flex_none().font_medium().text_color(t.dim).child(prefs.showRemaining ? "Left" : "Quota"));

    if (numbers.length) {
      content.child(
        h_flex()
          .gap(10)
          .items_center()
          .flex_none()
          .children(numbers.map((n) => div().whitespace_nowrap().text_color(textColor(n.level, n.text, t)).child(n.text))),
      );
      if (!model.empty) content.child(div().w(1).h(14).bg(t.border).flex_none());
    }
    if (model.empty) {
      content.child(
        h_flex()
          .id("ul-empty")
          .gap(5)
          .items_center()
          .child(svg(`mods/${MOD}/icons/gauge.svg`).size(13).text_color(t.muted))
          .child(div().text_color(t.muted).child("No active CLIs")),
      );
    }
    model.groups.forEach((g) => content.child(this.compactGroup(g, t)));
    const panel = cardModel(st, now(), undefined, prefs.showRemaining);
    const cooling = this.cooling();
    return root
      .child(
        Popover.new("ul-panel")
          .anchor(left ? "bottom_left" : "bottom_right")
          .open(this.open)
          .on_open_change((open, cx) => this.setOpen(open, cx))
          .trigger(content)
          .content(this.panel === "settings" ? this.settings(t) : this.limits(panel, t)),
      )
      .child(
        this.iconButton(
          "ul-bar-refresh",
          "refresh",
          cooling ? "Refreshing quotas" : "Refresh quotas",
          !cooling,
          (cx) => this.refresh(cx),
          t,
        ),
      );
  }

  compactGroup(g, t) {
    const parts = [];
    g.segments.forEach((s, i) => {
      if (i > 0) parts.push(div().text_color(t.dim).child("/"));
      parts.push(div().whitespace_nowrap().text_color(limitColor(s.level, s.text, t)).child(s.compact));
    });
    return h_flex()
      .id(`ul-${g.providerId}`)
      .gap(7)
      .items_center()
      .flex_none()
      .child(image(g.icon).size(14))
      .when(g.mark != null, (e) => e.child(div().font_semibold().text_color(g.mark === "!" ? levelColor("warn", t) : t.dim).child(g.mark)))
      .child(h_flex().gap(5).items_center().children(parts));
  }

  // ---------- panel: limits ----------

  cardRow(r, providerId, t) {
    const statusWord = r.level === "hot" ? "Critical" : r.level === "warn" ? "High" : null;
    return v_flex()
      .gap(2)
      .child(
        h_flex()
          .id(`ul-row-${providerId}-${r.id}`)
          .gap(8)
          .items_center()
          .when(r.hint != null, (e) => e.tooltip(r.hint))
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .gap(6)
              .items_center()
              .child(div().min_w(0).truncate().text_color(t.muted).child(r.long))
              .when(statusWord != null, (e) =>
                e.child(
                  div()
                    .flex_none()
                    .text_size(10)
                    .text_color(levelColor(r.level, t))
                    .child(statusWord),
                ),
              ),
          )
          .child(usageBar(PANEL_BAR_W, r.fill, r.tick, levelColor(r.level, t), t))
          .child(
            div()
              .w(this.prefs().showRemaining ? PCT_W.remaining : PCT_W.used)
              .flex_none()
              .flex()
              .justify_end()
              .whitespace_nowrap()
              .font_medium()
              .text_color(textColor(r.level, r.percent, t))
              .child(r.percent),
          )
          .child(div().w(LEFT_W).flex_none().flex().justify_end().whitespace_nowrap().text_size(11).text_color(t.dim).child(r.left)),
      )
      .when(r.detail !== "", (e) => e.child(div().text_size(11).text_color(t.dim).truncate().child(r.detail)));
  }

  cardGroup(g, index, t) {
    return v_flex()
      .gap(7)
      .when(index > 0, (e) => e.pt(10).border_t(1).border_color(t.border))
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(image(g.icon).size(14))
          .child(div().flex_none().font_semibold().text_color(t.foreground).child(g.name))
          .when(g.plan != null, (e) =>
            e.child(div().flex_none().text_size(11).text_color(t.muted).child(g.plan)),
          )
          .child(div().flex_1())
          .when(g.dim && !g.failed, (e) =>
            e.child(
              div()
                .text_size(11)
                .text_color(levelColor("warn", t))
                .child(`Stale · ${g.status}`),
            ),
          )
      )
      .when(g.failed || (!g.dim && g.rows.length === 0), (e) =>
        e.child(div().text_size(11).text_color(g.failed ? levelColor("hot", t) : t.muted).child(g.status)),
      )
      .when(g.age != null, (e) => e.child(div().text_size(11).text_color(t.dim).child(g.age)))
      .child(v_flex().gap(6).children(g.rows.map((r) => this.cardRow(r, g.providerId, t))));
  }

  sessionBlock(v, t) {
    const stats = [v.context.detail, v.calls, v.compactions, v.last].filter(Boolean).join(" · ");
    return v_flex()
      .gap(4)
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(div().flex_none().font_semibold().text_color(t.foreground).child("Active session"))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(v.title))
          .when(v.context.fill != null, (r) => r.child(usageBar(SESSION_BAR_W, v.context.fill, null, levelColor(v.context.level, t), t)))
          .child(
            div()
              .flex_none()
              .whitespace_nowrap()
              .font_medium()
              .text_color(textColor(v.context.level, v.context.text, t))
              .child(`ctx ${v.context.text}`),
          ),
      )
      .child(div().text_size(11).text_color(t.dim).child(stats));
  }

  iconButton(id, icon, label, enabled, onClick, t) {
    return Button.new(id)
      .size(24)
      .rounded(6)
      .flex()
      .items_center()
      .justify_center()
      .accessibility_label(label)
      .tooltip(label)
      .disabled(!enabled)
      .focus((s) => s.border_1().border_color(t.accent))
      .when(enabled, (e) =>
        e
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .active((s) => s.bg(t.selected))
          .on_click((_e, cx) => onClick(cx)),
      )
      .child(svg(`mods/${MOD}/icons/${icon}.svg`).size(13).text_color(enabled ? t.muted : t.dim));
  }

  shell(t) {
    return v_flex()
      .id("ul-panel-body")
      .w(PANEL_W)
      .p(12)
      .gap(8)
      .rounded(10)
      .border(1)
      .border_color(t.border)
      .bg(t.popover)
      .shadow_lg()
      .text_size(12.5)
      .text_color(t.foreground);
  }

  limits(model, t) {
    const cooling = this.cooling();
    const body = this.shell(t).child(
      h_flex()
        .gap(8)
        .items_center()
        .child(div().font_semibold().text_size(13).text_color(t.foreground).child("AI Usage"))
        .child(div().flex_1())
        .child(this.iconButton("ul-refresh", "refresh", cooling ? "Refreshing quotas" : "Refresh quotas", !cooling, (cx) => this.refresh(cx), t))
        .child(this.iconButton("ul-settings", "gear", "Display settings", true, (cx) => this.show("settings", cx), t)),
    );
    if (model.groups.some((g) => g.rows.length > 0)) {
      const remaining = this.prefs().showRemaining;
      body.child(
        h_flex()
          .gap(8)
          .items_center()
          .justify_end()
          .text_size(10)
          .text_color(t.muted)
          .child(
            h_flex()
              .w(PANEL_BAR_W)
              .gap(4)
              .items_center()
              .child(div().w(2).h(8).rounded(1).bg(t.foreground))
              .child(remaining ? "Time left" : "Time elapsed"),
          )
          .child(div().w(remaining ? PCT_W.remaining : PCT_W.used).flex().justify_end().child(remaining ? "Left" : "Used"))
          .child(div().w(LEFT_W).flex().justify_end().child("Resets in")),
      );
    }
    if (model.empty) body.child(div().text_size(11).text_color(t.muted).child("No quota providers available."));
    model.groups.forEach((g, index) => body.child(this.cardGroup(g, index, t)));
    const session = sessionView(this.session?.data, this.session?.title);
    if (session) body.child(v_flex().pt(10).border_t(1).border_color(t.border).child(this.sessionBlock(session, t)));
    return body;
  }

  // ---------- panel: settings ----------

  check(id, on, label, onToggle, t, indent = 0, extra = null) {
    return Checkbox.new(id)
      .flex()
      .checked(on)
      .gap(8)
      .items_center()
      .pl(indent)
      .py(4)
      .px(4)
      .rounded(5)
      .cursor_pointer()
      .focus((s) => s.border_1().border_color(t.accent))
      .hover((s) => s.bg(t.hover))
      .active((s) => s.bg(t.selected))
      .on_change((_checked, cx) => {
        onToggle();
        cx.notify();
      })
      .child(
        div()
          .size(14)
          .rounded(3.5)
          .border(1)
          .border_color(on ? t.accent : t.dim)
          .bg(on ? t.accent : t.surface)
          .flex()
          .items_center()
          .justify_center()
          .text_size(9.5)
          .font_bold()
          .text_color(t.accent_foreground)
          .child(on ? "✓" : ""),
      )
      .children(label)
      .when(extra != null, (e) => e.child(div().text_size(11).text_color(t.dim).truncate().child(extra)));
  }

  settings(t) {
    const prefs = this.prefs();
    const st = states();
    const save = (p) => setShared(KEY_PREFS, p);
    const rows = [];
    for (const p of PROVIDERS) {
      const s = st[p.id] ?? {};
      const on = isShown(prefs, p.id);
      const reason = s.installed === false ? "not installed" : s.report && s.report.status !== "ok" ? s.report.message : null;
      rows.push(
        this.check(
          `p-${p.id}`,
          on,
          [image(p.icon).size(13), div().text_color(s.installed === false ? t.dim : t.foreground).child(p.name)],
          () => save(toggleProvider(this.prefs(), p.id)),
          t,
          0,
          reason,
        ),
      );
      const windows = (s.report?.status === "ok" ? s.report : s.lastGood)?.windows ?? [];
      for (const w of windows) {
        rows.push(
          this.check(
            `w-${p.id}-${w.id}`,
            on && isShown(prefs, p.id, w.id),
            [div().text_color(on ? t.muted : t.dim).child(w.long)],
            () => save(toggleWindow(this.prefs(), p.id, w.id)),
            t,
            21,
          ),
        );
      }
    }
    return this.shell(t)
      .child(
        h_flex()
          .pb(8)
          .border_b(1)
          .border_color(t.border)
          .gap(6)
          .items_center()
          .child(this.iconButton("ul-back", "back", "Back to usage", true, (cx) => this.show("limits", cx), t))
          .child(div().font_semibold().text_size(13).child("AI Usage Settings")),
      )
      .child(div().text_size(11).text_color(t.dim).child("Choose which quotas appear in the bottom status strip."))
      .child(v_flex().gap(1).children(rows))
      .child(div().h(1).bg(t.border).flex_none())
      .child(
        this.check(
          "opt-remaining",
          prefs.showRemaining,
          [div().text_color(t.foreground).child("Show remaining quota instead of used")],
          () => save(toggleShowRemaining(this.prefs())),
          t,
        ),
      )
      .child(div().h(1).bg(t.border).flex_none())
      .child(
        v_flex()
          .gap(1)
          .child(div().font_semibold().pb(2).child("Active session in status strip"))
          .children(
            ["Context", "Calls", "Compactions"].map((name) => {
              const row = name.toLowerCase();
              return this.check(
                `s-${row}`,
                isOnBar(prefs, row),
                [div().text_color(t.foreground).child(name)],
                () => save(toggleOnBar(this.prefs(), row)),
                t,
              );
            }),
          ),
      );
  }

  render(cx) {
    const terminal = focused()?.terminal ?? null;
    if (terminal !== this.terminal) {
      this.terminal = terminal;
      this.session = null;
      this.readSession(cx);
    }
    const asked = shared(KEY_REFRESH) ?? 0;
    if (asked !== this.seenRefresh) {
      this.seenRefresh = asked;
      for (const p of PROVIDERS) this.fetch(p, cx);
    }
    return this.renderBar(cx);
  }
}
