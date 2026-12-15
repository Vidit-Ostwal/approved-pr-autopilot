import puppeteer from 'puppeteer-core';
import path from 'node:path';
import fs from 'node:fs';
const times = process.argv.slice(2).map(Number);
const out = path.resolve('snaps'); fs.mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', args: ['--force-device-scale-factor=1', '--hide-scrollbars'] });
const page = await browser.newPage();
await page.setViewport({ width: 1920, height: 1080 });
page.on('console', (m) => console.log('[page]', m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('file://' + path.resolve('scene.html'));
await page.waitForFunction('window.__ready');
for (const t of times) { await page.evaluate((t) => window.__render(t), t); await page.screenshot({ path: `${out}/t${String(t).replace('.', '_')}.png` }); }
await browser.close();
