import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { AsarReader } from './asar.mjs';

export function discoverApp(explicit) {
  const candidates = [explicit, process.env.CODEX2WEB_APP_PATH].filter(Boolean);
  if (process.platform === 'win32') {
    try {
      const running = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | ForEach-Object { $_.Path } | Select-Object -Unique'],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      candidates.push(...running.trim().split(/\r?\n/).filter(Boolean).map(file => path.dirname(file)));
    } catch {}
    try {
      const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | ForEach-Object { $_.InstallLocation }'],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      candidates.push(...result.trim().split(/\r?\n/).filter(Boolean));
    } catch {}
    candidates.push(path.join(process.env.LOCALAPPDATA || os.homedir(), 'Programs', 'Codex'));
  }
  for (const candidate of candidates) {
    for (const root of [candidate, path.join(candidate, 'app'), path.dirname(candidate)]) {
      const mainAsarPath = path.join(root, 'resources', 'app.asar');
      if (!fs.existsSync(mainAsarPath)) continue;
      const mainArchive = new AsarReader(mainAsarPath);
      let archive = mainArchive;
      let asarPath = mainAsarPath;
      try {
        const pkg = mainArchive.json('package.json');
        const main = String(pkg.main || '').replaceAll('\\', '/');
        if (!mainArchive.entry('webview/index.html')) {
          const webviewAsarPath = path.join(root, 'resources', 'webview.asar');
          if (!fs.existsSync(webviewAsarPath)) continue;
          archive = new AsarReader(webviewAsarPath);
          asarPath = webviewAsarPath;
          if (!archive.entry('webview/index.html')) continue;
        }
        const executable = ['ChatGPT.exe', 'Codex.exe'].map(name => path.join(root, name)).find(file => fs.existsSync(file));
        if (!executable) continue;
        const preloadFile = '.vite/build/preload.js';
        const preload = mainArchive.entry(preloadFile) ? mainArchive.read(preloadFile).toString('utf8') : '';
        const methods = derivePreloadMethods(preload);
        const channels = [...new Set([...preload.matchAll(/ipcRenderer\.(?:invoke|send|sendSync|postMessage)\("([^"\n]+)"/g)].map(m => m[1]))];
        const required = ['codex_desktop:message-from-view', 'codex_desktop:connect-app-host'];
        const missing = required.filter(channel => !channels.includes(channel));
        const mainStat = fs.statSync(mainAsarPath), stat = fs.statSync(asarPath);
        return {
          root: fs.realpathSync(root), resources: path.dirname(mainAsarPath), asarPath, mainAsarPath, executable,
          version: String(pkg.version), main, preloadFile, methods, channels, missing,
          fingerprint: crypto.createHash('sha256').update(`${mainArchive.headerHash()}:${mainStat.size}:${archive.headerHash()}:${stat.size}`).digest('hex').slice(0, 20),
          sourceHeaderHash: archive.headerHash(), asarBytes: stat.size,
          compatibleStructure: Boolean(archive.entry('webview/index.html')),
        };
      } finally {
        if (archive !== mainArchive) archive.close();
        mainArchive.close();
      }
    }
  }
  throw new Error('找不到可用的 Codex 桌面安装包。可用 --app 指定包含 resources/app.asar 的安装目录。');
}

export function derivePreloadMethods(source) {
  const methods = {};
  // Discover simple forwarding methods from the actual installed preload,
  // rather than assuming JavaScript method names equal native IPC channels.
  const direct = /([A-Za-z_$][\w$]*):(?:async )?(?:\([^)]{0,100}\)|[A-Za-z_$][\w$]*)=>\s*(?:\{|!0===|await )?\s*[A-Za-z_$][\w$]*\.ipcRenderer\.(invoke|send|sendSync)\("([^"\n]+)"/g;
  for (const match of source.matchAll(direct)) methods[match[1]] = { mode: match[2], channel: match[3] };
  return methods;
}
