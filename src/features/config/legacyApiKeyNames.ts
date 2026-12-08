/**
 * One-time move of API key names that earlier panel versions kept only in this browser
 * (`api-key-names:v1:<apiBase>`, keyed by a per-server fingerprint of the key) to the server.
 * A name moves only when its key is in the list and the server has no name for it yet. The
 * browser entry is removed once every name in it has moved or is superseded.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { apiKeyId, isValidApiKeyName } from '@/services/api/apiKeyNames';
import { obfuscatedStorage } from '@/services/storage/secureStorage';

const STORAGE_PREFIX = 'api-key-names:v1:';

/** The fingerprint earlier versions stored a name under. */
export const legacyApiKeyNameFingerprint = (apiBase: string, apiKey: string): string =>
  bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(['api-key-name', apiBase, apiKey]))));

const readLegacy = (apiBase: string): Record<string, string> => {
  try {
    const stored = obfuscatedStorage.getItem<unknown>(STORAGE_PREFIX + apiBase);
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return Object.fromEntries(
      Object.entries(stored).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string' && !!entry[1].trim()
      )
    );
  } catch {
    return {};
  }
};

/**
 * Moves the browser-only names of `apiKeys` to the server through `rename`. Returns how many
 * names were moved. A failed rename keeps its entry in browser storage.
 */
export async function migrateLegacyApiKeyNames(
  apiBase: string,
  apiKeys: string[],
  serverNames: Record<string, string>,
  rename: (id: string, name: string) => Promise<unknown>
): Promise<number> {
  const legacy = readLegacy(apiBase);
  if (Object.keys(legacy).length === 0) return 0;
  const remaining = { ...legacy };
  let moved = 0;
  for (const key of apiKeys) {
    const fingerprint = legacyApiKeyNameFingerprint(apiBase, key.trim());
    const name = legacy[fingerprint]?.trim();
    if (!name) continue;
    const id = apiKeyId(key);
    if (serverNames[id]) {
      delete remaining[fingerprint];
      continue;
    }
    if (!isValidApiKeyName(name)) continue;
    try {
      await rename(id, name);
      delete remaining[fingerprint];
      moved += 1;
    } catch {
      // Keep it for the next visit.
    }
  }
  // Nothing is written back: the entry goes once every name in it has moved or is superseded,
  // and a later visit skips names the server already has.
  if (Object.keys(remaining).length === 0) {
    try {
      obfuscatedStorage.removeItem(STORAGE_PREFIX + apiBase);
    } catch {
      // Storage unavailable: the server already has the names.
    }
  }
  return moved;
}
