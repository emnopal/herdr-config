// What the bar and its quota panel show, as plain data. Pure: no Herdr imports.
import { timeLeft, level, pace, ago } from "./format.js";
import { isShown } from "./prefs.js";
import { PROVIDERS } from "../providers/index.js";

const STALE_AFTER = 15 * 60; // s

export function segmentView(w, now, remaining = false) {
  if (w.resetsAt != null && w.resetsAt <= now) {
    return { text: "--", compact: "--", level: "ok" };
  }
  const text = `${remaining ? 100 - w.percent : w.percent}%`;
  const minutes = w.resetsAt == null ? null : Math.ceil((w.resetsAt - now) / 60);
  const reset = minutes == null ? "" : ` · ${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
  const label = ["5h", "wk"].includes(w.short) ? "" : ` ${w.short}`;
  return {
    text,
    compact: `${text}${label}${reset}`,
    level: level(w.percent),
  };
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const VERDICT = { "on pace": "you're on pace", ahead: "you're using it up too fast", under: "you have room to spare" };

// What the tick means, in this limit's own numbers. No tick, nothing to explain.
function tickHint(percent, p, remaining) {
  if (!p) return null;
  if (remaining) return `Tick: ${Math.round((1 - p.elapsed) * 100)}% of the time is left.\nYou have ${100 - percent}% left, so ${VERDICT[p.verdict]}.`;
  return `Tick: ${Math.round(p.elapsed * 100)}% of the time has passed.\nYou've used ${percent}%, so ${VERDICT[p.verdict]}.`;
}

function cardRow(w, now, remaining = false) {
  if (w.resetsAt != null && w.resetsAt <= now) {
    return { id: w.id, long: w.long, percent: "--", level: "ok", fill: 0, tick: null, hint: null, left: "", detail: "Resetting, waiting for a new reading" };
  }
  const p = pace(w, now);
  const shown = remaining ? 100 - w.percent : w.percent;
  return {
    id: w.id,
    long: w.long,
    percent: remaining ? `${shown}% left` : `${shown}%`,
    level: level(w.percent),
    fill: Math.min(1, Math.max(0, shown / 100)),
    tick: p == null ? null : remaining ? 1 - p.elapsed : p.elapsed,
    hint: tickHint(w.percent, p, remaining),
    left: w.resetsAt != null ? timeLeft(w.resetsAt - now) : "",
    detail: "",
  };
}

// The quota panel shows every known window, including those hidden from the bar.
export function cardModel(states, now, providers = PROVIDERS, remaining = false) {
  const groups = [];
  for (const p of providers) {
    const { report = null, lastGood = null, installed = null } = states[p.id] ?? {};
    if (installed === false) continue;
    const g = { providerId: p.id, name: p.name, icon: p.icon, plan: null, status: "loading…", failed: false, dim: false, age: null, rows: [] };
    if (report?.status === "ok") {
      g.plan = report.plan ? cap(report.plan) : null;
      g.status = `updated ${ago(report.observedAt, now)}`;
      g.dim = now - report.observedAt > STALE_AFTER;
      g.rows = report.windows.map((w) => cardRow(w, now, remaining));
    } else if (report) {
      g.status = report.message ?? report.status;
      g.failed = true;
      g.dim = true;
      g.age = lastGood ? `Last reading ${ago(lastGood.observedAt, now)}` : null;
      g.rows = (lastGood?.windows ?? []).map((w) => cardRow(w, now, remaining));
    }
    groups.push(g);
  }
  return { groups, empty: groups.length === 0 };
}
// ProviderState: { report: Report|null, lastGood: Report|null, installed: true|false|null }
export function barModel(states, prefs, now, providers = PROVIDERS) {
  const groups = [];
  for (const p of providers) {
    if (!isShown(prefs, p.id)) continue;
    const st = states[p.id] ?? { report: null, lastGood: null, installed: null };
    if (st.installed === false) continue;
    let mark = null;
    let source = st.report;
    if (!st.report) {
      mark = "…";
      source = null;
    } else if (st.report.status !== "ok") {
      mark = "!";
      source = st.lastGood;
    }
    const segments = (source?.windows ?? [])
      .filter((w) => isShown(prefs, p.id, w.id))
      .map((w) => segmentView(w, now, prefs.showRemaining));
    const dim = mark === "!" || (source != null && now - source.observedAt > STALE_AFTER);
    groups.push({ providerId: p.id, name: p.name, icon: p.icon, mark, dim, segments });
  }
  return { groups, empty: groups.length === 0 };
}
