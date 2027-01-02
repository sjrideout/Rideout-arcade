// Opens a finished game in a browser, the way a player would, and fails if anything goes wrong.
// Shared by every game. kit/README.md shows how to use it.
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.wasm': 'application/wasm', '.txt': 'text/plain'
};

/**
 * site     folder with the finished game
 * ready    runs in the page, and returns something true once the game is open
 * view     screen size, an upright phone unless given
 * context  more Playwright context settings, such as { deviceScaleFactor: 2 }
 * offline  true if the game must open again without a connection
 * before   runs before the page opens: async ({ page, context }) => {}
 * play     the game's own checks: async ({ page, check, context, url }) => {}
 */
export async function smoke({ site, ready, view = { width: 390, height: 844 }, context: settings = {}, offline = false, before, play }) {
  const ROOT = resolve(site);
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const file = join(ROOT, path === '/' ? 'index.html' : path);
    if (!file.startsWith(ROOT + sep) || !existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(readFileSync(file));
  });
  await new Promise(done => server.listen(0, done));
  const url = `http://localhost:${server.address().port}/`;

  const problems = [];
  const check = (ok, what) => void (ok ? console.log('ok   ' + what) : problems.push(what));
  let browser;
  try {
    // Machines without a graphics chip, like GitHub's, draw in software, which is slow. GPU=metal uses a Mac's own chip.
    const drawing = process.env.GPU ? ['--use-angle=' + process.env.GPU] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
    browser = await chromium.launch({ args: ['--mute-audio', '--ignore-gpu-blocklist', ...drawing] });
    const context = await browser.newContext({ viewport: view, hasTouch: true, ...settings });
    // Other sites can be slow or down, and that should not fail the test.
    await context.route(u => !u.href.startsWith(url) && /^https?:$/.test(u.protocol), r => r.fulfill({ status: 200, body: '' }));
    const page = await context.newPage();
    page.setDefaultTimeout(180_000);
    page.on('pageerror', e => problems.push('error on the page: ' + e.message));
    page.on('console', m => m.type() === 'error' && problems.push('error in the console: ' + m.text()));
    page.on('response', r => r.status() >= 400 && problems.push(`${r.status()} for ${r.url()}`));

    await before?.({ page, context });
    await page.goto(url);
    await page.waitForFunction(ready);
    await page.waitForTimeout(1000);
    check(true, 'the game opens');

    await play?.({ page, check, context, url });

    // Every picture and icon that phones and link previews ask for.
    const linked = await page.evaluate(() => [
      ...[...document.querySelectorAll('link[rel="icon"],link[rel="apple-touch-icon"],link[rel="manifest"]')].map(l => l.href),
      ...[...document.querySelectorAll('meta[property="og:image"]')].map(m => new URL(m.content).pathname)
    ].filter(h => !h.startsWith('data:')));
    for (const h of linked) {
      const r = await context.request.get(new URL(h, url).href);
      check(r.ok(), 'found ' + new URL(h, url).pathname);
    }

    if (offline) {
      await page.waitForFunction(() => navigator.serviceWorker.controller);
      await page.evaluate(() => navigator.serviceWorker.ready);
      await context.setOffline(true);
      await page.reload();
      await page.waitForFunction(ready);
      check(true, 'the game opens without a connection');
    }
  } catch (e) {
    problems.push(e.message);
  }
  await browser?.close();
  server.close();
  for (const p of new Set(problems)) console.error('FAIL ' + p);
  process.exit(problems.length ? 1 : 0);
}
