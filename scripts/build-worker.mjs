import { build } from 'esbuild';

await Promise.all(['ingest', 'enrich', 'admin'].map(worker => build({
  entryPoints: [`workers/${worker}/src/index.ts`],
  outfile: `dist/${worker}.js`, bundle: true, format: 'esm',
  platform: 'browser', target: 'es2022', sourcemap: false,
})));
