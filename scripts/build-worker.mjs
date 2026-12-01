import { build } from 'esbuild';

await build({
  entryPoints: ['workers/ingest/src/index.ts'],
  outfile: 'dist/ingest.js', bundle: true, format: 'esm',
  platform: 'browser', target: 'es2022', sourcemap: false,
});
