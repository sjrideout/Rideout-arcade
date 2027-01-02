// Writes sw.js into a finished game. It keeps the whole game on the device, so the game opens without a connection,
// and an update downloads only the files that changed. Shared by every game. kit/README.md shows how to use it.
//
// Run it last, after the build: node node_modules/game-kit/kit/offline.mjs <folder> <name>
//   --skip=<pattern>   files to leave out
//   --later=<pattern>  files to keep only once they are used, for games too big to download whole
// Never rename sw.js or change a game's name: copies already on people's devices look for both.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const sha = (...parts) => parts.reduce((h, p) => h.update(p), createHash('sha256')).digest('hex');

export function writeOffline(site, game, { skip, later } = {}) {
  const root = resolve(site);
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile())
    .map(f => relative(root, join(f.parentPath, f.name)).replace(/\\/g, '/'))
    // The link preview is for other apps. Files that start with . or _ are settings, and are not part of the site.
    .filter(f => f !== 'sw.js' && f !== 'preview.jpg' && !/^[._]/.test(f) && !(skip && new RegExp(skip).test(f)))
    .sort();
  // Each file's address and what is in it. The page itself goes by './'.
  const list = Object.fromEntries(files.map(f => [f === 'index.html' ? './' : f.split('/').map(encodeURIComponent).join('/'), sha(readFileSync(join(root, f)))]));
  if (!list['./']) throw new Error(`there is no index.html in ${root}`);
  // Any change to any file gives the copy a new name, and so changes sw.js. That is how devices notice a new version.
  const isLater = f => later && f !== './' && new RegExp(later).test(decodeURIComponent(f));
  const name = `${game}-${sha(JSON.stringify(list)).slice(0, 10)}`;
  const code = worker.toString().replace(/^function worker\(.*?\) \{\n|\n\}$/g, '').replace(/^ {2}/gm, '');
  writeFileSync(
    join(root, 'sw.js'),
    `// Made by the shared kit: https://github.com/sjrideout/Rideout-arcade/blob/main/kit/offline.mjs
const GAME = ${JSON.stringify(game)}, NAME = ${JSON.stringify(name)};
const FILES = ${JSON.stringify(Object.fromEntries(Object.entries(list).filter(([f]) => !isLater(f))))};
const LATER = ${JSON.stringify(Object.fromEntries(Object.entries(list).filter(([f]) => isLater(f))))};
${code}
`
  );
  return { name, files: files.length };
}

// Everything in here runs on the player's device, as sw.js.
function worker(GAME, NAME, FILES, LATER) {
  const paths = list => new Map(Object.keys(list).map(f => [new URL(f, location).pathname, f]));
  const ALL = { ...FILES, ...LATER }, NOW = paths(FILES), ONCE_USED = paths(LATER);
  const ours = async () => (await caches.keys()).filter(k => k.startsWith(GAME + '-'));
  const sha = async r => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await r.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('');

  // Goes by what is in each file, so copies made before this code existed count too, and so does an update that was cut off.
  async function save(file, to, from) {
    for (const cache of from) {
      const old = await cache.match(file);
      if (old && (await sha(old.clone())) === ALL[file]) return to.put(file, old);
    }
    // 'no-cache' asks the server if the browser's own copy is still right. 'reload' always downloads.
    for (const cache of ['no-cache', 'reload']) {
      const r = await fetch(new Request(file, { cache }));
      if (!r.ok) throw new Error(`${r.status} for ${file}`);
      // Cloudflare can add things to a page, but never to other files.
      if ((await sha(r.clone())) === ALL[file] || (file === './' && cache === 'reload')) return to.put(file, r);
    }
    throw new Error(`${file} is from another version`);
  }

  // True if the player has used this file before. On a first visit, it may still be in the browser's own copy.
  async function used(file, to, from) {
    for (const cache of from) if (await cache.match(file)) return true;
    try {
      await keep(file, await fetch(new Request(file, { cache: 'only-if-cached', mode: 'same-origin' })), to);
    } catch {} // not every browser can look there
    return false;
  }

  // Saves a file the player just used, if it belongs to this version.
  async function keep(file, r, cache) {
    if (r.ok && (await sha(r.clone())) === LATER[file]) await cache.put(file, r);
  }

  // If any file fails, the version on the device stays as it is, and the next visit tries again.
  async function install() {
    const from = await Promise.all((await ours()).map(k => caches.open(k)));
    const to = await caches.open(NAME);
    const todo = Object.keys(ALL);
    await Promise.all([1, 2, 3, 4, 5, 6].map(async () => {
      while (todo.length) {
        const file = todo.shift();
        if (file in FILES || (await used(file, to, from))) await save(file, to, from);
      }
    }));
    await self.skipWaiting();
  }

  async function activate() {
    await Promise.all((await ours()).filter(k => k !== NAME).map(k => caches.delete(k)));
    await self.clients.claim();
  }

  async function answer(e, file) {
    const cache = await caches.open(NAME);
    const saved = await cache.match(e.request, { ignoreSearch: true });
    if (saved) return saved;
    const r = await fetch(e.request);
    if (file) e.waitUntil(keep(file, r.clone(), cache).catch(() => {})); // the device may be full
    return r;
  }

  self.addEventListener('install', e => e.waitUntil(install()));
  self.addEventListener('activate', e => e.waitUntil(activate()));
  self.addEventListener('fetch', e => {
    const url = new URL(e.request.url);
    // Anything that is not one of the game's files, such as its server, is left alone.
    if (e.request.method === 'GET' && url.origin === location.origin && (NOW.has(url.pathname) || ONCE_USED.has(url.pathname))) e.respondWith(answer(e, ONCE_USED.get(url.pathname)));
  });
}

// Run as a command, not imported
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals: [site, game, ...more] } = parseArgs({ allowPositionals: true, options: { skip: { type: 'string' }, later: { type: 'string' } } });
  if (!game || more.length) throw new Error('usage: offline.mjs <folder> <name> [--skip=<pattern>] [--later=<pattern>]');
  const { name, files } = writeOffline(site, game, values);
  console.log(`offline copy ${name}, ${files} files`);
}
