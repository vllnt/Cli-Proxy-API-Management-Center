/**
 * Display names for client API keys, kept on the server in `access.api-key-names` as a map from
 * key id to name. The id is derived from the key itself (never the other way round), so a name
 * can be set without the config ever containing a second copy of the key.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { apiClient } from './client';
import { getConfigValue, isMissingConfigValue } from './configValue';

const PATH = '/config/access/api-key-names';

const KEY_ID_PATTERN = /^key-[0-9a-f]{8}$/;
const CONTROL_CHARACTER = /\p{Cc}/u;

/** Longest name the server accepts, counted in characters. */
export const API_KEY_NAME_MAX_LENGTH = 64;

/** Same id the usage statistics use: `key-` plus the first 8 hex digits of sha256(trimmed key). */
export function apiKeyId(key: string): string {
  // Pure JS hashing also works when the panel is served over non-localhost HTTP.
  const digest = bytesToHex(sha256(new TextEncoder().encode(key.trim())));
  return `key-${digest.slice(0, 8)}`;
}

export const isApiKeyId = (id: string): boolean => KEY_ID_PATTERN.test(id);

/** The server's rule for a stored name (checked on the trimmed text): 1 to 64 characters, no control characters. */
export function isValidApiKeyName(name: string): boolean {
  if (name !== name.trim() || name.length === 0) return false;
  return [...name].length <= API_KEY_NAME_MAX_LENGTH && !CONTROL_CHARACTER.test(name);
}

const assertKeyId = (id: string): void => {
  if (!isApiKeyId(id)) throw new RangeError('Invalid API key id');
};

/** Keeps only entries the panel can show: a well-formed id with a non-empty text name. */
const readNames = (data: unknown): Record<string, string> => {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return {};
  return Object.fromEntries(
    Object.entries(data).filter(
      (entry): entry is [string, string] =>
        isApiKeyId(entry[0]) && typeof entry[1] === 'string' && entry[1].trim() !== ''
    )
  );
};

export const apiKeyNamesApi = {
  /** All names by key id; empty while the server has none. */
  async list(): Promise<Record<string, string>> {
    return readNames(await getConfigValue<unknown>(PATH, {}));
  },

  /** Sets or renames one key (the server merges); the name is trimmed first. */
  async set(id: string, name: string): Promise<void> {
    assertKeyId(id);
    const trimmed = name.trim();
    if (!isValidApiKeyName(trimmed)) throw new RangeError('Invalid API key name');
    await apiClient.patch(PATH, { [id]: trimmed });
  },

  /** Removes one name. A name that is already absent counts as removed. */
  async clear(id: string): Promise<void> {
    assertKeyId(id);
    try {
      await apiClient.delete(`${PATH}/${id}`);
    } catch (error) {
      if (!isMissingConfigValue(error)) throw error;
    }
  },
};
