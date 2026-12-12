import { notify, setShared, shared, spaces, panes, run, openOverlay } from "herdr";
import { exec } from "./kit.js";
import { dialogFor, dialogHeight, doneText } from "./git.js";
import { executeAction } from "./execute.js";

// Runs an action's git commands in order, stopping at the first failure. Every
// graph copy refreshes after, whether or not its folder watch saw the change.
export async function perform(action, values, ctx, { toast = true } = {}) {
  try {
    const result = await executeAction(action, values, ctx, exec);
    if (!result.ok) {
      if (toast) notify({ title: "Couldn't do that", body: result.message, level: "error" });
      return result;
    }
    notify({ title: doneText(action, values), level: "success", timeout: 3000 });
    // A Manygit row that failed in Fetch all reads as fetched again.
    if (action.type === "fetch") setShared("git-graph.fetched", { root: ctx.root, at: Date.now() });
    return { ok: true };
  } catch (e) {
    const message = String(e?.message ?? e);
    if (toast) notify({ title: "Git didn't run", body: message, level: "error" });
    return { ok: false, message };
  } finally {
    setShared("git-graph.changed", Date.now());
  }
}

// Opens the action's dialog; false when it has none and should run at once.
export function openDialog(action, ctx) {
  const spec = dialogFor(action, ctx);
  if (!spec) return false;
  openOverlay({ mod: "git", kind: "dialog", width: 420, height: dialogHeight(spec), props: { role: "dialog", action, ctx } });
  return true;
}

// Opens a repository-relative file in `file-editor`, reusing an open tab in this space and optionally jumping to `line`.
export function openFileInEditor({ root, on = null, path, line = null }) {
  const rel = String(path ?? "").replace(/\/$/, "");
  if (!root || !rel) return;
  const activeSpace = spaces().find((s) => s.active);
  if (!activeSpace) return;
  const fullPath = `${root}/${rel}`;
  const targetLine = Number.isInteger(line) && line >= 1 ? line : null;
  if (targetLine) {
    setShared("file-editor.pendingGoto", {
      fileKey: fullPath,
      line: targetLine,
      column: 1,
      timestamp: Date.now(),
    });
  }
  const openTabs = shared("file-editor.openTabs") ?? {};
  const entry = openTabs[fullPath];
  const existing = entry?.tabId && activeSpace.tabs?.find((t) => t.id === entry.tabId && !t.settled);
  if (existing && panes().some((p) => p.tab === existing.id && p.mod === "file-editor")) {
    setShared("file-editor.openTabs", { ...openTabs, [fullPath]: { ...entry, preview: false } });
    run("tab.select", { id: existing.id });
    return;
  }
  const baseName = rel.split("/").pop();
  const collision = activeSpace.tabs?.some((t) => t.name === baseName);
  const tabName = collision && rel.includes("/") ? rel.split("/").slice(-2).join("/") : baseName;
  setShared("file-editor.openTabs", {
    ...openTabs,
    [fullPath]: { root, file: rel, tabName, tabId: null, preview: false },
  });
  const tabProps = { folder: root, file: rel };
  if (on) tabProps.on = on;
  if (targetLine) tabProps.goto = { line: targetLine, column: 1 };
  run("tab.new", { space: activeSpace.id, name: tabName, mod: "file-editor", props: tabProps });
}
