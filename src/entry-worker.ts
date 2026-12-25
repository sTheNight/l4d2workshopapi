import { createApp } from './app.js';
import { WorkerCacheAdapter } from './cache.js';
import { loadConfig } from './config.js';

const workerCache = new WorkerCacheAdapter();

const app = createApp({
  mode: 'worker',
  getConfig: (env) => loadConfig(env),
  cache: workerCache,
});

export default app;
