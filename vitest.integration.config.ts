import { defineConfig } from 'vitest/config';

// Real-model integration tests: downloads/uses the fastembed model.
// Excluded from `npm test`; run via `npm run test:integration` (nightly CI / local).
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
