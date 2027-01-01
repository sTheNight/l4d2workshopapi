import { sanitizeHttpsUrl, toNumberOrUndefined, type FetchLike } from './steam.js';
import type {
  AppConfig,
  SteamPlayerGameStats,
  SteamPlayerProfile,
  SteamPlayerResponse,
  SteamWeaponStats,
} from './types.js';

const STEAM_API_BASE = 'https://api.steampowered.com';
const STEAMID64_BASE = 76561197960265728n;
const UINT32_MAX = 4294967295n;
const UINT31_MAX = 2147483647n;
const MAX_STEAM_ID_INPUT_LENGTH = 32;
const MAX_RETRY_AFTER_SECONDS = 3600;

const STEAMID64_REGEX = /^\d{17}$/;
const STEAM2_REGEX = /^STEAM_[01]:([01]):(\d+)$/;
const STEAM3_REGEX = /^U:1:(\d+)$/;
const UNSIGNED_INT_REGEX = /^\d+$/;

export interface SteamPlayerQueryResult {
  httpStatus: 200 | 400 | 403 | 404 | 429 | 502 | 503 | 504;
  body: SteamPlayerResponse;
  retryAfterSeconds?: number;
}

/**
 * Normalizes SteamID64, Steam2, or Steam3 strings into a 17-digit individual SteamID64.
 * Returns null if the input is invalid or out of range.
 */
export function normalizeSteamId64(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const input = raw.trim().toUpperCase();
  if (!input || input.length > MAX_STEAM_ID_INPUT_LENGTH) return null;

  if (STEAMID64_REGEX.test(input)) {
    const value = BigInt(input);
    if (value > STEAMID64_BASE && value <= STEAMID64_BASE + UINT32_MAX) {
      return value.toString();
    }
    return null;
  }

  const steam2Match = STEAM2_REGEX.exec(input);
  if (steam2Match) {
    const odd = BigInt(steam2Match[1]);
    const half = BigInt(steam2Match[2]);
    if (half > UINT31_MAX) return null;
    const accountId = half * 2n + odd;
    if (accountId === 0n || accountId > UINT32_MAX) return null;
    return (STEAMID64_BASE + accountId).toString();
  }

  let steam3Candidate = input;
  if (steam3Candidate.startsWith('[') && steam3Candidate.endsWith(']')) {
    steam3Candidate = steam3Candidate.slice(1, -1);
  } else if (steam3Candidate.startsWith('[') || steam3Candidate.endsWith(']')) {
    return null;
  }

  const steam3Match = STEAM3_REGEX.exec(steam3Candidate);
  if (steam3Match) {
    const accountId = BigInt(steam3Match[1]);
    if (accountId === 0n || accountId > UINT32_MAX) return null;
    return (STEAMID64_BASE + accountId).toString();
  }

  return null;
}

/**
 * Parses a Retry-After header value (seconds or HTTP date) clamped to [0, 3600].
 */
export function parseRetryAfterSeconds(raw: string | null | undefined, nowMs = Date.now()): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;

  if (UNSIGNED_INT_REGEX.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed)) return MAX_RETRY_AFTER_SECONDS;
    if (parsed < 1) return 1;
    if (parsed > MAX_RETRY_AFTER_SECONDS) return MAX_RETRY_AFTER_SECONDS;
    return parsed;
  }

  const targetMs = Date.parse(trimmed);
  if (!Number.isFinite(targetMs)) return 0;
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return 0;
  const seconds = Math.ceil(diffMs / 1000);
  return Math.min(seconds, MAX_RETRY_AFTER_SECONDS);
}

interface RawFetchResult {
  ok: boolean;
  status: number;
  retryAfterSeconds: number;
  timedOut: boolean;
  data?: Record<string, unknown>;
}

async function fetchSteamJson(
  url: string,
  timeoutMs: number,
  fetchImpl: FetchLike,
): Promise<RawFetchResult> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return { ok: false, status: timedOut ? 504 : 502, retryAfterSeconds: 0, timedOut };
  }

  const retryAfterSeconds =
    response.status === 429 || response.status === 503
      ? parseRetryAfterSeconds(response.headers.get('Retry-After'))
      : 0;

  if (!response.ok) {
    return { ok: false, status: response.status, retryAfterSeconds, timedOut: false };
  }

  try {
    const parsed = await response.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 502, retryAfterSeconds: 0, timedOut: false };
    }
    return {
      ok: true,
      status: response.status,
      retryAfterSeconds: 0,
      timedOut: false,
      data: parsed as Record<string, unknown>,
    };
  } catch {
    return { ok: false, status: 502, retryAfterSeconds: 0, timedOut: false };
  }
}

function roundPercent(numerator: number, denominator: number): number | undefined {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return undefined;
  }
  return Math.round((numerator / denominator) * 10000) / 100;
}

const WEAPON_METRIC_ALIASES: Record<string, keyof Pick<SteamWeaponStats, 'shots' | 'hits' | 'kills' | 'headshots' | 'damage'>> = {
  shots: 'shots',
  shotsfired: 'shots',
  hits: 'hits',
  hit: 'hits',
  kills: 'kills',
  headshots: 'headshots',
  damage: 'damage',
};

const WEAPON_STAT_PATTERN =
  /^(?:stat\.)?(?:weapons?|wpn)\.([a-z0-9_]+)\.(shots|shotsfired|hits|hit|kills|headshots|damage)(?:\.total)?$/i;

function extractGameStats(rawStats: unknown): {
  overview: Record<string, number>;
  weapons: Record<string, SteamWeaponStats>;
} {
  const overview: Record<string, number> = {};
  const weapons: Record<string, SteamWeaponStats> = {};

  if (!Array.isArray(rawStats)) {
    return { overview, weapons };
  }

  for (const entry of rawStats) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    const value = toNumberOrUndefined(record.value);
    if (!name || value === undefined) continue;

    overview[name] = value;

    const weaponMatch = WEAPON_STAT_PATTERN.exec(name);
    if (weaponMatch) {
      const weaponKey = weaponMatch[1].toLowerCase();
      const metricKey = WEAPON_METRIC_ALIASES[weaponMatch[2].toLowerCase()];
      if (metricKey) {
        let bucket = weapons[weaponKey];
        if (!bucket) {
          bucket = {};
          weapons[weaponKey] = bucket;
        }
        bucket[metricKey] = value;
      }
    }
  }

  for (const bucket of Object.values(weapons)) {
    if (bucket.hits !== undefined && bucket.shots !== undefined) {
      const acc = roundPercent(bucket.hits, bucket.shots);
      if (acc !== undefined) bucket.accuracy_percent = acc;
    }
    if (bucket.headshots !== undefined && bucket.kills !== undefined) {
      const hsRate = roundPercent(bucket.headshots, bucket.kills);
      if (hsRate !== undefined) bucket.headshot_rate_percent = hsRate;
    }
  }

  return { overview, weapons };
}

function buildPlayerProfile(
  steamid64: string,
  summary: Record<string, unknown>,
): SteamPlayerProfile {
  const profile: SteamPlayerProfile = { steamid64 };

  if (typeof summary.personaname === 'string' && summary.personaname.trim()) {
    profile.nickname = summary.personaname.trim();
  }

  const avatarUrl =
    sanitizeHttpsUrl(summary.avatarfull) ??
    sanitizeHttpsUrl(summary.avatarmedium) ??
    sanitizeHttpsUrl(summary.avatar);
  if (avatarUrl) {
    profile.avatar_url = avatarUrl;
  }

  return profile;
}

export async function querySteamPlayer(
  steamid64: string,
  config: AppConfig,
  fetchImpl: FetchLike = fetch,
): Promise<SteamPlayerQueryResult> {
  if (!config.steamApiKey) {
    return {
      httpStatus: 503,
      body: { status: 'service_unavailable' },
    };
  }

  const summarySearch = new URLSearchParams({
    key: config.steamApiKey,
    steamids: steamid64,
  });
  const summaryRes = await fetchSteamJson(
    `${STEAM_API_BASE}/ISteamUser/GetPlayerSummaries/v2/?${summarySearch.toString()}`,
    config.requestTimeoutMs,
    fetchImpl,
  );

  if (!summaryRes.ok) {
    if (summaryRes.timedOut) {
      return { httpStatus: 504, body: { status: 'request_timeout' } };
    }
    if (summaryRes.status === 429) {
      return {
        httpStatus: 429,
        body: { status: 'upstream_rate_limited' },
        retryAfterSeconds: summaryRes.retryAfterSeconds || undefined,
      };
    }
    if (summaryRes.status === 503) {
      return {
        httpStatus: 503,
        body: { status: 'service_unavailable' },
        retryAfterSeconds: summaryRes.retryAfterSeconds || undefined,
      };
    }
    return { httpStatus: 502, body: { status: 'upstream_failure' } };
  }

  const responseObj =
    summaryRes.data?.response && typeof summaryRes.data.response === 'object'
      ? (summaryRes.data.response as Record<string, unknown>)
      : {};
  const players = Array.isArray(responseObj.players) ? responseObj.players : [];
  const rawPlayer = players.find(
    (entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'),
  );

  if (!rawPlayer) {
    return { httpStatus: 404, body: { status: 'player_not_found' } };
  }

  const visibility = toNumberOrUndefined(rawPlayer.communityvisibilitystate);
  if (visibility !== 3) {
    return { httpStatus: 403, body: { status: 'profile_private' } };
  }

  const player = buildPlayerProfile(steamid64, rawPlayer);

  const ownedSearch = new URLSearchParams({
    key: config.steamApiKey,
    steamid: steamid64,
    include_appinfo: 'false',
    include_played_free_games: 'true',
  });
  ownedSearch.set('appids_filter[0]', String(config.appId));

  const statsSearch = new URLSearchParams({
    key: config.steamApiKey,
    steamid: steamid64,
    appid: String(config.appId),
  });

  const [ownedRes, statsRes] = await Promise.all([
    fetchSteamJson(
      `${STEAM_API_BASE}/IPlayerService/GetOwnedGames/v1/?${ownedSearch.toString()}`,
      config.requestTimeoutMs,
      fetchImpl,
    ),
    fetchSteamJson(
      `${STEAM_API_BASE}/ISteamUserStats/GetUserStatsForGame/v2/?${statsSearch.toString()}`,
      config.requestTimeoutMs,
      fetchImpl,
    ),
  ]);

  let playtimeSeconds: number | undefined;
  if (ownedRes.ok && ownedRes.data?.response && typeof ownedRes.data.response === 'object') {
    const ownedObj = ownedRes.data.response as Record<string, unknown>;
    const games = Array.isArray(ownedObj.games) ? ownedObj.games : [];
    const targetGame = games.find(
      (entry): entry is Record<string, unknown> =>
        Boolean(entry && typeof entry === 'object') &&
        toNumberOrUndefined((entry as Record<string, unknown>).appid) === config.appId,
    );
    const playtimeMinutes = targetGame ? toNumberOrUndefined(targetGame.playtime_forever) : undefined;
    if (playtimeMinutes !== undefined && playtimeMinutes >= 0) {
      playtimeSeconds = Math.round(playtimeMinutes * 60);
    }
  }

  if (!statsRes.ok) {
    const partialGame: SteamPlayerGameStats | undefined =
      playtimeSeconds !== undefined ? { playtime_seconds: playtimeSeconds } : undefined;

    if (statsRes.status === 429) {
      return {
        httpStatus: 429,
        body: {
          status: 'upstream_rate_limited',
          player,
          ...(partialGame ? { game: partialGame } : {}),
        },
        retryAfterSeconds: statsRes.retryAfterSeconds || undefined,
      };
    }

    return {
      httpStatus: 200,
      body: {
        status: 'game_stats_unavailable',
        player,
        ...(partialGame ? { game: partialGame } : {}),
      },
    };
  }

  const playerStatsObj =
    statsRes.data?.playerstats && typeof statsRes.data.playerstats === 'object'
      ? (statsRes.data.playerstats as Record<string, unknown>)
      : {};
  const rawStats = playerStatsObj.stats;

  if (!Array.isArray(rawStats)) {
    const partialGame: SteamPlayerGameStats | undefined =
      playtimeSeconds !== undefined ? { playtime_seconds: playtimeSeconds } : undefined;
    return {
      httpStatus: 200,
      body: {
        status: 'game_stats_unavailable',
        player,
        ...(partialGame ? { game: partialGame } : {}),
      },
    };
  }

  const { overview, weapons } = extractGameStats(rawStats);
  const game: SteamPlayerGameStats = {};
  if (playtimeSeconds !== undefined) {
    game.playtime_seconds = playtimeSeconds;
  }
  if (Object.keys(overview).length > 0) {
    game.overview = overview;
  }
  if (Object.keys(weapons).length > 0) {
    game.weapons = weapons;
  }

  const hasStats = Boolean(game.overview || game.weapons);
  return {
    httpStatus: 200,
    body: {
      status: hasStats ? 'ok' : 'game_stats_unavailable',
      player,
      ...(Object.keys(game).length > 0 ? { game } : {}),
    },
  };
}
