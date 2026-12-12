// Makes a PDF by printing the invoice page with the Edge, Chrome or Chromium already on the computer.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WINDOWS = [
  ['ProgramFiles(x86)', 'Microsoft/Edge/Application/msedge.exe'], ['ProgramFiles', 'Microsoft/Edge/Application/msedge.exe'],
  ['ProgramFiles', 'Google/Chrome/Application/chrome.exe'], ['LOCALAPPDATA', 'Google/Chrome/Application/chrome.exe'],
];
const UNIX = [
  '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/opt/google/chrome/chrome',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge-stable', '/usr/bin/microsoft-edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];
export const findBrowser = () => {
  if (process.env.FASTBOOKS_BROWSER) return process.env.FASTBOOKS_BROWSER;
  const list = process.platform === 'win32' ? WINDOWS.map(([env, p]) => process.env[env] && path.join(process.env[env], p)) : UNIX;
  return list.find((p) => p && fs.existsSync(p));
};

export async function makePdf(html) {
  const exe = findBrowser();
  if (!exe) throw new Error('Edge, Chrome or Chromium was not found. Use Print and choose "Save as PDF".');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fastbooks-pdf-'));
  try {
    const src = path.join(dir, 'invoice.html');
    const out = path.join(dir, 'invoice.pdf');
    fs.writeFileSync(src, html);
    const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-pdf-header-footer',
      `--user-data-dir=${path.join(dir, 'profile')}`, `--print-to-pdf=${out}`, pathToFileURL(src).href];
    if (process.getuid?.() === 0) args.unshift('--no-sandbox'); // Chrome refuses to run as root otherwise
    await promisify(execFile)(exe, args, { timeout: 40_000, windowsHide: true });
    if (!fs.existsSync(out)) throw new Error('The browser did not produce a PDF. Use Print and choose "Save as PDF".');
    return fs.readFileSync(out);
  } finally {
    // The browser can hold its profile open for a moment after exiting.
    setTimeout(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }, () => {}), 1500).unref();
  }
}
