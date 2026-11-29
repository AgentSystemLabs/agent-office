import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const [folder, ...extra] = process.argv.slice(2);
if (!folder || extra.length) {
  console.error('Usage: node scripts/marketing/render-image.mjs <post folder>');
  process.exitCode = 2;
} else {
  const dir = path.resolve(folder);
  const executablePath = process.env.MARKETING_CHROMIUM_PATH;
  const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  try {
    const page = await browser.newPage({
      viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1, javaScriptEnabled: false,
    });
    const failed = [];
    page.on('requestfailed', (request) => failed.push(request.resourceType()));
    page.on('response', (response) => {
      if (!response.ok()) failed.push(response.request().resourceType());
    });
    await page.goto(pathToFileURL(path.join(dir, 'image.html')).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    if (failed.some((type) => type === 'image' || type === 'font' || type === 'stylesheet')) {
      throw new Error('An image, font, or stylesheet did not load.');
    }
    await page.screenshot({ path: path.join(dir, 'image.png'), animations: 'disabled' });
  } finally {
    await browser.close();
  }
}
