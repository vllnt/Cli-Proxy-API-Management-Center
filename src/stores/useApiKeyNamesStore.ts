/**
 * Display names of the client API keys, as the server holds them (key id -> name). Reads and
 * writes go through `apiKeyNamesApi`; an answer that arrives after the connection changed is
 * dropped, so one server's names never show up under another.
 */

import { create } from 'zustand';
import { apiKeyNamesApi } from '@/services/api/apiKeyNames';
import { apiClient } from '@/services/api/client';
import { guardConfigConnection } from '@/services/api/configValue';

interface ApiKeyNamesState {
  names: Record<string, string>;
  /** Reads every name. Rejects when the read fails; an answer for a replaced connection is ignored. */
  load: () => Promise<void>;
  /**
   * Saves a name for a key id (empty clears it) and resolves to what is now stored: the trimmed
   * name, or '' when cleared. Rejects when the write fails or the connection changed meanwhile.
   */
  rename: (id: string, name: string) => Promise<string>;
  reset: () => void;
}

/** Only the newest read may land: a slow, older read would put back what a newer one replaced. */
let loadSequence = 0;
/** Counts finished writes, so a read that started before one is not trusted. */
let writeCount = 0;

export const useApiKeyNamesStore = create<ApiKeyNamesState>((set, get) => ({
  names: {},

  load: async () => {
    const revision = apiClient.getConnectionRevision();
    const sequence = (loadSequence += 1);
    const writesBefore = writeCount;
    const names = await apiKeyNamesApi.list();
    if (revision !== apiClient.getConnectionRevision() || sequence !== loadSequence) return;
    // A write finished while this read was in flight, so the read may predate it: ask again.
    if (writesBefore !== writeCount) return get().load();
    set({ names });
  },

  rename: async (id, rawName) => {
    const name = rawName.trim();
    const assertConnection = guardConfigConnection();
    if (name) await apiKeyNamesApi.set(id, name);
    else await apiKeyNamesApi.clear(id);
    assertConnection();
    writeCount += 1;
    set((state) => {
      const names = { ...state.names };
      if (name) names[id] = name;
      else delete names[id];
      return { names };
    });
    return name;
  },

  reset: () => {
    loadSequence += 1;
    set({ names: {} });
  },
}));
