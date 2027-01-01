import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { NoopCache, type ResponseCache } from './cache.js';
import { resolveIpPool } from './ips.js';
import { createDefaultResolver, type FileResolver } from './parse.js';
import { normalizeSteamId64, querySteamPlayer, type SteamPlayerQueryResult } from './player.js';
import {
  getWorkshopDetailResponse,
  isPositiveIntString,
  queryWorkshopList,
  SteamApiError,
  VALID_SORT_KEYS,
  type FetchLike,
} from './steam.js';
import type { AppConfig, AppEnv, HealthResponse, RuntimeMode, SortKey, WorkshopItem } from './types.js';

export const MAX_PARSE_BATCH_SIZE = 100;

export interface CreateAppOptions {
  mode: RuntimeMode;
  getConfig: (env?: AppEnv) => AppConfig;
  cache?: ResponseCache;
  resolver?: FileResolver;
  fetchImpl?: FetchLike;
}

type AppContext = Context<{ Bindings: AppEnv }>;

function scheduleCacheWrite(c: AppContext, writePromise: Promise<void>): void {
  const safePromise = writePromise.catch(() => {
    // Cache write errors must never fail the response.
  });
  try {
    const ctx = c.executionCtx;
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(safePromise);
      return;
    }
  } catch {
    // Node.js runtime does not expose executionCtx.
  }
  void safePromise;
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

export function createApp(options: CreateAppOptions): Hono<{ Bindings: AppEnv }> {
  const app = new Hono<{ Bindings: AppEnv }>();
  const cache = options.cache ?? new NoopCache();
  const fetchImpl = options.fetchImpl ?? fetch;
  const resolver = options.resolver ?? createDefaultResolver(fetchImpl);
  const inFlight = new Map<string, Promise<string>>();
  const playerInFlight = new Map<string, Promise<SteamPlayerQueryResult>>();

  let cachedCorsOrigin: string | undefined;
  let cachedCorsMiddleware: ReturnType<typeof cors> | undefined;

  async function coalesce(key: string, loader: () => Promise<string>): Promise<string> {
    const existing = inFlight.get(key);
    if (existing) {
      return existing;
    }
    const promise = loader().finally(() => {
      inFlight.delete(key);
    });
    inFlight.set(key, promise);
    return promise;
  }

  app.use('*', async (c, next) => {
    const config = options.getConfig(c.env);
    if (!cachedCorsMiddleware || cachedCorsOrigin !== config.corsOrigin) {
      cachedCorsOrigin = config.corsOrigin;
      cachedCorsMiddleware = cors({
        origin: config.corsOrigin,
        allowMethods: ['GET', 'POST', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Authorization'],
      });
    }
    return cachedCorsMiddleware(c, next);
  });

  app.onError((err, c) => {
    const config = options.getConfig(c.env);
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
    const config = options.getConfig(c.env);
    const body: HealthResponse = {
      ok: true,
      mode: options.mode,
      steamApiKeyConfigured: Boolean(config.steamApiKey),
    };
    return c.json(body);
  });

  app.get('/list', async (c) => {
    const config = options.getConfig(c.env);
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

    const json = await coalesce(cacheKey, async () => {
      const result = await queryWorkshopList(
        { page, q, sort, filetype, tags },
        config,
        fetchImpl,
      );
      const serialized = JSON.stringify(result);
      if (config.cacheTtlList > 0) {
        scheduleCacheWrite(c, cache.set(cacheKey, serialized, config.cacheTtlList));
      }
      return serialized;
    });

    return c.body(json, 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Cache': 'MISS',
    });
  });

  app.get('/detail', async (c) => {
    const config = options.getConfig(c.env);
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

    const json = await coalesce(cacheKey, async () => {
      const result = await getWorkshopDetailResponse(
        id,
        config,
        { includePreviews },
        fetchImpl,
      );
      const serialized = JSON.stringify(result);
      if (config.cacheTtlDetail > 0) {
        scheduleCacheWrite(c, cache.set(cacheKey, serialized, config.cacheTtlDetail));
      }
      return serialized;
    });

    return c.body(json, 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Cache': 'MISS',
    });
  });

  app.post('/parse', async (c) => {
    const config = options.getConfig(c.env);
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

    if (config.cacheTtlDetail <= 0) {
      const items = await resolver.resolve(ids, config);
      return c.json(items);
    }

    const cachedById = new Map<string, WorkshopItem>();
    const cachedEntries = await Promise.all(
      ids.map(async (id) => ({
        id,
        raw: await cache.get(`parse:${config.appId}:${id}`),
      })),
    );

    const missingIds: string[] = [];
    for (const entry of cachedEntries) {
      if (entry.raw) {
        try {
          cachedById.set(entry.id, JSON.parse(entry.raw) as WorkshopItem);
          continue;
        } catch {
          // Treat corrupted cache entry as miss.
        }
      }
      missingIds.push(entry.id);
    }

    if (missingIds.length === 0) {
      return c.json(ids.map((id) => cachedById.get(id)!));
    }

    const resolvedItems = await resolver.resolve(missingIds, config);
    const resolvedById = new Map<string, WorkshopItem>();
    for (const item of resolvedItems) {
      if (!item.publishedfileid) continue;
      resolvedById.set(item.publishedfileid, item);
      if (item.result === 1 && (Boolean(item.file_url) || !config.parseFallbackUrl)) {
        scheduleCacheWrite(
          c,
          cache.set(
            `parse:${config.appId}:${item.publishedfileid}`,
            JSON.stringify(item),
            config.cacheTtlDetail,
          ),
        );
      }
    }

    const ordered = ids
      .map((id) => cachedById.get(id) ?? resolvedById.get(id))
      .filter((item): item is WorkshopItem => Boolean(item));
    return c.json(ordered);
  });

  app.get('/v1/steam/player', async (c) => {
    const config = options.getConfig(c.env);
    if (!config.steamApiKey) {
      return c.json({ status: 'service_unavailable' }, 503);
    }

    const steamid64 = normalizeSteamId64(c.req.query('steamid64'));
    if (!steamid64) {
      return c.json({ status: 'invalid_steamid64' }, 400);
    }

    const cacheKey = `player:${config.appId}:${steamid64}`;
    if (config.cacheTtlDetail > 0) {
      const cached = await cache.get(cacheKey);
      if (cached) {
        return c.body(cached, 200, {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Cache': 'HIT',
        });
      }
    }

    let result: SteamPlayerQueryResult;
    const playerInFlightKey = `inFlight:${cacheKey}`;
    const existing = playerInFlight.get(playerInFlightKey);
    if (existing) {
      result = await existing;
    } else {
      const promise = querySteamPlayer(steamid64, config, fetchImpl)
        .then((res) => {
          if (res.httpStatus === 200 && config.cacheTtlDetail > 0) {
            scheduleCacheWrite(c, cache.set(cacheKey, JSON.stringify(res.body), config.cacheTtlDetail));
          }
          return res;
        })
        .finally(() => {
          playerInFlight.delete(playerInFlightKey);
        });
      playerInFlight.set(playerInFlightKey, promise);
      result = await promise;
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Cache': 'MISS',
    };
    if (
      (result.httpStatus === 429 || result.httpStatus === 503) &&
      result.retryAfterSeconds &&
      result.retryAfterSeconds > 0
    ) {
      headers['Retry-After'] = String(result.retryAfterSeconds);
    }

    return c.body(JSON.stringify(result.body), result.httpStatus, headers);
  });

  app.get('/ips', (c) => {
    const config = options.getConfig(c.env);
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
