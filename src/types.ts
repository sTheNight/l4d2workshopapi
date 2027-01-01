export interface WorkshopTag {
  tag: string;
}

export interface WorkshopChildRef {
  publishedfileid: string;
}

export interface WorkshopPreview {
  previewid?: string;
  url?: string;
  filename?: string;
  preview_type?: number;
}

export interface WorkshopItem {
  publishedfileid: string;
  title: string;
  description?: string;
  file_description?: string;
  preview_url?: string;
  file_url?: string;
  filename?: string;
  file_size?: number;
  file_type: number;
  creator?: string;
  author?: string;
  views?: number;
  subscriptions?: number;
  tags: WorkshopTag[];
  result: number;
  child_items: WorkshopItem[];
  required_items: WorkshopChildRef[];
  children: WorkshopChildRef[];
  previews?: WorkshopPreview[];
}

export interface CdnIpOption {
  ip: string;
  category?: string;
  recommend?: string;
}

export type SortKey = 'trend' | 'recent' | 'top' | 'subs' | 'relevance';

export type RuntimeMode = 'worker' | 'node';

export interface AppEnv {
  STEAM_API_KEY?: string;
  APP_ID?: string;
  PAGE_SIZE?: string;
  CACHE_TTL_LIST?: string;
  CACHE_TTL_DETAIL?: string;
  CORS_ORIGIN?: string;
  PORT?: string;
  IP_POOL_JSON?: string;
  REQUEST_TIMEOUT_MS?: string;
  STEAMCMD_ENABLED?: string;
  PARSE_FALLBACK_URL?: string;
}

export interface AppConfig {
  steamApiKey?: string;
  appId: number;
  pageSize: number;
  cacheTtlList: number;
  cacheTtlDetail: number;
  corsOrigin: string;
  port: number;
  ipPoolJson?: string;
  requestTimeoutMs: number;
  steamCmdEnabled: boolean;
  parseFallbackUrl?: string;
}

export interface ListResponse {
  response: {
    publishedfiledetails: WorkshopItem[];
    total: number;
  };
}

export interface DetailResponse {
  response: {
    publishedfiledetails: WorkshopItem[];
  };
}

export interface HealthResponse {
  ok: true;
  mode: RuntimeMode;
  steamApiKeyConfigured: boolean;
}

export type SteamPlayerStatus =
  | 'ok'
  | 'game_stats_unavailable'
  | 'invalid_steamid64'
  | 'profile_private'
  | 'player_not_found'
  | 'upstream_rate_limited'
  | 'service_unavailable'
  | 'request_timeout'
  | 'upstream_failure';

export interface SteamPlayerProfile {
  steamid64: string;
  nickname?: string;
  avatar_url?: string;
}

export interface SteamWeaponStats {
  shots?: number;
  hits?: number;
  kills?: number;
  headshots?: number;
  damage?: number;
  accuracy_percent?: number;
  headshot_rate_percent?: number;
}

export interface SteamPlayerGameStats {
  playtime_seconds?: number;
  overview?: Record<string, number>;
  weapons?: Record<string, SteamWeaponStats>;
}

export interface SteamPlayerResponse {
  status: SteamPlayerStatus;
  player?: SteamPlayerProfile;
  game?: SteamPlayerGameStats;
}
