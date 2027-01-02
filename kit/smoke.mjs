// Opens a finished game in a browser, the way a player would, and fails if anything goes wrong.
// Shared by every game. kit/README.md shows how to use it.
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2', '.txt': 'text/plain'
};

// Serves a folder by the same rules as Cloudflare: /help/ is help/index.html, and /help is help.html.
function serve(site) {
  const ROOT = resolve(site);
  return createServer((req, res) => {
    let path;
    try {
      path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    } catch {
      return void res.writeHead(400).end();
    }
    const file = [path, path + '.html', join(path, 'index.html')].map(p => join(ROOT, p))
      .find(f => f.startsWith(ROOT + sep) && existsSync(f) && statSync(f).isFile());
    if (!file) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(readFileSync(file));
  });
}

/**
 * site     folder with the finished game
 * address  where the game is published, such as 'https://hexdrift.rideout.xyz/'. Link previews must point there.
 * ready    runs in the page, and returns something true once the game is open
 * view     screen size, an upright phone unless given
 * context  more Playwright context settings, such as { deviceScaleFactor: 2 }
 * offline  true if the game must open again without a connection
 * before   runs before the page opens: async ({ page, context }) => {}
 * play     the game's own checks: async ({ page, check, context, url }) => {}
 *          For another screen, use context.browser().newContext(). Errors on every page count.
 *
 * Returns the list of problems. Any problem also makes the whole test run fail.
 */
export async function smoke({ site, address, ready, view = { width: 390, height: 844 }, context: settings = {}, offline = false, before, play }) {
  const server = serve(site);
  await new Promise(done => server.listen(0, done));
  const url = `http://localhost:${server.address().port}/`;

  const problems = [];
  const check = (ok, what) => void (ok ? console.log('ok   ' + what) : problems.push(what));
  let browser;
  try {
    // Machines without a graphics chip, like GitHub's, draw in software, which is slow. GPU=metal uses a Mac's own chip.
    const drawing = process.env.GPU ? ['--use-angle=' + process.env.GPU] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
    browser = await chromium.launch({ args: ['--mute-audio', '--ignore-gpu-blocklist', ...drawing] });

    // Watches every page of every context, also the ones that the game's own checks open.
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const context = await newContext(options);
      context.on('page', page => {
        page.setDefaultTimeout(180_000);
        page.on('pageerror', e => problems.push('error on the page: ' + e.message));
        page.on('console', m => m.type() === 'error' && problems.push('error in the console: ' + m.text()));
        page.on('response', r => r.status() >= 400 && problems.push(`${r.status()} for ${r.url()}`));
      });
      // Other sites can be slow or down, and that should not fail the test.
      await context.route(u => !u.href.startsWith(url) && /^https?:$/.test(u.protocol), r => r.fulfill({ status: 200, body: '' }));
      return context;
    };

    const context = await browser.newContext({ viewport: view, hasTouch: true, ...settings });
    const page = await context.newPage();
    await before?.({ page, context });
    await page.goto(url);
    await page.waitForFunction(ready);
    await page.waitForTimeout(1000);
    check(true, 'the game opens');

    await play?.({ page, check, context, url });

    // Every picture and icon that phones and link previews ask for.
    const { icons, previews } = await page.evaluate(() => ({
      icons: [...document.querySelectorAll('link[rel="icon"],link[rel="apple-touch-icon"],link[rel="manifest"]')].map(l => ({ rel: l.rel, href: l.href })),
      previews: [...document.querySelectorAll('meta[property="og:image"]')].map(m => m.content)
    }));
    if (!icons.some(l => l.rel === 'apple-touch-icon')) problems.push('there is no icon for the Home Screen (apple-touch-icon)');
    if (!previews.length) problems.push('there is no picture for link previews (og:image)');
    for (const p of previews) {
      if (address && URL.parse(p)?.origin !== new URL(address).origin) problems.push(`the link preview's picture is on another site: ${p}`);
    }
    const files = [...icons.map(l => l.href).filter(h => !h.startsWith('data:')), ...previews.map(p => new URL(p, url).pathname)];
    for (const path of new Set(files.map(f => new URL(f, url).pathname))) {
      const r = await context.request.get(new URL(path, url).href);
      check(r.ok(), 'found ' + path);
    }

    if (offline) {
      await page.evaluate(() => navigator.serviceWorker.ready);
      // Some offline copies only take over the next time the page opens.
      if (!(await page.evaluate(() => navigator.serviceWorker.controller))) await page.reload();
      await page.waitForFunction(() => navigator.serviceWorker.controller);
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
  server.closeAllConnections();
  for (const p of new Set(problems)) console.error('FAIL ' + p);
  if (problems.length) process.exitCode = 1;
  return problems;
}
