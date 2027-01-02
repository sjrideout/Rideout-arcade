// Checks the offline copy the way returning players meet it: an older version on the device, then an update.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { writeOffline } from '../kit/offline.mjs';

const site = mkdtempSync(join(tmpdir(), 'offline-'));
const write = files => Object.entries(files).forEach(([f, text]) => writeFileSync(join(site, f), text));
const PAGE = '<script src="game.js"></script><script src="big.js"></script><script>navigator.serviceWorker.register("sw.js")</script>';
const release = version => {
  write({ 'index.html': PAGE, 'game.js': `window.version = ${version};`, 'big.js': '// ' + 'x'.repeat(50_000), 'a b.txt': 'space', 'preview.jpg': 'p', _headers: 'h' });
  return writeOffline(site, 'demo');
};
// The offline code that the games had before this one
const OLD = `const NAME = 'demo-0000000000', FILES = ["./","game.js","big.js"];
self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('demo-') && k !== NAME).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => { if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return; e.respondWith(caches.open(NAME).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || fetch(e.request))); });`;

// Like Cloudflare: every file has a fingerprint, and a browser that already has the file gets a short "no change" answer.
let sent = [], broken = {};
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname).slice(1) || 'index.html';
  if (path === 'api') return void (sent.push(path), res.end(String(sent.length)));
  let body;
  try {
    body = path in broken ? broken[path] : readFileSync(join(site, path));
  } catch {
    body = null;
  }
  if (body === null) return void res.writeHead(404).end();
  const etag = `"${createHash('md5').update(body).digest('hex')}"`;
  const head = { etag, 'cache-control': 'public, max-age=0, must-revalidate', 'content-type': path.endsWith('.js') ? 'text/javascript' : 'text/html' };
  if (req.headers['if-none-match'] === etag) return void res.writeHead(304, head).end();
  sent.push(path);
  res.writeHead(200, head).end(body);
});
await new Promise(done => server.listen(0, done));
const url = `http://localhost:${server.address().port}/`;

const wrong = [];
const check = (ok, what) => (console.log((ok ? 'ok   ' : 'FAIL ') + what), ok || wrong.push(what));
const browser = await chromium.launch();

// A device that has opened the game once and saved something
async function device() {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(url);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await page.evaluate(() => localStorage.setItem('best', '77'));
  const d = {
    page, context,
    names: () => page.evaluate(async () => (await caches.keys()).sort().join()),
    // Looks for an update. True if it was installed.
    update: () => page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg.update().catch(() => {});
      const w = reg.installing ?? reg.waiting;
      if (!w) return false;
      return new Promise(done => {
        const look = () => ['activated', 'redundant'].includes(w.state) && done(w.state === 'activated');
        w.addEventListener('statechange', look);
        look();
      });
    }),
    version: async () => (await page.reload(), page.evaluate(() => window.version)),
    offline: async () => {
      await context.setOffline(true);
      const v = await d.version();
      await context.setOffline(false);
      return v;
    },
    saved: () => page.evaluate(() => localStorage.getItem('best'))
  };
  return d;
}

// A first visit
const first = release(1);
rmSync(join(site, 'sw.js'));
const said = execFileSync(process.execPath, [join(import.meta.dirname, '../kit/offline.mjs'), site, 'demo'], { encoding: 'utf8' });
check(said.includes(first.name) && readFileSync(join(site, 'sw.js'), 'utf8').includes(first.name), 'the command writes the same copy');
sent = [];
let d = await device();
check((await d.offline()) === 1, 'the game opens without a connection');
check(sent.filter(f => f === 'big.js').length === 1, `a first visit downloads each file once (${sent.sort()})`);
check(!sent.includes('preview.jpg') && !sent.includes('_headers'), 'the link preview and settings are left out');
check((await d.page.evaluate(async () => (await (await fetch('a b.txt')).text()))) === 'space', 'a file with a space in its name is kept');
const asked = () => d.page.evaluate(async () => (await fetch('api')).text());
check((await asked()) !== (await asked()), "the game's server is never answered from the copy");

// An update
sent = [];
const second = release(2);
check(first.name !== second.name && (await d.update()), 'an update is noticed');
check((await d.version()) === 2 && (await d.offline()) === 2, 'the update reaches the player, also without a connection');
check(sent.filter(f => f !== 'sw.js').join() === 'game.js', `only the changed file is downloaded (${sent})`);
check((await d.saved()) === '77', 'saved progress is still there');
check((await d.names()) === second.name, 'the older copy is gone');
check(!(await d.update()), 'nothing happens when there is nothing new');

// An update that goes wrong
release(3);
for (const [what, text] of [['missing', null], ['from another version', 'window.version = 2;']]) {
  broken = { 'game.js': text };
  check(!(await d.update()) && (await d.version()) === 2 && (await d.offline()) === 2, `a file that is ${what} leaves the working version alone`);
}
broken = {};
sent = [];
check((await d.update()) && (await d.version()) === 3 && (await d.saved()) === '77', 'the next try works');
check(!sent.includes('big.js'), 'the next try keeps what it already had');

// A big game keeps some files only once they are used
const big = (version, extra = {}) => {
  write({ 'level 1.txt': 'one', 'level2.txt': 'two', 'level3.txt': 'three', ...extra });
  write({ 'index.html': PAGE, 'game.js': `window.version = ${version};` });
  return writeOffline(site, 'demo', { later: '^level' });
};
const get = (d, f) => d.page.evaluate(async f => fetch(f).then(r => r.text(), () => 'none'), f);
big(4);
await d.update();
sent = [];
check((await d.version()) === 4 && !sent.some(f => f.startsWith('level')), 'files for later are not downloaded before they are used');
await get(d, 'level 1.txt');
await get(d, 'level2.txt');
await d.page.waitForFunction(async () => (await Promise.all(['level%201.txt', 'level2.txt'].map(f => caches.match(f)))).every(Boolean));
await d.context.setOffline(true);
check((await get(d, 'level 1.txt')) === 'one' && (await get(d, 'level3.txt')) === 'none', 'once used, they also open without a connection');
await d.context.setOffline(false);
sent = [];
big(5, { 'level2.txt': 'two, better' });
check((await d.update()) && sent.sort().join() === 'game.js,level2.txt,sw.js', `an update brings along the used ones (${sent})`);
await d.context.setOffline(true);
check((await get(d, 'level 1.txt')) === 'one' && (await get(d, 'level2.txt')) === 'two, better', 'and they are the right ones');
await d.context.setOffline(false);
broken = { 'level3.txt': 'from another version' };
await get(d, 'level3.txt');
await d.page.waitForTimeout(300);
check(!(await d.page.evaluate(async () => !!(await caches.match('level3.txt')))), 'a file from another version is not kept');
broken = {};
for (const f of ['level 1.txt', 'level2.txt', 'level3.txt']) rmSync(join(site, f));

// Going back to an earlier version
release(2);
check((await d.update()) && (await d.version()) === 2, 'going back to an earlier version works');

// A device with a copy from before this code, and something of its own in another cache
release(1);
write({ 'sw.js': OLD });
d = await device();
await d.page.evaluate(() => caches.open('other'));
check((await d.names()) === 'demo-0000000000,other' && (await d.offline()) === 1, 'the older offline code works');
sent = [];
const next = release(2);
check((await d.update()) && (await d.version()) === 2 && (await d.offline()) === 2, 'a device with the older code gets the update');
check(!sent.includes('big.js') && sent.includes('game.js'), `and downloads only what changed (${sent})`);
check((await d.saved()) === '77' && (await d.names()) === `${next.name},other`, "and keeps saved progress and other programs' files");

await browser.close();
server.close();
server.closeAllConnections();
rmSync(site, { recursive: true });
process.exitCode = wrong.length ? 1 : 0;
