import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PROJECT_ROOT } from '../../src/paths.mjs';

const run = promisify(execFile);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('ChatGPT shortcut uses the local package and the copied launcher, not the build machine', { skip: process.platform !== 'win32', timeout: 45000 }, async t => {
  const work = path.join(PROJECT_ROOT, 'work');
  fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, "shortcut 中文 & 'test'-"));
  t.after(async () => {
    if (!fs.realpathSync(dir).startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe cleanup');
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  });
  const name = 'start-chatgpt-9339.cmd', link = path.join(dir, 'ChatGPT (9339).lnk');
  fs.copyFileSync(path.join(PROJECT_ROOT, 'outputs', name), path.join(dir, name));
  const options = { cwd: dir, windowsHide: true, timeout: 12000 };
  const powershell = code => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', code], options);
  const setup = '$ErrorActionPreference="Stop"; $pkg=Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1; ';
  if ((await powershell(setup + 'if($pkg){echo installed}')).stdout.trim() !== 'installed') return t.skip('No Store ChatGPT package');
  const generate = () => run('cmd.exe', ['/d', '/c', name, '--shortcut'], options);
  await generate();
  assert.ok(fs.existsSync(link));
  const inspect = setup + '$dir=[Environment]::CurrentDirectory; $ws=New-Object -ComObject WScript.Shell; ' +
    '$s=$ws.CreateShortcut((Join-Path $dir "ChatGPT (9339).lnk")); ';
  const check = inspect + '$exe=Join-Path $pkg.InstallLocation "app\\ChatGPT.exe"; ' +
    'if($s.TargetPath -ne (Join-Path $dir "start-chatgpt-9339.cmd") -or $s.Arguments -or $s.WorkingDirectory -ne $dir -or ' +
    '($s.IconLocation -split ",")[0] -ne $exe){throw "Unexpected shortcut"}';
  await powershell(check);
  await powershell(inspect + '$s.IconLocation="$env:SystemRoot\\System32\\shell32.dll,0"; $s.Save()');
  await generate();
  await powershell(check);
  await powershell(inspect + '$s.TargetPath="$env:SystemRoot\\System32\\notepad.exe"; $s.Save()');
  const unrelated = fs.readFileSync(link);
  await assert.rejects(generate(), error => error.code === 1);
  assert.deepEqual(fs.readFileSync(link), unrelated, 'an unrelated shortcut must not be overwritten');
});

async function availablePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('Windows gateway survives the launcher and its kill-on-close Job without Codex CLI', { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
  const work = path.join(PROJECT_ROOT, 'work'); fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, "independent launch 'test'-"));
  const port = await availablePort();
  let debugPort = await availablePort();
  while (debugPort === port) debugPort = await availablePort();
  const address = `http://127.0.0.1:${port}`;
  let cookie, csrf;
  t.after(async () => {
    try {
      const response = await fetch(address, { signal: AbortSignal.timeout(3000) });
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
      const status = await (await fetch(`${address}/api/status`, { headers: { cookie }, signal: AbortSignal.timeout(3000) })).json();
      csrf = status.csrf;
      await fetch(`${address}/api/shutdown`, { method: 'POST', headers: { cookie, 'X-C2W-CSRF': csrf }, signal: AbortSignal.timeout(3000) });
      await wait(400);
    } catch {}
    if (!fs.realpathSync(dir).startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe cleanup');
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  });
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(PROJECT_ROOT, 'test', 'manual', 'helpers', 'job-owner.ps1'), '-ProjectDirectory', PROJECT_ROOT, '-DataDirectory', dir, '-Port', String(port), '-DebugPort', String(debugPort)],
  { encoding: 'utf8', windowsHide: true, timeout: 40000 });
  // At this point the owner has exited and its Job handle has been closed.
  await wait(500);
  const health = await (await fetch(`${address}/api/health`, { signal: AbortSignal.timeout(3000) })).json();
  assert.equal(health.application, 'codex2web');
  assert.equal(health.launcher, 'windows-independent');
  assert.ok(health.pid > 0);
  const firstPid = health.pid;
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(PROJECT_ROOT, 'scripts', 'start.ps1'), '-NoBrowser', '-DataDirectory', dir, '-Port', String(port), '-DebugPort', String(debugPort)],
  { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal((await (await fetch(`${address}/api/health`)).json()).pid, firstPid, 'opening the same launcher must reuse the live gateway');
});
