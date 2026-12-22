import { createApp } from './app.js';
import { WorkerCacheAdapter } from './cache.js';
import { loadConfig } from './config.js';
import type { AppEnv } from './types.js';

const workerCache = new WorkerCacheAdapter();

export default {
  async fetch(request: Request, env: AppEnv): Promise<Response> {
    const app = createApp({
      mode: 'worker',
      getConfig: () => loadConfig(env),
      cache: workerCache,
    });
    return app.fetch(request);
  },
};
