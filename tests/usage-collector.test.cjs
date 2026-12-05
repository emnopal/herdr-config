const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { request, snapshot } = require('../mods/usage-limits/helpers/collect.cjs');

test('collector pipes requests, handles split replies, and stops the child', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage test '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'mock cli.cjs');
  fs.writeFileSync(file, `process.stdin.once('data', data => {
    const m = JSON.parse(data.toString());
    console.log('startup noise');
    process.stdout.write('{"id":');
    setTimeout(() => console.log(JSON.stringify(m.id) + ',"result":{}}'), 10);
  }); setInterval(() => {}, 1000);`);
  const value = await request(process.execPath, [file], [{ id: 2 }], m => m.id === 2);
  assert.deepEqual(value, { id: 2, result: {} });
});

test('collector rejects missing executables and times out unresponsive CLIs', async () => {
  await assert.rejects(request('herdr-nonexistent-cli-xyz', [], [], () => true), { code: 'ENOENT' });
  await assert.rejects(request(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], [], () => true, 100), /timed out/);
});

test('Codex fallback respects CODEX_HOME and paths with spaces', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex usage '));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dir;
  t.after(() => { if (previous == null) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; fs.rmSync(dir, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(dir, 'sessions', 'nested folder'), { recursive: true });
  const record = { timestamp: '2026-12-05T00:00:00Z', payload: { rate_limits: { primary: { used_percent: 12 } } } };
  fs.writeFileSync(path.join(dir, 'sessions', 'nested folder', 'session.jsonl'), JSON.stringify(record) + '\npartial');
  assert.deepEqual(snapshot(), { snapshot: record });
});
