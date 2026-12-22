import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { MemoryLruCache } from './cache.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const cache = new MemoryLruCache(500);

const app = createApp({
  mode: 'node',
  getConfig: () => loadConfig(),
  cache,
});

serve(
  {
    fetch: app.fetch,
    port: config.port,
  },
  (info) => {
    console.log(
      `[l4d2-workshop-api] listening on http://0.0.0.0:${info.port} (mode=node, steamApiKeyConfigured=${Boolean(config.steamApiKey)})`,
    );
  },
);
