import path from 'node:path';
import { spawn } from 'node:child_process';
import { createApp } from './server.js';
import { findBrowser } from './pdf.js';

const PORT = Number(process.env.FASTBOOKS_PORT ?? 4785);
const DATA = process.env.FASTBOOKS_DATA ?? path.join(import.meta.dirname, '..', 'data');
const url = `http://localhost:${PORT}/`;

function openWindow() {
  if (process.env.FASTBOOKS_NO_OPEN) return;
  const exe = findBrowser();
  const [cmd, args] = exe ? [exe, [`--app=${url}`]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => console.log(`Open ${url} in your browser.`));
  child.unref();
}

// If FastBooks is already running, just open another window onto it.
const running = await fetch(url + 'api/ping').then((r) => r.json()).then((j) => j.app === 'fastbooks').catch(() => false);
if (running) openWindow();
else {
  const { server } = createApp(DATA);
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use by another program. Set FASTBOOKS_PORT to a different number.` : e.message);
    process.exitCode = 1;
    server.emit('close');
  });
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`FastBooks is running at ${url}\nKeep this window open while you work. Close it to quit.`);
    if (process.env.FASTBOOKS_HOSTS) console.log(`Also answering as: ${process.env.FASTBOOKS_HOSTS}`);
    openWindow();
  });
}
