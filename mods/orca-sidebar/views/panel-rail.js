// Far-right vertical activity rail: switches or collapses the docked side panel
// (Files, Search, Git, Pull Requests, Issues), anchors utility cards to their
// buttons, and keeps space shortcuts active when the left sidebar is hidden.
import { div, svg } from "gpui-kit";
import { Popover, v_flex } from "gpui-base";
import { theme, run, props, layout, spaces, updates, window, openOverlay, shared, setShared, nextCommand } from "herdr";
import { findNode } from "./find-node.js";
import { stepSpace, stepAgent } from "./space-nav.js";
import { readAgents, tally, subTree, allSpaceIds } from "./space-agents.js";
import { kidStatus } from "./agents.js";
import { RailCards } from "./rail-cards.js";

const writeShared = (k, v) => {
  if (typeof setShared === "function") setShared(k, v);
};

const ITEMS = [
  { id: "files", label: "Files", shortcut: "⌘⇧E", icon: "mods/orca-sidebar/icons/folder.svg" },
  { id: "project-search", label: "Search", shortcut: "⌘⇧F", icon: "mods/file-editor/search.svg" },
  { id: "git-controls", label: "Git", shortcut: "⌃⇧G", icon: "mods/orca-sidebar/icons/git-branch.svg" },
  { id: "changes", label: "Changes", shortcut: "", icon: "mods/orca-sidebar/icons/git-branch.svg" },
  { id: "pull-requests", label: "Pull Requests", shortcut: "", icon: "mods/orca-sidebar/icons/pull-request.svg" },
  { id: "linear-issues", label: "Issues", shortcut: "", icon: "mods/orca-sidebar/icons/issue.svg" },
];

const UTILITY_IDS = ["automations", "agents-toggle", "machine-add", "mod-settings", "settings", "panel-collapse"];

function dirtyTabsInSpace(space) {
  if (!space?.tabs?.length) return 0;
  const dirty = new Set(shared("file-editor.dirtyFiles") ?? []);
  if (!dirty.size) return 0;
  const openTabs = shared("file-editor.openTabs") ?? {};
  let count = 0;
  for (const tab of space.tabs) {
    for (const [key, entry] of Object.entries(openTabs)) {
      const match = entry?.tabId ? entry.tabId === tab.id : entry?.tabName === tab.name;
      if (match && dirty.has(key)) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

function goToBlocked(view) {
  for (const list of view.bySpace.values()) {
    for (const a of list) {
      if (a.status === "blocked") return run("pane.focus", { pane: a.pane });
      const sub = subTree(view.all, a.address).find((s) => kidStatus(s.t, view.status) === "blocked");
      if (!sub) continue;
      const pane = view.paneOf.get(sub.t.address);
      return pane ? run("pane.focus", { pane }) : run("terminal.peek", { terminal: sub.t.address });
    }
  }
}

export class PanelRail {
  init(_props, cx) {
    this.focusHandles = {};
    this.bounds = {};
    this.cards = new RailCards();
    this.openCard = null;
    if (cx?.focus_handle) {
      for (const item of ITEMS) this.focusHandles[item.id] = cx.focus_handle();
      for (const id of UTILITY_IDS) this.focusHandles[id] = cx.focus_handle();
    }
    cx.spawn(async () => {
      for (;;) {
        const c = await nextCommand();
        if (c === "toggle-panel") this.toggle();
        else if (c === "toggle-agents") this.openAgentsPopup();
        else if (c === "next-space") stepSpace(1);
        else if (c === "prev-space") stepSpace(-1);
        else if (c === "next-agent") stepAgent(1);
        else if (c === "prev-agent") stepAgent(-1);
      }
    });
  }

  panel() {
    return findNode(layout(), props()?.target ?? "panel");
  }

  body() {
    return findNode(layout(), "panel-body");
  }

  toggle() {
    const panel = this.panel();
    if (panel) run("layout.toggle", { id: panel.id });
  }

  popupAt(id, width, height) {
    const b = this.bounds[id];
    if (b) {
      return {
        x: Math.max(12, Math.round(b.x - width - 8)),
        y: Math.max(12, Math.round(b.y + b.height - height)),
      };
    }
    const wb = window()?.bounds;
    const winW = Array.isArray(wb) ? wb[2] : 1440;
    const winH = Array.isArray(wb) ? wb[3] : 900;
    return {
      x: Math.max(12, Math.round(winW - 46 - width - 10)),
      y: Math.max(12, Math.round(winH - 40 - height)),
    };
  }

  openAutomationsPopup() {
    openOverlay({
      mod: "automations",
      kind: "popup",
      frame: "none",
      width: 400,
      height: 460,
      at: this.popupAt("automations", 400, 460),
    });
  }

  openAgentsPopup() {
    openOverlay({
      mod: "orca-sidebar",
      kind: "popup",
      frame: "none",
      width: 356,
      height: 380,
      at: this.popupAt("agents-toggle", 356, 380),
      props: { view: "agents", popup: true },
    });
  }

  openMachinePopup() {
    openOverlay({
      mod: "machine-add",
      kind: "popup",
      width: 420,
      at: this.popupAt("machine-add", 420, 380),
    });
  }

  activate(id) {
    const panel = this.panel();
    const body = this.body();
    if (!panel || !body?.children?.some((c) => c.id === id)) return;
    if (!panel.hidden && body?.active === id) {
      run("layout.hide", { id: panel.id });
      return;
    }
    run("layout.select", { stack: "panel-body", child: id });
    if (panel.hidden) run("layout.show", { id: panel.id });
    if (id === "project-search") writeShared("file-editor.focusSearch", { at: Date.now() });
    else if (id === "files") writeShared("file-editor.focusExplorer", { at: Date.now() });
    else if (id === "git-controls") writeShared("crew.panel-focus", { mod: "git", at: Date.now() });
  }

  shownItems(body) {
    const ids = new Set((body?.children ?? []).map((c) => c.id));
    const hasGitControls = ids.has("git-controls");
    return ITEMS.filter((item) => ids.has(item.id) && !(hasGitControls && item.id === "changes"));
  }

  badgeFor(id, space, spaceBadges) {
    if (id === "files") return dirtyTabsInSpace(space);
    if (id === "git-controls" || id === "changes") return spaceBadges?.changes ?? 0;
    if (id === "pull-requests") return spaceBadges?.prs ?? 0;
    if (id === "linear-issues") return spaceBadges?.issues ?? 0;
    return 0;
  }

  moveFocus(order, fromId, delta) {
    const idx = order.indexOf(fromId);
    if (idx < 0 || !order.length) return;
    const nextId = order[(idx + delta + order.length) % order.length];
    this.focusHandles[nextId]?.focus?.();
  }

  setCard(id, open, cx) {
    if (open) {
      this.openCard = id;
      if (id === "automations") this.cards.refreshAutomations(cx);
      if (id === "machine-add") this.cards.refreshMachines(cx);
    } else if (this.openCard === id) {
      this.openCard = null;
    }
    cx.notify();
  }

  railButton({
    id,
    icon,
    label,
    tip: customTip = "",
    shortcut = "",
    on = false,
    badge = 0,
    dot = false,
    role = "tab",
    position = null,
    order,
    card = null,
    onClick,
    onBadgeClick = null,
  }) {
    const t = theme();
    const handle = this.focusHandles[id];
    const expanded = card != null && this.openCard === id;
    const isFocused = Boolean(handle?.is_focused?.());
    const tipBase = customTip || (role === "tab" && on ? `Hide ${label}` : label);
    const tip = shortcut ? `${tipBase} (${shortcut})` : tipBase;
    const a11y = badge > 0 ? `${label} (${badge})` : label;
    const badgeText = badge > 99 ? "99+" : String(badge);
    const badgeWidth = badgeText.length > 2 ? 25 : badgeText.length > 1 ? 20 : 16;

    const btn = div()
      .id(`rail-${id}`)
      .size(34)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(8)
      .cursor_pointer()
      .role(role)
      .accessibility_label(a11y)
      .when(card == null, (el) => el.tooltip(tip))
      .tab_index(0)
      .when(Boolean(handle), (el) => el.track_focus(handle))
      .when(role === "tab", (el) => el.aria_selected(on))
      .when(Boolean(position), (el) => el.set_position(position[0], position[1]))
      .bg(on || expanded ? t.hover : t.chrome)
      .text_color(on ? t.foreground : t.dim)
      .when(isFocused, (el) => el.border_1().border_color(t.accent))
      .hover((s) => s.bg(on ? t.hover : t.raised).text_color(t.foreground))
      .active((s) => s.bg(t.selected).text_color(t.foreground))
      .on_mouse_move((e) => {
        if (e?.bounds) this.bounds[id] = e.bounds;
      })
      .when(card == null, (el) => el
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          cx.stop_propagation();
          onClick();
        }))
      .on_key_down((e, cx) => {
        const key = String(e.key ?? "").toLowerCase();
        if (key === "enter" || key === " " || key === "space") {
          cx.stop_propagation();
          if (card != null) this.setCard(id, !expanded, cx);
          else onClick();
        } else if (key === "arrowdown") {
          cx.stop_propagation();
          this.moveFocus(order, id, 1);
        } else if (key === "arrowup") {
          cx.stop_propagation();
          this.moveFocus(order, id, -1);
        } else if (key === "escape" && card == null) {
          const panel = this.panel();
          if (panel && !panel.hidden) {
            cx.stop_propagation();
            run("layout.hide", { id: panel.id });
          }
        }
      })
      .child(svg(icon).size(16).flex_none());

    const slot = div()
      .id(`rail-slot-${id}`)
      .relative()
      .w(44)
      .h(38)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .when(on, (el) =>
        el.child(
          div()
            .id(`rail-active-${id}`)
            .absolute()
            .left(0)
            .top(11)
            .w(2)
            .h(16)
            .rounded(1)
            .bg(t.accent),
        ),
      )
      .child(btn)
      .when(badge > 0, (el) =>
        el.child(
          div()
            .id(`rail-badge-${id}`)
            .absolute()
            .top(0)
            .right(2)
            .w(badgeWidth)
            .h(16)
            .rounded(8)
            .flex()
            .items_center()
            .justify_center()
            .bg(t.accent)
            .border_1()
            .border_color(t.chrome)
            .text_size(9.5)
            .line_height(10)
            .font_semibold()
            .text_color(t.accent_foreground)
            .cursor_pointer()
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              if (onBadgeClick) onBadgeClick();
              else if (card != null) this.setCard(id, !expanded, cx);
              else onClick();
            })
            .child(badgeText),
        ),
      )
      .when(badge <= 0 && dot, (el) =>
        el.child(
          div()
            .id(`rail-dot-${id}`)
            .absolute()
            .top(4)
            .right(6)
            .size(8)
            .rounded_full()
            .bg(t.accent)
            .border_1()
            .border_color(t.chrome),
        ),
      );
    if (card == null) return slot;
    return Popover.new(`rail-card-${id}`)
      .anchor("right_center")
      .open(expanded)
      .on_open_change((open, cx) => this.setCard(id, open, cx))
      .trigger(slot)
      .content(card(() => {
        this.openCard = null;
        onClick();
      }));
  }

  render() {
    const t = theme();
    const panel = this.panel();
    const body = this.body();
    const agentView = readAgents();
    const { count: agentCount, blocked: blockedCount } = tally(agentView, allSpaceIds());
    const updateReady = Boolean(updates()?.app?.ready);
    const space = spaces().find((s) => s.active);
    const spaceBadges = space ? (shared("orca-sidebar.space-badges") ?? {})[space.id] : null;
    const items = panel ? this.shownItems(body) : [];
    const bottomOrder = [
      "automations",
      "agents-toggle",
      "machine-add",
      "mod-settings",
      "settings",
      ...(panel ? ["panel-collapse"] : []),
    ];
    const order = [...items.map((i) => i.id), ...bottomOrder];

    return v_flex()
      .id("panel-rail")
      .size_full()
      .py(6)
      .items_center()
      .bg(t.chrome)
      .border_l(1)
      .border_color(t.border)
      .role("toolbar")
      .accessibility_label("Right sidebar panels")
      .child(
        v_flex()
          .id("panel-rail-top")
          .gap(4)
          .items_center()
          .role("tab_list")
          .children(
            items.map((item, index) =>
              this.railButton({
                id: item.id,
                icon: item.icon,
                label: item.label,
                shortcut: item.shortcut,
                on: Boolean(panel && !panel.hidden && body?.active === item.id),
                badge: this.badgeFor(item.id, space, spaceBadges),
                role: "tab",
                position: [index + 1, items.length],
                order,
                onClick: () => this.activate(item.id),
              }),
            ),
          ),
      )
      .child(div().flex_1())
      .child(
        v_flex()
          .id("panel-rail-bottom")
          .gap(4)
          .items_center()
          .child(
            this.railButton({
              id: "automations",
              icon: "mods/sidebar-nav/automations.svg",
              label: "Automations",
              role: "button",
              order,
              card: (openFull) => this.cards.renderAutomations(openFull),
              onClick: () => this.openAutomationsPopup(),
            }),
          )
          .child(
            this.railButton({
              id: "agents-toggle",
              icon: "mods/orca-sidebar/icons/bot.svg",
              label: "Agents",
              shortcut: "⌘⇧A",
              badge: agentCount,
              role: "button",
              order,
              card: (openFull) => this.cards.renderAgents(openFull),
              onClick: () => this.openAgentsPopup(),
              onBadgeClick: blockedCount > 0 ? () => goToBlocked(agentView) : null,
            }),
          )
          .child(
            this.railButton({
              id: "machine-add",
              icon: "mods/orca-sidebar/icons/monitor.svg",
              label: "Add machine",
              role: "button",
              order,
              card: (openFull) => this.cards.renderMachines(openFull),
              onClick: () => this.openMachinePopup(),
            }),
          )
          .child(
            this.railButton({
              id: "mod-settings",
              icon: "mods/sidebar-nav/settings.svg",
              label: "Mod settings",
              role: "button",
              order,
              onClick: () => run("mod.open", { name: "better-config" }),
            }),
          )
          .child(
            this.railButton({
              id: "settings",
              icon: "mods/orca-sidebar/icons/settings.svg",
              label: "Settings",
              tip: updateReady ? "Settings (update ready)" : "Settings",
              dot: updateReady,
              role: "button",
              order,
              onClick: () => run("app.settings"),
            }),
          )
          .when(Boolean(panel), (el) =>
            el.child(
              this.railButton({
                id: "panel-collapse",
                icon: "mods/orca-sidebar/icons/panel-right.svg",
                label: panel.hidden ? "Show panel" : "Hide panel",
                shortcut: "⌘⇧B",
                on: false,
                badge: 0,
                role: "button",
                order,
                onClick: () => this.toggle(),
              }),
            ),
          ),
      );
  }
}
