import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Integration tests download the embedding model; they run via `npm run bench` / nightly CI only.
    exclude: ['test/integration/**', 'node_modules/**'],
  },
});
