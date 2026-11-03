import os from 'node:os';
import { isIP } from 'node:net';

export function networkAccess(port, interfaces = os.networkInterfaces(), hostname = os.hostname()) {
  const hosts = new Set(['localhost', '127.0.0.1', '[::1]', hostname.toLowerCase()]);
  const addresses = new Set();
  for (const list of Object.values(interfaces)) for (const item of list || []) {
    const family = isIP(item.address);
    // Browsers cannot open scoped IPv6 URLs (such as fe80::1%12).
    if (!family || item.address.includes('%')) continue;
    const host = new URL(`http://${family === 6 ? `[${item.address}]` : item.address}`).hostname;
    hosts.add(host);
    if (!item.internal && !item.address.startsWith('127.') && host !== '[::1]' &&
        !(family === 6 && /^fe[89ab]/i.test(item.address))) addresses.add(`http://${host}:${port}`);
  }
  return { hosts, addresses: [...addresses] };
}
