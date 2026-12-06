/**
 * Key identity for display and export. The gateway sends a hash id (`key-` plus 8 hex digits,
 * `unknown-` plus hex for keys gone from the config, or `no-key`) and a label that is empty
 * when the key has none. The panel shows the label, else the id. An id of any other shape is
 * masked, so a raw key can never reach the screen or a CSV even if a payload were wrong.
 */

import { maskApiKey } from '@/utils/format';

const GATEWAY_ID = /^(key-[0-9a-f]{8}|unknown-[0-9a-f]{4,12}|no-key|other|unknown)$/;

/** The id as shown and exported: a gateway id as it is, anything else masked. */
export const safeKeyId = (id: string): string => (GATEWAY_ID.test(id) ? id : maskApiKey(id));

/** Name of a key: its label, else its (safe) id. */
export const keyDisplayName = (id: string, label: string): string =>
  label.trim() || safeKeyId(id);

/** Name of a model, provider or effort row. These are not secrets. */
export const rowDisplayName = (id: string, label: string): string => label.trim() || id;
