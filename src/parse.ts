import {
  createUnavailableItem,
  getLegacyPublishedFileDetails,
  getPublishedFileDetails,
  normalizeWorkshopItem,
  type FetchLike,
} from './steam.js';
import type { AppConfig, WorkshopItem } from './types.js';

export interface FileResolver {
  readonly name: string;
  resolve(ids: string[], config: AppConfig): Promise<WorkshopItem[]>;
}

function mergeItemMetadata(primary: WorkshopItem, enriched: WorkshopItem): WorkshopItem {
  return {
    ...primary,
    title: primary.title || enriched.title,
    description: primary.description ?? enriched.description,
    file_description: primary.file_description ?? enriched.file_description,
    preview_url: primary.preview_url ?? enriched.preview_url,
    file_url: primary.file_url ?? enriched.file_url,
    filename: primary.filename ?? enriched.filename,
    file_size: primary.file_size ?? enriched.file_size,
    file_type: primary.file_type || enriched.file_type,
    creator: primary.creator ?? enriched.creator,
    author: primary.author ?? enriched.author,
    views: primary.views ?? enriched.views,
    subscriptions: primary.subscriptions ?? enriched.subscriptions,
    tags: primary.tags.length > 0 ? primary.tags : enriched.tags,
    children: primary.children.length > 0 ? primary.children : enriched.children,
    required_items:
      primary.required_items.length > 0 ? primary.required_items : enriched.required_items,
    child_items: primary.child_items.length > 0 ? primary.child_items : enriched.child_items,
  };
}

/**
 * Default Serverless-safe resolver using anonymous ISteamRemoteStorage/GetPublishedFileDetails/v1,
 * optionally enriched with IPublishedFileService/GetDetails/v1 when STEAM_API_KEY is configured.
 */
export class SteamHttpResolver implements FileResolver {
  readonly name = 'steam-http';
  private readonly fetchImpl: FetchLike;

  constructor(fetchImpl: FetchLike = fetch) {
    this.fetchImpl = fetchImpl;
  }

  async resolve(ids: string[], config: AppConfig): Promise<WorkshopItem[]> {
    if (ids.length === 0) return [];

    const byId = new Map<string, WorkshopItem>();

    // Run legacy direct-link lookup and enriched metadata lookup in parallel when STEAM_API_KEY is present.
    if (config.steamApiKey) {
      const [legacyResult, enrichedResult] = await Promise.allSettled([
        getLegacyPublishedFileDetails(ids, config, this.fetchImpl),
        getPublishedFileDetails(ids, config, undefined, this.fetchImpl),
      ]);

      if (legacyResult.status === 'rejected') {
        throw legacyResult.reason;
      }

      for (const item of legacyResult.value) {
        if (item.publishedfileid) {
          byId.set(item.publishedfileid, item);
        }
      }

      // Best-effort enrichment for metadata/children/required_items.
      if (enrichedResult.status === 'fulfilled') {
        for (const enriched of enrichedResult.value) {
          if (!enriched.publishedfileid) continue;
          const existing = byId.get(enriched.publishedfileid);
          byId.set(
            enriched.publishedfileid,
            existing ? mergeItemMetadata(existing, enriched) : enriched,
          );
        }
      }
    } else {
      const legacyItems = await getLegacyPublishedFileDetails(ids, config, this.fetchImpl);
      for (const item of legacyItems) {
        if (item.publishedfileid) {
          byId.set(item.publishedfileid, item);
        }
      }
    }

    const results = ids.map((id) => byId.get(id) ?? createUnavailableItem(id));

    // Optional external fallback URL extension point (e.g., Node/Docker sidecar service).
    if (config.parseFallbackUrl) {
      const missingIds = results
        .filter((item) => !item.file_url)
        .map((item) => item.publishedfileid);

      if (missingIds.length > 0) {
        try {
          const fallbackItems = await this.callFallbackUrl(missingIds, config);
          const fallbackById = new Map(fallbackItems.map((i) => [i.publishedfileid, i]));
          return results.map((item) => {
            const fallback = fallbackById.get(item.publishedfileid);
            return fallback ? mergeItemMetadata(item, fallback) : item;
          });
        } catch {
          // Non-fatal fallback.
        }
      }
    }

    return results;
  }

  private async callFallbackUrl(ids: string[], config: AppConfig): Promise<WorkshopItem[]> {
    if (!config.parseFallbackUrl) return [];
    const response = await this.fetchImpl(config.parseFallbackUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ids),
      signal: AbortSignal.timeout(config.requestTimeoutMs),
    });
    if (!response.ok) return [];
    const data = await response.json();
    if (!Array.isArray(data)) return [];
    return data
      .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
      .map((entry) => normalizeWorkshopItem(entry));
  }
}

export function createDefaultResolver(fetchImpl: FetchLike = fetch): FileResolver {
  return new SteamHttpResolver(fetchImpl);
}
