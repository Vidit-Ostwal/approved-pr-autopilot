// Deterministic frame renderer: N headless-Chrome workers, each handles frames i % N.
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const T = createRequire(import.meta.url)('./timeline.js');
const FPS = Number(process.env.FPS || T.fps), WORKERS = Number(process.env.WORKERS || 5);
const LIMIT = Number(process.env.LIMIT || 0); // render only the first LIMIT frames (benchmark)
const total = LIMIT || Math.round(T.dur * FPS);
const outDir = path.resolve('frames'); fs.rmSync(outDir, { recursive: true, force: true }); fs.mkdirSync(outDir);
const t0 = Date.now(); let done = 0;
async function worker(w) {
  const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', args: ['--force-device-scale-factor=1', '--hide-scrollbars', '--disable-gpu-vsync'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080 });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto('file://' + path.resolve('scene.html'));
  await page.waitForFunction('window.__ready');
  for (let i = w; i < total; i += WORKERS) {
    await page.evaluate((t) => window.__render(t), i / FPS);
    await page.screenshot({ path: `${outDir}/f${String(i).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 94, optimizeForSpeed: true });
    if (++done % 120 === 0) console.log(`${done}/${total} frames  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
  await browser.close();
}
await Promise.all(Array.from({ length: WORKERS }, (_, w) => worker(w)));
console.log(`done ${total} frames in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
