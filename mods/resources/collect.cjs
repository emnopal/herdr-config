const os = require('node:os');
const { execFileSync } = require('node:child_process');

// CIM supplies parent PIDs, resident bytes and cumulative CPU time on Windows.
// CPU deltas are calculated by Meter across polls, rather than using lifetime averages.
function collect() {
  const result = { ram: os.totalmem() / 1024, cores: os.cpus().length || 1, at: Date.now() };
  if (process.platform === 'win32') {
    const script = "$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime,CreationDate) | ConvertTo-Json -Compress";
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
    result.at = Date.now();
    result.processes = JSON.parse(raw.replace(/^\uFEFF/, '')).map(p => ({
      pid: Number(p.ProcessId), ppid: Number(p.ParentProcessId), comm: p.Name,
      rss: Number(p.WorkingSetSize) / 1024,
      seconds: (Number(p.KernelModeTime) + Number(p.UserModeTime)) / 1e7,
      born: p.CreationDate,
    }));
  } else {
    result.ps = execFileSync('ps', ['-axo', 'pid=,ppid=,pcpu=,rss=,comm='], { encoding: 'utf8', timeout: 10000 });
  }
  return result;
}

if (require.main === module) {
  try { process.stdout.write(JSON.stringify(collect())); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { collect };
