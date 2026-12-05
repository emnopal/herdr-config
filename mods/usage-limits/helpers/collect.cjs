// Read-only CLI requests. Node provides pipes and process cleanup on every OS.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function command(name) {
  const override = process.env[`HERDR_USAGE_${name.toUpperCase()}_BIN`];
  const bin = override || name;
  if (process.platform !== 'win32') return { bin, prefix: [] };
  const found = spawnSync('where.exe', [bin], { encoding: 'utf8', windowsHide: true });
  const candidates = (found.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  const resolved = candidates.find(p => /\.exe$/i.test(p)) || candidates[0] || bin;
  // npm's Windows shims have a JS entry point next to them. Run that directly,
  // avoiding cmd.exe quoting and shell interpretation of paths.
  if (/\.(cmd|bat)$/i.test(resolved)) {
    const shim = fs.readFileSync(resolved, 'utf8');
    const match = shim.match(/%dp0%[\\/]([^"\r\n]+\.(?:js|cjs|mjs))/i);
    if (!match) throw new Error('Unsupported CLI shim; set HERDR_USAGE_' + name.toUpperCase() + '_BIN to an executable');
    return { bin: process.execPath, prefix: [path.resolve(path.dirname(resolved), match[1])] };
  }
  return { bin: resolved, prefix: [] };
}

function request(name, args, messages, accept, timeout = 15000) {
  return new Promise((resolve, reject) => {
    let cmd;
    try { cmd = command(name); } catch (e) { reject(e); return; }
    const child = spawn(cmd.bin, [...cmd.prefix, ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let buffer = '', done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdin.destroy();
      if (process.platform === 'win32' && child.pid) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else child.kill();
      err ? reject(err) : resolve(value);
    };
    const line = text => { try { const value = JSON.parse(text); if (accept(value)) finish(null, value); } catch {} };
    const timer = setTimeout(() => finish(new Error('CLI usage request timed out')), timeout);
    child.on('error', e => finish(e));
    child.stdin.on('error', () => {});
    child.stdout.on('data', chunk => {
      buffer += chunk.toString();
      let end;
      while ((end = buffer.indexOf('\n')) >= 0 && !done) { line(buffer.slice(0, end)); buffer = buffer.slice(end + 1); }
      if (buffer.length > 4_000_000) finish(new Error('CLI reply exceeded limit'));
    });
    child.on('close', () => { if (buffer) line(buffer); finish(new Error('CLI exited without a usage reply')); });
    for (const message of messages) child.stdin.write(JSON.stringify(message) + '\n');
    if (!messages.length) child.stdin.end();
  });
}

function snapshot() {
  const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name.endsWith('.jsonl')) { const stat = fs.statSync(file); if (Date.now() - stat.mtimeMs < 14 * 86400000) files.push({ file, time: stat.mtimeMs }); }
    }
  }
  try { walk(root); } catch { return null; }
  for (const { file } of files.sort((a,b) => b.time-a.time).slice(0,30)) {
    const fd = fs.openSync(file, 'r');
    let text;
    try { const size = fs.fstatSync(fd).size; const buf = Buffer.alloc(Math.min(size, 4_000_000)); fs.readSync(fd, buf, 0, buf.length, Math.max(0, size-buf.length)); text = buf.toString(); } finally { fs.closeSync(fd); }
    for (const line of text.split('\n').reverse()) {
      try { const value = JSON.parse(line); if (value.payload?.rate_limits) return { snapshot: value }; } catch {}
    }
  }
  return null;
}

async function collect(provider) {
  if (provider === 'claude') return request('claude', ['-p', '--safe-mode', '--no-session-persistence', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], [{ type: 'control_request', request_id: 'herdr-usage-limits', request: { subtype: 'get_usage', skip_behaviors: true } }], m => m.type === 'control_response' && m.response?.request_id === 'herdr-usage-limits');
  if (provider === 'antigravity') return request('agy', ['--output-format', 'json', '-p', '/usage'], [], m => !!m.command || !!m.status, 20000);
  if (provider === 'codex') {
    try {
      return await request('codex', ['app-server'], [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'herdr-usage-limits', version: '1.0' } } }, { jsonrpc: '2.0', method: 'initialized' }, { jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read', params: {} }], m => m.id === 2);
    } catch (e) { if (e.code === 'ENOENT') throw e; const cached = snapshot(); if (cached) return cached; throw e; }
  }
  throw new Error('Unknown usage provider');
}

module.exports = { collect, request, snapshot };
if (require.main === module) collect(process.argv[2]).then(value => console.log(JSON.stringify(value))).catch(e => { console.error(e.message); process.exitCode = e.code === 'ENOENT' ? 127 : 1; });
