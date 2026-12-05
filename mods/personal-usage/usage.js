// Plan usage for Claude Code and Codex, as Bettr reads it.
// Read-only CLI requests; authentication stays with each CLI.

import { exec, appHome } from "herdr";

export const USAGE_EVERY = 3 * 60_000;
const MAX_WAIT = 15 * 60_000;

const label = (minutes) => ({ 300: "5-hour", 10080: "Weekly" })[minutes] ?? (minutes ? `${Math.round(minutes / 60)}h` : "Limit");
const clamp = (n) => Math.max(0, Math.min(100, Number(n)));
const ms = (v) => (typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : v ? Date.parse(v) : null);

// Both usage views share the CLI-based cross-platform collector.
async function collect(provider) {
  const r = await exec("node", [`${appHome()}/mods/usage-limits/helpers/collect.cjs`, provider], { timeout: 25000 });
  if (r.code !== 0) throw new Error(`${provider} usage unavailable`);
  return JSON.parse(r.stdout);
}

export async function claudeUsage() {
  const m = await collect("claude");
  const body = m.response?.response;
  if (m.response?.subtype !== "success") throw new Error("Claude usage unavailable");
  const r = body?.rate_limits;
  if (!r) return [];
  if (Array.isArray(r.limits)) return r.limits.filter(w => w.percent != null).map(w => ({ label: w.kind === "session" ? "5-hour" : "Weekly", used: clamp(w.percent), resetsAt: ms(w.resets_at) }));
  return [["5-hour", r.five_hour], ["Weekly", r.seven_day]].filter(([,w]) => w).map(([name,w]) => ({ label: name, used: clamp(w.utilization), resetsAt: ms(w.resets_at) }));
}

export async function codexUsage() {
  const m = await collect("codex");
  // A stale log is not a live quota reading.
  const r = m.result?.rateLimits;
  if (!r) return null;
  return [r.primary, r.secondary].filter(Boolean).map(w => ({ label: label(w.windowDurationMins), used: clamp(w.usedPercent), resetsAt: ms(w.resetsAt) }));
}

// Next Claude request after a failure: 3, 6, 12, then 15 minutes, or longer if the server asks.
export const backoff = (failures, retryAfter = 0) => Math.max(Math.min(USAGE_EVERY * 2 ** Math.max(failures - 1, 0), MAX_WAIT), Math.min(retryAfter, 3600) * 1000);

export async function agyUsage() {
  const reply = await collect("antigravity").catch(() => null);
  const groups = reply?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  const out = [];
  for (const g of groups) {
    const prefix = !g?.name || /^gemini\b/i.test(g.name) ? "" : `${g.name.replace(/\s+models$/i, "")} · `;
    for (const b of g?.buckets ?? []) {
      if (!b || b.disabled || b.remaining_fraction == null) continue;
      const rem = Number(b.remaining_fraction);
      const resetsAt = ms(b.reset_time);
      if (prefix && rem >= 1 && (!resetsAt || resetsAt <= 0)) continue;
      const name = b.window === "5h" ? "5-hour" : b.window === "weekly" ? "Weekly" : (b.name || "Limit");
      out.push({ label: `${prefix}${name}`, used: clamp((1 - rem) * 100), resetsAt: resetsAt > 0 ? resetsAt : null, order: b.window === "5h" ? 0 : 1 });
    }
  }
  out.sort((a, b) => a.order - b.order);
  return out.length ? out.map(({ order: _, ...w }) => w) : null;
}
