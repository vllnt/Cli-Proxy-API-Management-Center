/**
 * Generic API call helper (proxied via management API).
 */

import { apiClient } from './client';
import type { HttpRequestConfig } from './http';
import { isRecord } from '@/utils/helpers';
import { useQuotaFreshnessStore, type QuotaCacheState } from '@/stores/useQuotaFreshnessStore';
import { normalizeAuthIndex } from '@/utils/authIndex';

export interface ApiCallRequest {
  authIndex?: string;
  proxy_url?: string;
  method: string;
  url: string;
  header?: Record<string, string>;
  data?: string;
}

export interface ApiCallResult<T = unknown> {
  statusCode: number;
  header: Record<string, string[]>;
  bodyText: string;
  body: T | null;
}

const normalizeBody = (input: unknown): { bodyText: string; body: unknown | null } => {
  if (input === undefined || input === null) {
    return { bodyText: '', body: null };
  }

  if (typeof input === 'string') {
    const text = input;
    const trimmed = text.trim();
    if (!trimmed) {
      return { bodyText: text, body: null };
    }
    try {
      return { bodyText: text, body: JSON.parse(trimmed) };
    } catch {
      return { bodyText: text, body: text };
    }
  }

  try {
    return { bodyText: JSON.stringify(input), body: input };
  } catch {
    return { bodyText: String(input), body: input };
  }
};

export const getApiCallErrorMessage = (result: ApiCallResult): string => {
  const status = result.statusCode;
  const body = result.body;
  const bodyText = result.bodyText;
  let message = '';

  if (isRecord(body)) {
    const errorValue = body.error;
    if (isRecord(errorValue) && typeof errorValue.message === 'string') {
      message = errorValue.message;
    } else if (typeof errorValue === 'string') {
      message = errorValue;
    }
    if (!message && typeof body.message === 'string') {
      message = body.message;
    }
  } else if (typeof body === 'string') {
    message = body;
  }

  if (!message && bodyText) {
    message = bodyText;
  }

  if (status && message) return `${status} ${message}`.trim();
  if (status) return `HTTP ${status}`;
  return message || 'Request failed';
};

const firstHeader = (header: Record<string, string[]>, name: string): string | undefined => {
  const key = Object.keys(header).find((candidate) => candidate.toLowerCase() === name);
  return key ? header[key]?.[0] : undefined;
};

const CACHE_STATES: readonly QuotaCacheState[] = ['miss', 'hit', 'stale', 'negative'];

/**
 * True when the gateway answered from its saved copy instead of asking the provider. A saved
 * answer can predate a change the page just made upstream, such as spending a reset credit.
 */
export const isGatewayCachedAnswer = (header: Record<string, string[]>): boolean => {
  const state = firstHeader(header, 'x-cliproxy-cache');
  return state !== undefined && state !== 'miss';
};

/**
 * The gateway saves quota answers and says so in these headers. Keep what they say so the
 * page can show when the data is from instead of an error while a provider is limiting.
 */
const recordGatewayCacheNote = (
  authIndex: string | undefined,
  url: string,
  header: Record<string, string[]>
) => {
  const normalized = normalizeAuthIndex(authIndex);
  const state = firstHeader(header, 'x-cliproxy-cache');
  if (!normalized || !state || !CACHE_STATES.includes(state as QuotaCacheState)) return;
  const now = Date.now();
  const ageSeconds = Number(firstHeader(header, 'x-cliproxy-cache-age'));
  const retrySeconds = Number(firstHeader(header, 'retry-after'));
  const backingOff = state === 'stale' || state === 'negative';
  useQuotaFreshnessStore.getState().recordNote(normalized, url, {
    state: state as QuotaCacheState,
    at: now,
    ageMs: Number.isFinite(ageSeconds) && ageSeconds > 0 ? ageSeconds * 1000 : 0,
    retryAt:
      backingOff && Number.isFinite(retrySeconds) && retrySeconds > 0
        ? now + retrySeconds * 1000
        : null,
  });
};

let freshReadDepth = 0;

/**
 * Ask the gateway for a fresh quota answer instead of a saved one. It still refuses to ask
 * the provider more than once every few seconds per account.
 */
export async function runWithFreshQuotaReads<T>(work: () => Promise<T>): Promise<T> {
  freshReadDepth += 1;
  try {
    return await work();
  } finally {
    freshReadDepth -= 1;
  }
}

const createApiCallApi = (client: Pick<typeof apiClient, 'post'>) => ({
  request: async (payload: ApiCallRequest, config?: HttpRequestConfig): Promise<ApiCallResult> => {
    const outgoing =
      freshReadDepth > 0 && payload.method.toUpperCase() === 'GET'
        ? { ...payload, header: { ...payload.header, 'Cache-Control': 'no-cache' } }
        : payload;
    const response = await client.post<Record<string, unknown>>(
      '/requests/api-call',
      outgoing,
      config
    );
    const statusCode = Number(response?.status_code ?? 0);
    const header = (response?.header ?? {}) as Record<string, string[]>;
    const { bodyText, body } = normalizeBody(response?.body);
    recordGatewayCacheNote(payload.authIndex, payload.url, header);

    return {
      statusCode,
      header,
      bodyText,
      body,
    };
  },
});

export const apiCallApi = createApiCallApi(apiClient);

/** Pin a mutation to its initiating connection, including response event ownership. */
export const captureApiCallApi = (isCurrent?: () => boolean) =>
  createApiCallApi(apiClient.captureConnection(isCurrent));
