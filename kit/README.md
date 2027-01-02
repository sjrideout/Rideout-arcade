# Code the games share

Each game uses a numbered version (a git tag such as `kit-v6`), so a change here reaches a game only when that game moves to a newer number.
`tests/kit.mjs` checks the browser test, and `tests/offline.mjs` checks the offline copy. To release a change: merge it, then tag `main` with the next number. Never move a tag that a game already uses.

## Browser test: `smoke.mjs`

Opens the finished game on a phone-sized screen and fails on errors, missing files, or missing icons and preview pictures. The settings are described in the file.

```js
import { smoke } from 'game-kit/smoke.mjs';

await smoke({
  site: 'public',
  address: 'https://my-game.rideout.xyz/',
  ready: () => !document.getElementById('loading'),
  offline: true,
  play: async ({ page, check }) => {
    await page.click('#start');
    check(await page.locator('#board').isVisible(), 'the game starts');
  }
});
```

Install it, along with the right version of Playwright, with:

```bash
npm install --no-save https://codeload.github.com/sjrideout/Rideout-arcade/tar.gz/refs/tags/kit-v6
```

## Offline copy: `offline.mjs`

Writes `sw.js`, which keeps the whole game on the device so it opens without a connection. Run it after the build, with the finished folder and the game's name:

```bash
node node_modules/game-kit/kit/offline.mjs dist my-game
```

An update downloads only the files that changed. It takes over once every file has arrived and is the right one, and until then the older version keeps working. Saved progress is never touched. `--skip='^licenses'` leaves files out. `--later='^assets/models/'` keeps files only once the player has used them, for games too big to download whole.

The game's page registers `sw.js` and decides when to reload for an update, so a game in progress is never interrupted. Never rename `sw.js` or change the game's name, because copies already on people's devices look for both.

## Publishing: `.github/workflows/publish.yml`

Tests every pull request, and publishes `main` to Cloudflare once the tests pass. In the game's own workflow:

```yaml
on:
  pull_request:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

# One at a time on main, so an older version can't finish last and replace a newer one
concurrency:
  group: deploy-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  publish:
    uses: sjrideout/Rideout-arcade/.github/workflows/publish.yml@kit-v6
    with:
      install: npm install --no-save https://codeload.github.com/sjrideout/Rideout-arcade/tar.gz/refs/tags/kit-v6
      test: node tests/smoke.mjs
    secrets:
      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
```

Without more settings it publishes the files as they are in git. Games that need more can also set:

- `site`: the folder the build makes, such as `dist`. Publishing uses the very files that were tested.
- `cache`: `npm`, to keep downloaded packages between runs.
- `report`: a folder the tests write to, kept with the run when a test fails.
- `worker`: the folder with the Wrangler settings, if it is not the top one.
- `deploy-install`: what the game's server needs before publishing.
