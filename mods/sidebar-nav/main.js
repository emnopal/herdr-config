// Sidebar nav: Orca-style links above Spaces that open Automations and Issues as popups.
// The popup's size and look live in each mod's mod.json `overlay`; mod.open again closes it.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, run, props, spaces, focused } from "herdr";

const LINKS = [
  ["automations", "Automations", "mods/sidebar-nav/automations.svg"],
  ["issues", "Issues", "mods/sidebar-nav/issues.svg"],
  ["better-config", "Mod settings", "mods/sidebar-nav/settings.svg"],
];
// props.links picks a separate set instead (e.g. its own sidebar section).
const EXTRA = { "api-client": ["api-client", "API Client", "mods/sidebar-nav/api.svg"] };

export default class SidebarNav extends View {
  init() {
    this.width = Infinity;
  }

  render() {
    const t = theme(), collapsed = this.width < 160;
    return v_flex().id("sidebar-nav").size_full().px(8).pt(4).gap(1).bg(t.chrome).text_size(13)
      .on_size_change((size, cx) => { if (size.width !== this.width) { this.width = size.width; cx.notify(); } })
      .children([...(props()?.links ? props().links.map((k) => EXTRA[k]).filter(Boolean) : LINKS), ...(!props()?.links && props()?.gitTools ? [["git-graph", "Detailed Git Graph", "mods/git-graph/icons/expand.svg"]] : [])].map(([mod, label, icon]) =>
        h_flex().id(`nav-${mod}`).h(30).flex_none().px(8).gap(10).items_center().rounded(7).cursor_pointer()
          .when(collapsed, (el) => el.justify_center().px(0))
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .role("button").accessibility_label(label).tooltip(label)
          .on_click(() => {
            if (mod === "git-graph" || mod === "api-client") {
              const space = spaces().find(s => s.active);
              const existing = space?.tabs.find(t => t.name === label);
              if (existing) run("tab.select", { id: existing.id });
              else run("tab.new", { name: label, mod, props: { folder: focused()?.cwd || space?.folder, on: space?.machine } });
            } else if (mod === "issues" && props()?.issuesPanel) {
              run("layout.select", { stack: "panel-body", child: "linear-issues" });
              run("layout.show", { id: "panel" });
            } else run("mod.open", { name: mod });
          })
          .child(svg(icon).size(16).flex_none())
          .when(!collapsed, (el) => el.child(div().flex_1().min_w(0).truncate().child(label)))));
  }
}
