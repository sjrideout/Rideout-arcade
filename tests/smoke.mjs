// Run it with: npm install && npx playwright install chromium && node tests/smoke.mjs
import { join } from 'node:path';
import { smoke } from '../kit/smoke.mjs';

const GAMES = ['turbo-swipe', 'critter-crate', 'hydroblast', 'hexdrift', 'beaver-battle'];

await smoke({
  site: join(import.meta.dirname, '../public'),
  address: 'https://fun.rideout.xyz/',
  ready: () => document.querySelector('.game-card'),
  play: async ({ page, check }) => {
    for (const game of GAMES) check(await page.locator(`.game-card[href="https://${game}.rideout.xyz/"]`).count() === 1, `${game} has a card`);
    // The smallest phones, and larger ones zoomed in
    await page.setViewportSize({ width: 320, height: 568 });
    const margins = await page.locator('.game-card').first().evaluate(card => { const r = card.getBoundingClientRect(); return [r.left, innerWidth - r.right]; });
    check(margins[0] === margins[1], `the cards fit on a small phone (margins ${margins})`);
  }
});
