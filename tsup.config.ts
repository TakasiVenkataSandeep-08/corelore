import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { cli: 'src/cli/cli.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  clean: true,
  // No sourcemaps in the published package — they double file count and embed sourcesContent.
  sourcemap: false,
});
