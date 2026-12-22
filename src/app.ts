import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { NoopCache, type ResponseCache } from './cache.js';
import { resolveIpPool } from './ips.js';
import { createDefaultResolver, type FileResolver } from './parse.js';
import {
  getWorkshopDetailResponse,
  isPositiveIntString,
  queryWorkshopList,
  SteamApiError,
  VALID_SORT_KEYS,
  type FetchLike,
} from './steam.js';
import type { AppConfig, HealthResponse, RuntimeMode, SortKey } from './types.js';

export const MAX_PARSE_BATCH_SIZE = 100;

export interface CreateAppOptions {
  mode: RuntimeMode;
  getConfig: () => AppConfig;
  cache?: ResponseCache;
  resolver?: FileResolver;
  fetchImpl?: FetchLike;
}

function parsePositiveIntQuery(raw: string | undefined, fallback: number): number | null {
  if (raw === undefined || raw.trim() === '') return fallback;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < 1) return null;
  return value;
}

function parseSortQuery(raw: string | undefined): SortKey | null {
  if (raw === undefined || raw.trim() === '') return 'trend';
  const normalized = raw.trim() as SortKey;
  return VALID_SORT_KEYS.includes(normalized) ? normalized : null;
}

function parseFileTypeQuery(raw: string | undefined): '0' | '1' | null {
  if (raw === undefined || raw.trim() === '') return '0';
  const trimmed = raw.trim();
  if (trimmed === '0' || trimmed === '1') return trimmed;
  return null;
}

export function extractParseIds(payload: unknown): { ids: string[]; error?: string } {
  if (!Array.isArray(payload)) {
    return { ids: [], error: 'Request body must be a JSON array of workshop IDs' };
  }

  const seen = new Set<string>();
  const ids: string[] = [];

  for (const item of payload) {
    if (typeof item !== 'string' && typeof item !== 'number') {
      return { ids: [], error: 'All items in the request array must be strings or numbers' };
    }
    const normalized = typeof item === 'number' ? (Number.isSafeInteger(item) ? String(item) : '') : item.trim();
    if (!isPositiveIntString(normalized) || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    ids.push(normalized);
  }

  if (ids.length > MAX_PARSE_BATCH_SIZE) {
    return {
      ids: [],
      error: `Too many IDs: maximum ${MAX_PARSE_BATCH_SIZE} unique IDs per batch`,
    };
  }

  return { ids };
}

function redactMessage(message: string, secret?: string): string {
  if (!secret) return message;
  return message.split(secret).join('[REDACTED]');
}

export function createApp(options: CreateAppOptions): Hono {
  const app = new Hono();
  const cache = options.cache ?? new NoopCache();
  const fetchImpl = options.fetchImpl ?? fetch;
  const resolver = options.resolver ?? createDefaultResolver(fetchImpl);

  app.use('*', async (c, next) => {
    const config = options.getConfig();
    const middleware = cors({
      origin: config.corsOrigin,
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
    });
    return middleware(c, next);
  });

  app.onError((err, c) => {
    const config = options.getConfig();
    if (err instanceof SteamApiError) {
      return c.json(
        { error: redactMessage(err.message, config.steamApiKey) },
        err.status as 400 | 502 | 503 | 504,
      );
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    return c.json({ error: redactMessage(message, config.steamApiKey) }, 500);
  });

  app.notFound((c) => {
    return c.json({ error: 'Not Found' }, 404);
  });

  app.get('/health', (c) => {
    const config = options.getConfig();
    const body: HealthResponse = {
      ok: true,
      mode: options.mode,
      steamApiKeyConfigured: Boolean(config.steamApiKey),
    };
    return c.json(body);
  });

  app.get('/list', async (c) => {
    const config = options.getConfig();
    if (!config.steamApiKey) {
      return c.json({ error: 'STEAM_API_KEY is not configured' }, 503);
    }

    const page = parsePositiveIntQuery(c.req.query('page'), 1);
    if (page === null) {
      return c.json({ error: 'Invalid query parameter: page must be a positive integer' }, 400);
    }

    const sort = parseSortQuery(c.req.query('sort'));
    if (sort === null) {
      return c.json(
        { error: `Invalid query parameter: sort must be one of ${VALID_SORT_KEYS.join(', ')}` },
        400,
      );
    }

    const filetype = parseFileTypeQuery(c.req.query('filetype'));
    if (filetype === null) {
      return c.json({ error: 'Invalid query parameter: filetype must be "0" or "1"' }, 400);
    }

    const q = c.req.query('q')?.trim() || undefined;
    const tags = c.req.query('tags')?.trim() || undefined;

    const cacheKey = `list:${config.appId}:${config.pageSize}:${page}:${sort}:${filetype}:${q ?? ''}:${tags ?? ''}`;
    if (config.cacheTtlList > 0) {
      const cached = await cache.get(cacheKey);
      if (cached) {
        return c.body(cached, 200, {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Cache': 'HIT',
        });
      }
    }

    const result = await queryWorkshopList(
      { page, q, sort, filetype, tags },
      config,
      fetchImpl,
    );
    const json = JSON.stringify(result);

    if (config.cacheTtlList > 0) {
      await cache.set(cacheKey, json, config.cacheTtlList);
    }

    return c.body(json, 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Cache': 'MISS',
    });
  });

  app.get('/detail', async (c) => {
    const config = options.getConfig();
    if (!config.steamApiKey) {
      return c.json({ error: 'STEAM_API_KEY is not configured' }, 503);
    }

    const id = c.req.query('id')?.trim();
    if (!isPositiveIntString(id)) {
      return c.json({ error: 'Invalid query parameter: id must be a positive integer string' }, 400);
    }

    const includePreviews = c.req.query('with_previews') === '1';
    const cacheKey = `detail:${config.appId}:${id}:${includePreviews ? '1' : '0'}`;

    if (config.cacheTtlDetail > 0) {
      const cached = await cache.get(cacheKey);
      if (cached) {
        return c.body(cached, 200, {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Cache': 'HIT',
        });
      }
    }

    const result = await getWorkshopDetailResponse(
      id,
      config,
      { includePreviews },
      fetchImpl,
    );
    const json = JSON.stringify(result);

    if (config.cacheTtlDetail > 0) {
      await cache.set(cacheKey, json, config.cacheTtlDetail);
    }

    return c.body(json, 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Cache': 'MISS',
    });
  });

  app.post('/parse', async (c) => {
    const config = options.getConfig();
    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json({ error: 'Request body must be valid JSON' }, 400);
    }

    const { ids, error } = extractParseIds(payload);
    if (error) {
      return c.json({ error }, 400);
    }

    if (ids.length === 0) {
      return c.json([]);
    }

    const items = await resolver.resolve(ids, config);
    return c.json(items);
  });

  app.get('/ips', (c) => {
    const config = options.getConfig();
    const format = c.req.query('format')?.trim() || 'entries';
    if (format !== 'entries') {
      return c.json({ error: 'Invalid query parameter: format must be "entries"' }, 400);
    }

    // `domain` is accepted for protocol compatibility (default: cdn.steamusercontent.com).
    const _domain = c.req.query('domain')?.trim() || 'cdn.steamusercontent.com';
    void _domain;

    return c.json(resolveIpPool(config.ipPoolJson));
  });

  return app;
}
