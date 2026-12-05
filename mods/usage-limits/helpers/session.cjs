// Never guess a session from the most recently modified conversation.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const [app, pid] = process.argv.slice(2);
if (!/^\d+$/.test(pid || '')) process.exit(1);
if (process.platform !== 'win32') {
  const result = spawnSync('sh', [path.join(__dirname, 'session.sh'), app, pid], { encoding: 'utf8', timeout: 5000 });
  if (result.stdout) process.stdout.write(result.stdout);
  process.exit(result.status ?? 1);
}
// Claude publishes a PID -> session ID mapping on Windows too. Codex and agy
// require open-file inspection, unavailable through Node on Windows: omit them.
if (app !== 'claude') process.exit(1);
try {
  const root = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const { sessionId } = JSON.parse(fs.readFileSync(path.join(root, 'sessions', `${pid}.json`), 'utf8'));
  if (!/^[\da-z-]+$/i.test(sessionId || '')) process.exit(1);
  let file;
  for (const dir of fs.readdirSync(path.join(root, 'projects'))) {
    const candidate = path.join(root, 'projects', dir, `${sessionId}.jsonl`);
    if (fs.existsSync(candidate)) { file = candidate; break; }
  }
  if (!file) process.exit(1);
  let tokens = 0, calls = 0, compactions = 0, last = '';
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.type === 'user' && m.isSidechain === false && !m.isMeta && !m.isCompactSummary && !m.message?.content?.some?.(c => c.type === 'tool_result')) calls++;
    if (m.subtype === 'compact_boundary') {
      compactions++;
      const c = m.compactMetadata || {};
      tokens = c.postTokens || 0;
      if (c.trigger) last = ` lastTrigger=${c.trigger} lastPre=${c.preTokens || 0} lastPost=${c.postTokens || 0}`;
    }
    if (m.type === 'assistant' && m.isSidechain === false) {
      let u = m.message?.usage;
      if (u?.iterations?.length) u = u.iterations.at(-1);
      const n = (u?.input_tokens || 0) + (u?.cache_creation_input_tokens || 0) + (u?.cache_read_input_tokens || 0);
      if (n) tokens = n;
    }
  }
  if (!tokens) process.exit(1);
  console.log(`tokens=${tokens} calls=${calls} compactions=${compactions}${last}`);
} catch { process.exitCode = 1; }
