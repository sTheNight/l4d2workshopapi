import type { AppConfig, AppEnv } from './types.js';

function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

function parseBoolean(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function sanitizeOptionalUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function loadConfig(env?: AppEnv): AppConfig {
  const procEnv: AppEnv =
    typeof process !== 'undefined' && process.env ? (process.env as AppEnv) : {};
  const source: AppEnv = env ?? procEnv;

  const steamApiKey = source.STEAM_API_KEY?.trim() || undefined;
  const corsOrigin = source.CORS_ORIGIN?.trim() || '*';
  const ipPoolJson = source.IP_POOL_JSON?.trim() || undefined;

  return {
    steamApiKey,
    appId: parseBoundedInt(source.APP_ID, 550, 1, 2_147_483_647),
    pageSize: parseBoundedInt(source.PAGE_SIZE, 20, 1, 50),
    cacheTtlList: parseBoundedInt(source.CACHE_TTL_LIST, 120, 0, 86_400),
    cacheTtlDetail: parseBoundedInt(source.CACHE_TTL_DETAIL, 300, 0, 86_400),
    corsOrigin,
    port: parseBoundedInt(source.PORT, 8787, 1, 65_535),
    ipPoolJson,
    requestTimeoutMs: parseBoundedInt(source.REQUEST_TIMEOUT_MS, 10_000, 1_000, 60_000),
    steamCmdEnabled: parseBoolean(source.STEAMCMD_ENABLED),
    parseFallbackUrl: sanitizeOptionalUrl(source.PARSE_FALLBACK_URL),
  };
}
