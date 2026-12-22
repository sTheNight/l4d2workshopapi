import type {
  AppConfig,
  DetailResponse,
  ListResponse,
  SortKey,
  WorkshopChildRef,
  WorkshopItem,
  WorkshopPreview,
  WorkshopTag,
} from './types.js';

export type FetchLike = typeof fetch;

export const SORT_TO_QUERY_TYPE: Record<SortKey, number> = {
  trend: 3, // RankedByTrend
  recent: 21, // RankedByLastUpdatedDate
  top: 0, // RankedByVote
  subs: 9, // RankedByTotalUniqueSubscriptions
  relevance: 12, // RankedByTextSearch
};

export const VALID_SORT_KEYS = Object.keys(SORT_TO_QUERY_TYPE) as SortKey[];

const STEAM_API_BASE = 'https://api.steampowered.com';
const POSITIVE_INT_REGEX = /^[1-9]\d*$/;

export class SteamApiError extends Error {
  readonly status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.name = 'SteamApiError';
    this.status = status;
  }
}

export function isPositiveIntString(value: unknown): value is string {
  return typeof value === 'string' && POSITIVE_INT_REGEX.test(value);
}

export function sanitizeHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'https:') {
      return url.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function toNumberOrUndefined(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    if (Number.isFinite(num)) return num;
  }
  return undefined;
}

function normalizeTags(rawTags: unknown): WorkshopTag[] {
  if (!Array.isArray(rawTags)) return [];
  const tags: WorkshopTag[] = [];
  for (const entry of rawTags) {
    if (typeof entry === 'string' && entry.trim()) {
      tags.push({ tag: entry.trim() });
    } else if (entry && typeof entry === 'object' && 'tag' in entry) {
      const value = (entry as Record<string, unknown>).tag;
      if (typeof value === 'string' && value.trim()) {
        tags.push({ tag: value.trim() });
      }
    }
  }
  return tags;
}

function normalizeChildRefs(rawRefs: unknown): WorkshopChildRef[] {
  if (!Array.isArray(rawRefs)) return [];
  const seen = new Set<string>();
  const refs: WorkshopChildRef[] = [];
  for (const entry of rawRefs) {
    if (!entry || typeof entry !== 'object') continue;
    const rawId = (entry as Record<string, unknown>).publishedfileid;
    const id = rawId !== undefined && rawId !== null ? String(rawId).trim() : '';
    if (!isPositiveIntString(id) || seen.has(id)) continue;
    seen.add(id);
    refs.push({ publishedfileid: id });
  }
  return refs;
}

function normalizePreviews(rawPreviews: unknown): WorkshopPreview[] {
  if (!Array.isArray(rawPreviews)) return [];
  const previews: WorkshopPreview[] = [];
  for (const entry of rawPreviews) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const url = sanitizeHttpsUrl(rec.url);
    const preview: WorkshopPreview = {};
    if (rec.previewid !== undefined) preview.previewid = String(rec.previewid);
    if (url) preview.url = url;
    if (typeof rec.filename === 'string' && rec.filename) preview.filename = rec.filename;
    const previewType = toNumberOrUndefined(rec.preview_type);
    if (previewType !== undefined) preview.preview_type = previewType;
    if (preview.url) {
      previews.push(preview);
    }
  }
  return previews;
}

export function normalizeWorkshopItem(
  raw: Record<string, unknown>,
  options?: { includePreviews?: boolean },
): WorkshopItem {
  const id =
    raw.publishedfileid !== undefined && raw.publishedfileid !== null
      ? String(raw.publishedfileid).trim()
      : '';
  const title = typeof raw.title === 'string' ? raw.title : '';
  const result = toNumberOrUndefined(raw.result) ?? 1;
  const fileType = toNumberOrUndefined(raw.file_type) ?? 0;

  const item: WorkshopItem = {
    publishedfileid: id,
    title,
    file_type: fileType,
    tags: normalizeTags(raw.tags),
    result,
    child_items: [],
    required_items: normalizeChildRefs(raw.required_items ?? raw.requireditems),
    children: normalizeChildRefs(raw.children),
  };

  if (typeof raw.description === 'string') {
    item.description = raw.description;
  }
  if (typeof raw.file_description === 'string') {
    item.file_description = raw.file_description;
  } else if (typeof raw.short_description === 'string') {
    item.file_description = raw.short_description;
  }

  const previewUrl = sanitizeHttpsUrl(raw.preview_url);
  if (previewUrl) item.preview_url = previewUrl;

  const fileUrl = sanitizeHttpsUrl(raw.file_url);
  if (fileUrl) item.file_url = fileUrl;

  if (typeof raw.filename === 'string' && raw.filename) {
    item.filename = raw.filename;
  }

  const fileSize = toNumberOrUndefined(raw.file_size);
  if (fileSize !== undefined) item.file_size = fileSize;

  if (typeof raw.creator === 'string' && raw.creator.trim()) {
    item.creator = raw.creator.trim();
  } else if (typeof raw.creator === 'number') {
    item.creator = String(raw.creator);
  }

  if (typeof raw.author === 'string' && raw.author.trim()) {
    item.author = raw.author.trim();
  } else if (typeof raw.creator_name === 'string' && raw.creator_name.trim()) {
    item.author = raw.creator_name.trim();
  }

  const views = toNumberOrUndefined(raw.views);
  if (views !== undefined) item.views = views;

  const subscriptions = toNumberOrUndefined(raw.subscriptions);
  if (subscriptions !== undefined) item.subscriptions = subscriptions;

  if (Array.isArray(raw.child_items)) {
    item.child_items = raw.child_items
      .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
      .map((entry) => normalizeWorkshopItem(entry));
  }

  if (options?.includePreviews) {
    const previews = normalizePreviews(raw.previews);
    if (previews.length > 0) {
      item.previews = previews;
    }
  }

  return item;
}

export function createUnavailableItem(publishedfileid: string, result = 9): WorkshopItem {
  return {
    publishedfileid,
    title: '',
    file_type: 0,
    tags: [],
    result,
    child_items: [],
    required_items: [],
    children: [],
  };
}

function redactSecret(text: string, secret?: string): string {
  if (!secret) return text;
  return text.split(secret).join('[REDACTED]');
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: FetchLike,
  secretToRedact?: string,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new SteamApiError('Upstream Steam API request timed out', 504);
    }
    const detail = err instanceof Error ? redactSecret(err.message, secretToRedact) : 'Network error';
    throw new SteamApiError(`Upstream Steam API request failed: ${detail}`, 502);
  }

  if (!response.ok) {
    throw new SteamApiError(`Upstream Steam API returned HTTP ${response.status}`, 502);
  }

  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    throw new SteamApiError('Upstream Steam API returned invalid JSON', 502);
  }
}

export interface ListQueryParams {
  page: number;
  q?: string;
  sort: SortKey;
  filetype: '0' | '1';
  tags?: string;
}

export async function queryWorkshopList(
  params: ListQueryParams,
  config: AppConfig,
  fetchImpl: FetchLike = fetch,
): Promise<ListResponse> {
  if (!config.steamApiKey) {
    throw new SteamApiError('STEAM_API_KEY is not configured', 503);
  }

  const search = new URLSearchParams({
    key: config.steamApiKey,
    appid: String(config.appId),
    page: String(params.page),
    numperpage: String(config.pageSize),
    query_type: String(SORT_TO_QUERY_TYPE[params.sort]),
    filetype: params.filetype,
    return_vote_data: 'true',
    return_tags: 'true',
    return_kv_tags: 'false',
    return_previews: 'true',
    return_children: 'true',
    return_short_description: 'true',
    return_for_sale_data: 'false',
    return_metadata: 'true',
    return_playtime_stats: '0',
  });

  if (params.q && params.q.trim()) {
    search.set('search_text', params.q.trim());
  }

  if (params.tags && params.tags.trim()) {
    const tagList = params.tags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    tagList.forEach((tag, index) => {
      search.set(`requiredtags[${index}]`, tag);
    });
  }

  const url = `${STEAM_API_BASE}/IPublishedFileService/QueryFiles/v1/?${search.toString()}`;
  const data = await fetchJsonWithTimeout(
    url,
    { method: 'GET' },
    config.requestTimeoutMs,
    fetchImpl,
    config.steamApiKey,
  );

  const responseObj =
    data.response && typeof data.response === 'object'
      ? (data.response as Record<string, unknown>)
      : {};
  const rawDetails = Array.isArray(responseObj.publishedfiledetails)
    ? responseObj.publishedfiledetails
    : [];
  const total = toNumberOrUndefined(responseObj.total) ?? rawDetails.length;

  return {
    response: {
      publishedfiledetails: rawDetails
        .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
        .map((entry) => normalizeWorkshopItem(entry)),
      total,
    },
  };
}

export async function getPublishedFileDetails(
  ids: string[],
  config: AppConfig,
  options?: { includePreviews?: boolean },
  fetchImpl: FetchLike = fetch,
): Promise<WorkshopItem[]> {
  if (!config.steamApiKey) {
    throw new SteamApiError('STEAM_API_KEY is not configured', 503);
  }
  if (ids.length === 0) return [];

  const search = new URLSearchParams({
    key: config.steamApiKey,
    includechildren: 'true',
    includetags: 'true',
    includeadditionalpreviews: 'true',
    includekvtags: 'false',
    includevotes: 'true',
    short_description: 'true',
    strip_description_bbcode: 'false',
    desired_revision: '0',
  });

  ids.forEach((id, index) => {
    search.set(`publishedfileids[${index}]`, id);
  });

  const url = `${STEAM_API_BASE}/IPublishedFileService/GetDetails/v1/?${search.toString()}`;
  const data = await fetchJsonWithTimeout(
    url,
    { method: 'GET' },
    config.requestTimeoutMs,
    fetchImpl,
    config.steamApiKey,
  );

  const responseObj =
    data.response && typeof data.response === 'object'
      ? (data.response as Record<string, unknown>)
      : {};
  const rawDetails = Array.isArray(responseObj.publishedfiledetails)
    ? responseObj.publishedfiledetails
    : [];

  return rawDetails
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => normalizeWorkshopItem(entry, { includePreviews: options?.includePreviews }));
}

export async function getWorkshopDetailResponse(
  id: string,
  config: AppConfig,
  options?: { includePreviews?: boolean },
  fetchImpl: FetchLike = fetch,
): Promise<DetailResponse> {
  const items = await getPublishedFileDetails([id], config, options, fetchImpl);
  if (items.length === 0) {
    return {
      response: {
        publishedfiledetails: [createUnavailableItem(id)],
      },
    };
  }

  const primary = items[0];
  if (primary.children.length > 0 && primary.child_items.length === 0) {
    const childIds = primary.children.map((c) => c.publishedfileid).slice(0, 100);
    try {
      const childDetails = await getPublishedFileDetails(childIds, config, undefined, fetchImpl);
      const byId = new Map(childDetails.map((child) => [child.publishedfileid, child]));
      primary.child_items = childIds
        .map((childId) => byId.get(childId))
        .filter((child): child is WorkshopItem => Boolean(child));
    } catch {
      // Child hydration is best-effort; still return the parent item.
    }
  }

  return {
    response: {
      publishedfiledetails: items,
    },
  };
}

export async function getLegacyPublishedFileDetails(
  ids: string[],
  config: AppConfig,
  fetchImpl: FetchLike = fetch,
): Promise<WorkshopItem[]> {
  if (ids.length === 0) return [];

  const body = new URLSearchParams();
  body.set('itemcount', String(ids.length));
  ids.forEach((id, index) => {
    body.set(`publishedfileids[${index}]`, id);
  });

  const url = `${STEAM_API_BASE}/ISteamRemoteStorage/GetPublishedFileDetails/v1/`;
  const data = await fetchJsonWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    },
    config.requestTimeoutMs,
    fetchImpl,
    config.steamApiKey,
  );

  const responseObj =
    data.response && typeof data.response === 'object'
      ? (data.response as Record<string, unknown>)
      : {};
  const rawDetails = Array.isArray(responseObj.publishedfiledetails)
    ? responseObj.publishedfiledetails
    : [];

  return rawDetails
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => normalizeWorkshopItem(entry));
}
