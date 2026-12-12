import { exec, panes, run, setShared, shared, spaces } from "herdr";
import { isTabMatchingFile, mergeOpenTabEntry, resolveFileTab, toFileKey } from "./file-logic.js";

function stripLinkCoordinates(raw) {
  let text = String(raw ?? "").trim();
  if (text.startsWith("file://")) {
    try {
      text = decodeURIComponent(text.replace(/^file:\/\/(?:localhost)?/, ""));
    } catch {
      text = text.replace(/^file:\/\/(?:localhost)?/, "");
    }
    return text;
  }
  text = text.replace(/#L\d+(?:-L?\d+)?$/i, "");
  text = text.replace(/:\d+(?:-\d+)?(?::\d+)?$/, "");
  return text;
}

function normalizePosixPath(input) {
  const parts = String(input ?? "").split("/");
  const leading = input.startsWith("/");
  const stack = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return (leading ? "/" : "") + stack.join("/");
}

export async function handleLink(click) {
  const { link, source } = click ?? {};
  if (!link || link.kind !== "file") return "pass";

  const on = source?.machine ?? null;
  let fullPath = typeof link.path === "string" && link.path.length > 0 ? link.path : null;
  if (!fullPath) {
    const cleaned = stripLinkCoordinates(link.raw);
    if (!cleaned) return "pass";
    if (cleaned.startsWith("/")) fullPath = normalizePosixPath(cleaned);
    else if (source?.cwd) fullPath = normalizePosixPath(`${source.cwd}/${cleaned}`);
    else return "pass";
  }

  const check = await exec("test", ["-f", fullPath], { on }).catch(() => null);
  if (!check || check.code !== 0) return "pass";

  const space = (spaces() || []).find((s) => s.id === source?.space) || (spaces() || []).find((s) => s.active);
  if (!space) return "pass";

  const slash = fullPath.lastIndexOf("/");
  const parentDir = slash > 0 ? fullPath.slice(0, slash) : "/";
  let root = space.folder && fullPath.startsWith(`${space.folder}/`) ? space.folder : parentDir;
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: parentDir, on }).catch(() => null);
  if (top?.code === 0 && top.stdout.trim() && fullPath.startsWith(`${top.stdout.trim()}/`)) {
    root = top.stdout.trim();
  }
  const relFile = fullPath.startsWith(`${root}/`) ? fullPath.slice(root.length + 1) : fullPath.slice(slash + 1);
  const fileKey = toFileKey(root, relFile);

  const line = Number.isInteger(link.line) && link.line >= 1 ? link.line : null;
  const column = line && Number.isInteger(link.column) && link.column >= 1 ? link.column : 1;
  if (line) {
    setShared("file-editor.pendingGoto", {
      fileKey,
      line,
      column,
      timestamp: Date.now(),
    });
  }

  const activeTabs = space.tabs ?? [];
  const allTabs = (spaces() || []).flatMap((s) => s.tabs || []);
  const openTabsMap = shared("file-editor.openTabs") || {};
  const editorTabIds = new Set(
    (panes() || []).filter((p) => p.mod === "file-editor").map((p) => p.tab)
  );
  const { existingTabId, tabName, updatedOpenTabs } = resolveFileTab(
    relFile,
    root,
    activeTabs,
    openTabsMap,
    allTabs,
    editorTabIds
  );

  if (existingTabId) {
    setShared("file-editor.openTabs", {
      ...updatedOpenTabs,
      [fileKey]: mergeOpenTabEntry(updatedOpenTabs[fileKey], { preview: false }),
    });
    run("tab.select", { id: existingTabId });
    return "handled";
  }

  setShared("file-editor.openTabs", {
    ...updatedOpenTabs,
    [fileKey]: mergeOpenTabEntry(updatedOpenTabs[fileKey], {
      root,
      file: relFile,
      tabName,
      preview: false,
    }),
  });
  const tabProps = { folder: root, file: relFile };
  if (on) tabProps.on = on;
  if (line) tabProps.goto = { line, column };
  run("tab.new", { space: space.id, name: tabName, mod: "file-editor", props: tabProps });
  return "handled";
}
