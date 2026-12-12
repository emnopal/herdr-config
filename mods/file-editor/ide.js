/**
 * IDE helpers for the File Editor: document outline and Git blame parsing.
 * Pure functions so they can be tested without the host.
 */

// ponytail: regex outline, not a parser. Covers the common declaration forms;
// swap for a language server when nested/exotic syntax matters.
const SYMBOL_PATTERNS = [
  // JS/TS
  [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)/, "function"],
  [/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([\w$]+)/, "class"],
  [/^\s*(?:export\s+)?(?:interface|type|enum)\s+([\w$]+)/, "type"],
  [/^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[\w$]+)\s*=>/, "function"],
  [/^\s+(?:static\s+|async\s+|get\s+|set\s+|#)*([\w$]+)\s*\([^)]*\)\s*\{\s*$/, "method"],
  // Python / Ruby
  [/^\s*(?:async\s+)?def\s+([\w?!]+)/, "function"],
  [/^\s*class\s+(\w+)/, "class"],
  [/^\s*module\s+(\w+)/, "module"],
  // Go / Rust / Swift / Kotlin
  [/^\s*func\s+(?:\([^)]*\)\s*)?(\w+)/, "function"],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+(\w+)/, "function"],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|impl(?:<[^>]*>)?)\s+(\w+)/, "type"],
  [/^\s*(?:public\s+|private\s+|internal\s+)?(?:fun|struct|protocol|extension)\s+(\w+)/, "function"],
  // Shell
  [/^\s*(?:function\s+)?([\w-]+)\s*\(\)\s*\{/, "function"],
  // Markdown headings
  [/^(#{1,6})\s+(.+?)\s*#*$/, "heading"],
];

const KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "return", "else", "do", "with", "function"]);

/**
 * Lists declarations in `text` as `{ name, kind, line, offset, depth }`.
 * `line` is 1-based, `offset` is the character offset of the line start.
 */
export function extractSymbols(text) {
  const symbols = [];
  let offset = 0;
  const lines = String(text ?? "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const [pattern, kind] of SYMBOL_PATTERNS) {
      const m = line.match(pattern);
      if (!m) continue;
      const heading = kind === "heading";
      const name = heading ? m[2] : m[1];
      if (!heading && KEYWORDS.has(name)) continue;
      const depth = heading ? m[1].length - 1 : Math.floor((line.match(/^[ \t]*/)[0].replace(/\t/g, "  ").length) / 2);
      symbols.push({ name, kind, line: i + 1, offset, depth: Math.min(depth, 6) });
      break;
    }
    offset += line.length + 1;
  }
  return symbols;
}

/** Fuzzy-ish filter: every query character in order, case-insensitive. */
export function filterSymbols(symbols, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return symbols;
  return symbols.filter(({ name }) => {
    const n = name.toLowerCase();
    let at = 0;
    for (const ch of q) {
      at = n.indexOf(ch, at);
      if (at < 0) return false;
      at++;
    }
    return true;
  });
}

/** The innermost symbol whose line is at or above the cursor offset. */
export function symbolAt(symbols, offset) {
  let found = null;
  for (const s of symbols) {
    if (s.offset > offset) break;
    found = s;
  }
  return found;
}

/**
 * Parses `git blame --porcelain` into one entry per final line:
 * `{ line, sha, author, time, summary, text }`. Uncommitted lines have an all-zero sha.
 */
export function parseBlame(porcelain) {
  const commits = new Map();
  const out = [];
  let current = null;
  for (const raw of String(porcelain ?? "").split("\n")) {
    const header = raw.match(/^([0-9a-f]{40}) \d+ (\d+)/);
    if (header) {
      const sha = header[1];
      if (!commits.has(sha)) commits.set(sha, { sha, author: "", time: 0, summary: "" });
      current = { commit: commits.get(sha), line: Number(header[2]) };
      continue;
    }
    if (!current) continue;
    if (raw.startsWith("\t")) {
      out.push({ line: current.line, ...current.commit, text: raw.slice(1) });
      current = null;
    } else if (raw.startsWith("author ")) current.commit.author = raw.slice(7);
    else if (raw.startsWith("author-time ")) current.commit.time = Number(raw.slice(12));
    else if (raw.startsWith("summary ")) current.commit.summary = raw.slice(8);
  }
  return out;
}

/** Splits a relative directory into clickable crumbs: `{ label, path }`. */
export function breadcrumbs(dir) {
  const parts = String(dir ?? "").split("/").filter(Boolean);
  return parts.map((label, i) => ({ label, path: parts.slice(0, i + 1).join("/") }));
}
