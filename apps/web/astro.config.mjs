import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

const base = process.env.RAINMANA_BASE_PATH ?? '/open-source';
if (!/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]*$/.test(base)) throw new Error('INVALID_BASE_PATH');
export default defineConfig({
  output: 'server', adapter: cloudflare({ imageService: 'passthrough', persistState: { path: `../../.local/web-${process.env.RAINMANA_DATA_MODE === 'sample' ? 'sample' : 'catalog'}` } }), base, trailingSlash: 'always',
  session: false,
  server: { allowedHosts: process.env.RAINMANA_PREVIEW_HOST ? [process.env.RAINMANA_PREVIEW_HOST] : [] },
  build: { inlineStylesheets: 'never' },
  vite: { build: { assetsInlineLimit: 0 } },
});
