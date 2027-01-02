// Run it with: npm install && npx playwright install chromium && node tests/smoke.mjs
import { join } from 'node:path';
import { smoke } from '../kit/smoke.mjs';

await smoke({
  site: join(import.meta.dirname, '../public'),
  ready: () => document.querySelectorAll('.game-card[href^="https://"]').length >= 4
});
