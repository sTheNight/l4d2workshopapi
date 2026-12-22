import type { CdnIpOption } from './types.js';

export const DEFAULT_CDN_IPS: readonly CdnIpOption[] = [
  { ip: '23.59.72.59', category: '内置' },
  { ip: '23.59.72.42', category: '内置' },
  { ip: '23.206.175.162', category: '内置' },
  { ip: '23.206.175.170', category: '内置' },
  { ip: '23.55.51.221', category: '内置' },
  { ip: '23.67.75.74', category: '内置' },
];

const IPV4_REGEX =
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

const IPV6_REGEX = /^[0-9a-fA-F:]+$/;

function isValidIpAddress(value: string): boolean {
  if (IPV4_REGEX.test(value)) return true;
  if (value.includes(':') && IPV6_REGEX.test(value)) {
    try {
      // Standard URL parser validates compressed IPv6 notation safely.
      new URL(`http://[${value}]/`);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function resolveIpPool(ipPoolJson?: string): CdnIpOption[] {
  if (!ipPoolJson || !ipPoolJson.trim()) {
    return DEFAULT_CDN_IPS.map((entry) => ({ ...entry }));
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(ipPoolJson);
  } catch {
    return DEFAULT_CDN_IPS.map((entry) => ({ ...entry }));
  }

  if (!Array.isArray(parsed)) {
    return DEFAULT_CDN_IPS.map((entry) => ({ ...entry }));
  }

  const normalized: CdnIpOption[] = [];
  for (const raw of parsed) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.ip !== 'string') continue;

    const ip = record.ip.trim();
    if (!isValidIpAddress(ip)) continue;

    const option: CdnIpOption = {
      ip,
      category:
        typeof record.category === 'string' && record.category.trim()
          ? record.category.trim()
          : '自定义',
    };

    if (typeof record.recommend === 'string' && record.recommend.trim()) {
      option.recommend = record.recommend;
    }

    normalized.push(option);
  }

  if (normalized.length === 0) {
    return DEFAULT_CDN_IPS.map((entry) => ({ ...entry }));
  }

  return normalized;
}
