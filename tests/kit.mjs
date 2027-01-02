// Checks that the shared test itself notices what it should, with tiny made-up games.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { smoke } from '../kit/smoke.mjs';

const HEAD = '<link rel="apple-touch-icon" href="/icon.png"><meta property="og:image" content="https://game.example/icon.png">';
const GOOD = { 'index.html': `${HEAD}<script type="module" src="/main.mjs"></script>`, 'main.mjs': 'window.open1 = true;', 'icon.png': 'x', 'help/index.html': 'help', 'about.html': 'about' };
const wrong = [];

// `expected` is part of the problem that must be found, or null if there must be none.
async function game(what, files, expected, options = {}) {
  const site = mkdtempSync(join(tmpdir(), 'kit-'));
  for (const [name, text] of Object.entries({ ...GOOD, ...files })) {
    mkdirSync(dirname(join(site, name)), { recursive: true });
    writeFileSync(join(site, name), text);
  }
  console.log(`-- ${what}`);
  const problems = await smoke({ site, address: 'https://game.example/', ready: () => window.open1, ...options });
  if (expected ? !problems.some(p => p.includes(expected)) : problems.length) wrong.push(`${what}: ${JSON.stringify(problems)}`);
  rmSync(site, { recursive: true });
}

const visit = path => ({ play: async ({ page, url }) => { const other = await page.context().newPage(); await other.goto(url + path); } });
const worker = claim => `addEventListener('install', e => e.waitUntil(caches.open('a').then(c => c.addAll(['/', '/main.mjs', '/icon.png'])).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(${claim ? 'clients.claim()' : 'Promise.resolve()'}));
addEventListener('fetch', e => e.respondWith(caches.match(e.request).then(r => r || fetch(e.request))));`;
const register = { 'main.mjs': "window.open1 = true; navigator.serviceWorker.register('/sw.js');" };

await game('a good game passes', {}, null);
await game('a folder with its own page opens', {}, null, visit('help/'));
await game('a page opens without .html', {}, null, visit('about'));
await game('a missing page is noticed', {}, '404', visit('nowhere'));
await game('a broken address is noticed', {}, '400', visit('100%.png'));
await game('an error on a second screen is noticed', { 'about.html': '<script>throw new Error("boom")</script>' }, 'boom', {
  play: async ({ context, url }) => { const big = await context.browser().newContext({ viewport: { width: 1280, height: 800 } }); await (await big.newPage()).goto(url + 'about'); }
});
await game('a missing icon tag is noticed', { 'index.html': GOOD['index.html'].replace('apple-touch-icon', 'other') }, 'Home Screen');
await game('a missing preview tag is noticed', { 'index.html': GOOD['index.html'].replace('og:image', 'other') }, 'link previews');
await game("another site's preview is noticed", { 'index.html': GOOD['index.html'].replace('game.example', 'fun.rideout.xyz') }, 'another site');
await game('an offline copy that takes over at once works', { ...register, 'sw.js': worker(true) }, null, { offline: true });
await game('an offline copy that takes over later works', { ...register, 'sw.js': worker(false) }, null, { offline: true });

console.log(wrong.length ? 'The shared test is wrong about:\n' + wrong.join('\n') : 'The shared test notices everything it should. (The FAIL lines above are meant to be there.)');
process.exitCode = wrong.length ? 1 : 0;
