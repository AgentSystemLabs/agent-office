import { existsSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

/** Use an installed browser if playwright-core has no downloaded Chromium. Never use a personal profile. */
export function officeBrowser() {
  const candidates = [chromium.executablePath(), ...(process.platform === 'win32' ? [
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ] : ['/usr/bin/chromium', '/usr/bin/google-chrome'])];
  const executablePath = candidates.find(filename => existsSync(filename));
  return chromium.launch({ executablePath, headless: true, args: ['--enable-unsafe-swiftshader', '--disable-background-networking'] });
}
